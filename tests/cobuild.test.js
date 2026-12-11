import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { buildCatalog } from '../curriculum/catalog.js';
import { degreeAudit } from '../curriculum/program.js';
import { resourceAudit } from '../allocation/budget.js';
import { Store } from '../editions/store.js';
import { application } from '../server/http.js';
import { manufacturing } from '../editions/demo.js';
import { actor, clock, rejects, setup } from './scenario.js';

const PHY_REV1 = {
  course: 'PHY-A',
  status: 'confirmed',
  teacherShares: [
    { department: 'math', hours: 2 },
    { department: 'systems', hours: 3 },
    { department: 'design', hours: 2 }
  ],
  labShares: [
    { lab: 'basic', hours: 2 },
    { lab: 'advanced', hours: 4 },
    { lab: 'compute', hours: 0 }
  ]
};

const PHY_REV2 = {
  course: 'PHY-A',
  status: 'confirmed',
  teacherShares: [
    { department: 'math', hours: 3 },
    { department: 'systems', hours: 2 },
    { department: 'design', hours: 2 }
  ],
  labShares: [
    { lab: 'basic', hours: 3 },
    { lab: 'advanced', hours: 3 },
    { lab: 'compute', hours: 0 }
  ]
};

let agreementSequence = 0;
function saveAgreement(store, data, version = 0, request) {
  agreementSequence += 1;
  return store.execute({
    id: data.course,
    request: request ?? 'AG-TEST-' + agreementSequence,
    version,
    action: 'agreement-save',
    data
  });
}

function agreementMap(record) {
  return new Map([[record.course, record]]);
}

test('agreement shares must be integer and strictly conserve per-class totals', context => {
  const { store } = setup(context);
  const saved = saveAgreement(store, PHY_REV1);
  assert.equal(saved.revision, 1);
  assert.equal(saved.agreement.status, 'confirmed');
  assert.equal(store.agreement('PHY-A').revision, 1);
  assert.equal(store.agreementHistory('PHY-A').length, 1);

  rejects(() => saveAgreement(store, {
    ...PHY_REV1,
    teacherShares: [{ department: 'math', hours: 2 }, { department: 'systems', hours: 3 }, { department: 'design', hours: 1 }]
  }, 1), 'AGREEMENT_CONSERVATION', { expected: 7, actual: 6 });

  rejects(() => saveAgreement(store, {
    ...PHY_REV1,
    labShares: [{ lab: 'basic', hours: 2 }, { lab: 'advanced', hours: 5 }]
  }, 1), 'AGREEMENT_CONSERVATION', { expected: 6, actual: 7 });

  rejects(() => saveAgreement(store, {
    ...PHY_REV1,
    teacherShares: [{ department: 'math', hours: 2.5 }, { department: 'systems', hours: 4.5 }]
  }, 1), 'NUMBER');

  rejects(() => saveAgreement(store, {
    ...PHY_REV1,
    teacherShares: [{ department: 'physics', hours: 7 }]
  }, 1), 'CHOICE');

  rejects(() => saveAgreement(store, {
    ...PHY_REV1,
    teacherShares: [{ department: 'math', hours: 3 }, { department: 'math', hours: 4 }]
  }, 1), 'AGREEMENT_DUPLICATE');

  rejects(() => saveAgreement(store, { ...PHY_REV1, course: 'NOPE-X' }, 1), 'NOT_FOUND');

  // 乐观版次：过期提交被拒绝，且失败不产生新修订。
  rejects(() => saveAgreement(store, PHY_REV2, 0), 'STALE_AGREEMENT', { version: 1 });
  assert.equal(store.agreement('PHY-A').revision, 1);

  // 相同请求号重放返回同一结果。
  const command = {
    id: 'PHY-A', request: 'AG-REPLAY-1', version: 1, action: 'agreement-save',
    data: PHY_REV2
  };
  const first = store.execute(command);
  assert.equal(first.replayed, false);
  assert.equal(first.revision, 2);
  assert.deepEqual(store.execute(command), { ...first, replayed: true });
  rejects(() => store.execute({ ...command, data: { ...PHY_REV2, status: 'draft' } }),
    'REQUEST_USED');
});

test('split attributions follow sections while combined headcount is never doubled', () => {
  const catalog = buildCatalog();
  const early = { id: 'EARLY-01', ...manufacturing(16) };
  const joint = { id: 'JOINT-01', ...manufacturing(9) };
  const audit = resourceAudit([early, joint], catalog, agreementMap({ ...PHY_REV2, revision: 2 }));
  const phy = audit.offerings.find(group => group.course === 'PHY-A');
  assert.equal(phy.entrants, 25);
  assert.equal(phy.sections, 2);
  assert.deepEqual(phy.entries.map(entry => [entry.program, entry.entrants]),
    [['EARLY-01', 16], ['JOINT-01', 9]]);
  assert.equal(phy.teachingHours, 14);
  assert.equal(phy.labHours, 12);
  assert.deepEqual(phy.teacherAttributions.map(a => [a.id, a.hours]),
    [['math', 6], ['systems', 4], ['design', 4]]);
  assert.deepEqual(phy.labAttributions.map(a => [a.id, a.hours]),
    [['basic', 6], ['advanced', 6]]);
  for (const group of audit.offerings) {
    const teacherSum = group.teacherAttributions.reduce((sum, a) => sum + a.hours, 0);
    const labSum = group.labAttributions.reduce((sum, a) => sum + a.hours, 0);
    assert.equal(teacherSum, group.teachingHours, group.course + ' teacher conservation');
    assert.equal(labSum, group.labHours, group.course + ' lab conservation');
  }
  const budget = (type, id, term = 1) => audit.budgets.find(row => row.type === type && row.id === id && row.term === term);
  assert.equal(budget('teacher', 'math').hours, 12); // MATH-A 6 + PHY math 6
  assert.equal(budget('teacher', 'systems').hours, 4);
  assert.equal(budget('teacher', 'design').hours, 4);
  assert.equal(budget('lab', 'basic').hours, 6);
  assert.equal(budget('lab', 'advanced').hours, 6);
  assert.equal(budget('lab', 'compute').hours, 0);
  // 每个参与池的占用来源仍指向合班成员，而不是按部门复制人头。
  assert.deepEqual(budget('teacher', 'math').uses.filter(use => use.course === 'PHY-A'),
    [{ course: 'PHY-A', sections: 2, hours: 6, members: ['EARLY-01', 'JOINT-01'] }]);
});

test('without an agreement the catalog department and lab keep full attribution', () => {
  const catalog = buildCatalog();
  const audit = resourceAudit([{ id: 'P-1', ...manufacturing(20) }], catalog);
  const phy = audit.offerings.find(group => group.course === 'PHY-A');
  assert.equal(phy.sections, 1);
  assert.deepEqual(phy.teacherAttributions, [{ id: 'math', hours: 7 }]);
  assert.deepEqual(phy.labAttributions, [{ id: 'basic', hours: 6 }]);
  assert.equal(audit.budgets.find(row => row.type === 'teacher' && row.id === 'math' && row.term === 1).hours, 13);
});

test('co-build credits count once and confirmed multi-department breadth is granted', () => {
  const catalog = buildCatalog();
  const program = manufacturing();
  const confirmed = new Map([['PHY-A', { ...PHY_REV1, revision: 1 }]]);
  const degree = degreeAudit(program, catalog, confirmed);
  assert.equal(degree.foundationCredits, 14); // 不按合作部门重复累加
  assert.equal(degree.practiceCredits, 5);
  assert.deepEqual(degree.foundations, ['数理教学部', '工程教学部', '交叉实践中心']);
  const cobuild = degree.cobuild.find(item => item.course === 'PHY-A');
  assert.equal(cobuild.breadth, true);
  assert.deepEqual(cobuild.departments, ['math', 'systems', 'design']);
  assert.equal(degree.passed, true);

  // 仅选单门共建基础课时，学分仍只计一次（3 学分，不是 6）。
  const single = degreeAudit({ title: '单课', entrants: 10, offerings: [{ course: 'PHY-A', term: 1 }] },
    catalog, agreementMap({
      course: 'PHY-A', status: 'confirmed', revision: 1,
      teacherShares: [{ department: 'math', hours: 3 }, { department: 'systems', hours: 4 }],
      labShares: [{ lab: 'basic', hours: 6 }]
    }));
  assert.equal(single.semester[0].credits, 3);
  assert.equal(single.foundationCredits, 3);
  assert.deepEqual(single.evidence.find(item => item.code === 'FOUNDATION_DEPTH').departments,
    ['math', 'systems']);
});

test('unconfirmed co-build blocks review and does not grant partner breadth', () => {
  const catalog = buildCatalog();
  const draft = new Map([['PHY-A', { ...PHY_REV1, status: 'draft', revision: 1 }]]);
  const degree = degreeAudit(manufacturing(), catalog, draft);
  assert.equal(degree.passed, false);
  assert.ok(degree.evidence.some(item => item.code === 'COBUILD_UNCONFIRMED'
    && item.course === 'PHY-A' && item.revision === 1));
  assert.equal(degree.foundationCredits, 14);
  assert.equal(degree.cobuild[0].breadth, false);
  // 未确认时只保留目录主挂部门，不把合作部计入广度集合。
  assert.deepEqual(degree.evidence.find(item => item.code === 'FOUNDATION_DEPTH'), undefined);
});

test('a draft agreement blocks the two sign-off posts until the convention is confirmed', context => {
  const { store } = setup(context);
  const { create, sign } = actor(store, 'COBUILD-DRAFT');
  create('DRAFT-1', manufacturing(20));
  saveAgreement(store, { ...PHY_REV1, status: 'draft' }, 0, 'AG-DRAFT-1');
  const review = store.review('DRAFT-1');
  assert.equal(review.degree.passed, false);
  assert.ok(review.degree.evidence.some(item => item.code === 'COBUILD_UNCONFIRMED'));
  rejects(() => sign('DRAFT-1', 'degree', review.fingerprint), 'AUDIT_FAILED', { key: 'degree' });
  // 草稿不进入现行生效分摊：仍按目录主挂全额核算。
  assert.equal(store.publishedTerm(1, 'teacher').budgets.find(row => row.id === 'math').committed, 0);
  // 确认同一约定（新修订）后审阅放行。
  saveAgreement(store, PHY_REV1, 1, 'AG-CONFIRM-1');
  const confirmed = store.review('DRAFT-1');
  assert.equal(confirmed.degree.passed, true);
  assert.equal(confirmed.capacity.passed, true);
  sign('DRAFT-1', 'degree', confirmed.fingerprint);
});

test('cross-edition comparison keeps each frozen agreement basis while live portfolio follows the newest', context => {
  const { store } = setup(context);
  const { create, revise, sign, publish } = actor(store, 'COBUILD-COMPARE');
  create('CMP-1', manufacturing(16));
  saveAgreement(store, PHY_REV1, 0, 'AG-CMP-1');
  let review = store.review('CMP-1');
  sign('CMP-1', 'degree', review.fingerprint);
  sign('CMP-1', 'capacity', review.fingerprint);
  publish('CMP-1', '首版按修订1');
  const editionOne = store.edition('CMP-1', 1);
  assert.equal(editionOne.audit.agreements[0].revision, 1);

  // 约定更新到修订 2，候选扩招后发布第二版。
  saveAgreement(store, PHY_REV2, 1, 'AG-CMP-2');
  revise('CMP-1', manufacturing(25));
  review = store.review('CMP-1');
  sign('CMP-1', 'degree', review.fingerprint);
  sign('CMP-1', 'capacity', review.fingerprint);
  publish('CMP-1', '次版按修订2与25人');

  const comparison = store.difference('CMP-1', 1, 2);
  assert.equal(comparison.from, 1);
  assert.equal(comparison.to, 2);
  assert.deepEqual(comparison.entrants, { before: 16, after: 25 });
  // 旧版快照与对比账目的基准仍停留在修订 1 的归属。
  assert.deepEqual(store.edition('CMP-1', 1), editionOne);
  const beforePhy = editionOne.audit.capacity.offerings
    .find(group => group.course === 'PHY-A');
  assert.deepEqual(beforePhy.teacherAttributions.map(a => [a.id, a.hours]), [['math', 2], ['systems', 3], ['design', 2]]);
  const editionTwo = store.edition('CMP-1', 2);
  const afterPhy = editionTwo.audit.capacity.offerings.find(group => group.course === 'PHY-A');
  assert.equal(afterPhy.sections, 2);
  assert.deepEqual(afterPhy.teacherAttributions.map(a => [a.id, a.hours]), [['math', 6], ['systems', 4], ['design', 4]]);
  assert.equal(editionTwo.audit.agreements[0].revision, 2);
  // 现行 portfolio 使用修订 2 与最新发布的 25 人（PHY 2 班）。
  const liveMath = store.publishedPool(1, 'teacher', 'math');
  assert.deepEqual(liveMath.offerings.find(row => row.course === 'PHY-A'),
    { course: 'PHY-A', title: '实验物理', entries: [{ program: 'CMP-1', entrants: 25 }],
      sections: 2, seats: 48, hours: 6 });
});

test('agreement update invalidates signed reviews and frozen editions stay immutable', context => {
  const { store } = setup(context);
  const { create, revise, sign, publish } = actor(store, 'COBUILD-FLOW');
  create('EARLY-01', manufacturing(16));
  // EARLY-01 在没有任何约定时发布首版。
  for (const key of ['degree', 'capacity']) {
    const review = store.review('EARLY-01');
    sign('EARLY-01', key, review.fingerprint);
  }
  publish('EARLY-01');
  const earlyFrozen = store.edition('EARLY-01', 1);

  create('JOINT-01', manufacturing(4));
  saveAgreement(store, PHY_REV1, 0, 'AG-FLOW-1');
  const before = store.review('JOINT-01');
  assert.equal(before.degree.passed, true);
  assert.equal(before.capacity.passed, true);
  sign('JOINT-01', 'degree', before.fingerprint);
  sign('JOINT-01', 'capacity', before.fingerprint);
  assert.equal(store.review('JOINT-01').signatures.every(item => item.valid), true);

  // 跨座位临界：4+16=20 为 1 班；候选招生调到 9 后合班 25 人 → 2 班，版次变化。
  revise('JOINT-01', manufacturing(9));
  const boundary = store.allocation('JOINT-01');
  assert.equal(boundary.offerings.find(g => g.course === 'PHY-A').sections, 2);
  assert.equal(boundary.passed, true);

  // 重新签署依赖修订 1 与 v2 候选的审阅。
  const fpAtRev1 = store.review('JOINT-01').fingerprint;
  sign('JOINT-01', 'degree', fpAtRev1);
  sign('JOINT-01', 'capacity', fpAtRev1);

  // 更新分摊约定到修订 2：旧签立即失效，旧指纹被拒绝。
  saveAgreement(store, PHY_REV2, 1, 'AG-FLOW-2');
  const afterUpdate = store.review('JOINT-01');
  assert.notEqual(afterUpdate.fingerprint, fpAtRev1);
  assert.deepEqual(afterUpdate.signatures.map(item => [item.key, item.valid, item.recorded.fingerprint === fpAtRev1]),
    [['degree', false, true], ['capacity', false, true]]);
  rejects(() => sign('JOINT-01', 'degree', fpAtRev1), 'STALE_AUDIT');

  // 早期发布快照与跨版账目不被约定更新篡改。
  assert.deepEqual(store.edition('EARLY-01', 1), earlyFrozen);
  const frozenPhy = earlyFrozen.audit.capacity.offerings.find(g => g.course === 'PHY-A');
  assert.deepEqual(frozenPhy.teacherAttributions, [{ id: 'math', hours: 7 }]);
  assert.deepEqual(frozenPhy.labAttributions, [{ id: 'basic', hours: 6 }]);

  // 按新指纹重核、双岗签署并发布。
  sign('JOINT-01', 'degree', afterUpdate.fingerprint);
  sign('JOINT-01', 'capacity', afterUpdate.fingerprint);
  const published = publish('JOINT-01', '更新分摊后核定');
  assert.equal(published.published, 1);

  // 现行 portfolio 按修订 2 与当期实际 2 个班严格守恒地记入所有参与池。
  const math = store.publishedPool(1, 'teacher', 'math');
  assert.equal(math.budget.committed, 12);
  assert.deepEqual(math.offerings.map(row => [row.course, row.sections, row.hours]),
    [['MATH-A', 1, 6], ['PHY-A', 2, 6]]);
  const systems = store.publishedPool(1, 'teacher', 'systems');
  assert.deepEqual(systems.offerings.map(row => [row.course, row.hours]), [['PHY-A', 4]]);
  const design = store.publishedPool(1, 'teacher', 'design');
  assert.deepEqual(design.offerings.map(row => [row.course, row.hours]), [['PHY-A', 4]]);
  const basic = store.publishedPool(1, 'lab', 'basic');
  assert.deepEqual(basic.offerings.map(row => [row.course, row.hours, row.entries.length]),
    [['PHY-A', 6, 2]]);
  const advanced = store.publishedPool(1, 'lab', 'advanced');
  assert.deepEqual(advanced.offerings.map(row => [row.course, row.hours]), [['PHY-A', 6]]);
  const compute = store.publishedPool(1, 'lab', 'compute');
  assert.deepEqual(compute.offerings, []);

  const audit = resourceAudit(store.portfolio(), store.catalog, store.effectiveAgreements());
  const livePhy = audit.offerings.find(g => g.course === 'PHY-A');
  assert.equal(livePhy.teacherAttributions.reduce((s, a) => s + a.hours, 0), livePhy.teachingHours);
  assert.equal(livePhy.labAttributions.reduce((s, a) => s + a.hours, 0), livePhy.labHours);
  for (const budget of audit.budgets) assert.ok(budget.remaining >= 0, budget.type + budget.id + ' t' + budget.term);

  // JOINT 冻结版记录的是发布时的修订 2 约定。
  const jointEdition = store.edition('JOINT-01', 1);
  const frozenAgreement = jointEdition.audit.agreements.find(item => item.course === 'PHY-A');
  assert.equal(frozenAgreement.revision, 2);
});

test('agreement update is rejected when redistribution would push a live pool negative', context => {
  const { store } = setup(context);
  // 白盒构造一份已发布方案：第 4 学期 advanced 有 LAB-B+LAB-C，compute 有 LAB-D。
  const plan = {
    id: 'GUARD-1', title: '容量守卫', version: 2, edition: 1, entrants: 16, signatures: {},
    offerings: [
      { course: 'LAB-B', term: 4 }, { course: 'LAB-C', term: 4 }, { course: 'LAB-D', term: 4 }
    ]
  };
  store.db.prepare('INSERT INTO plans(id,version,release,draft) VALUES(?,?,?,?)')
    .run('GUARD-1', 2, 1, JSON.stringify(plan));
  store.db.prepare('INSERT INTO editions(id,edition,snapshot) VALUES(?,?,?)')
    .run('GUARD-1', 1, JSON.stringify({ plan, note: '预置', stamp: clock().toISOString(), audit: {} }));

  const moveToAdvanced = {
    course: 'LAB-D', status: 'confirmed',
    teacherShares: [{ department: 'math', hours: 11 }],
    labShares: [{ lab: 'advanced', hours: 8 }]
  };
  rejects(() => saveAgreement(store, moveToAdvanced, 0, 'AG-GUARD-1'), 'AGREEMENT_CAPACITY', {
    overbooked: [{ code: 'CAPACITY', type: 'lab', pool: 'advanced', term: 4, demand: 25, available: 20, excess: 5 }]
  });
  // 被拒绝的约定不得落库。
  assert.equal(store.agreement('LAB-D'), undefined);
  assert.equal(store.agreementHistory('LAB-D').length, 0);

  // 守恒但不越界的更新可以落库。
  const safe = {
    course: 'LAB-D', status: 'confirmed',
    teacherShares: [{ department: 'math', hours: 11 }],
    labShares: [{ lab: 'compute', hours: 5 }, { lab: 'advanced', hours: 3 }]
  };
  const saved = saveAgreement(store, safe, 0, 'AG-GUARD-2');
  assert.equal(saved.revision, 1);
  const advancedT4 = store.publishedTerm(4, 'lab').budgets.find(row => row.id === 'advanced');
  assert.equal(advancedT4.committed, 20); // LAB-B 8 + LAB-C 9 + LAB-D 3
  assert.equal(advancedT4.remaining, 0);
});

test('co-build endpoints expose context, detail and replay over HTTP', async context => {
  const directory = mkdtempSync(join(tmpdir(), 'cobuild-http-'));
  const store = new Store(':memory:', clock);
  const server = application(store, directory);
  context.after(async () => {
    const closed = once(server, 'close');
    server.close();
    await closed;
    store.close();
    rmSync(directory, { recursive: true, force: true });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const origin = 'http://127.0.0.1:' + server.address().port;
  const get = path => fetch(origin + path).then(async response => ({ status: response.status, body: await response.json() }));

  const ctx = await get('/api/cobuild/context');
  assert.equal(ctx.status, 200);
  assert.equal(ctx.body.courses.length, 13);
  assert.deepEqual(ctx.body.teachers.map(pool => pool.id), ['math', 'systems', 'design']);
  assert.deepEqual(ctx.body.labs.map(pool => pool.id), ['basic', 'advanced', 'compute']);
  assert.deepEqual(ctx.body.agreements, []);

  const missing = await get('/api/agreements/PHY-A');
  assert.equal(missing.status, 200);
  assert.equal(missing.body.agreement, null);
  assert.deepEqual(missing.body.revisions, []);

  const response = await fetch(origin + '/api/actions', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ id: 'PHY-A', request: 'HTTP-AG-1', version: 0, action: 'agreement-save', data: PHY_REV1 })
  });
  assert.equal(response.status, 201);
  const created = await response.json();
  assert.equal(created.agreement.revision, 1);
  const detail = await get('/api/agreements/PHY-A');
  assert.equal(detail.body.agreement.status, 'confirmed');
  assert.equal(detail.body.revisions.length, 1);
  const list = await get('/api/agreements');
  assert.equal(list.body.agreements.length, 1);

  const bad = await fetch(origin + '/api/actions', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      id: 'PHY-A', request: 'HTTP-AG-BAD', version: 1, action: 'agreement-save',
      data: { ...PHY_REV1, teacherShares: [{ department: 'math', hours: 1 }] }
    })
  });
  assert.equal(bad.status, 422);
  assert.equal((await bad.json()).code, 'AGREEMENT_CONSERVATION');
});
