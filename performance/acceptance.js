import assert from 'node:assert/strict';
import { once } from 'node:events';
import { resolve } from 'node:path';
import { application } from '../server/http.js';
import { Store } from '../editions/store.js';
import { seed, manufacturing } from '../editions/demo.js';
import { build } from './build.js';
import { browserProcess, handset, sample } from './device.js';
import { actor } from '../tests/scenario.js';

async function openTab(page, title) {
  await page.getByRole('button', { name: title, exact: true }).click();
  await page.getByRole('heading', { name: title, exact: true }).first().waitFor();
}

async function sign(page, section) {
  const label = section + '意见';
  await page.getByLabel(label).fill('已核对当前依据');
  await page.getByRole('button', { name: '签署' + section }).click();
  await page.getByText('已保存', { exact: true }).waitFor();
}

function requested(profile, path) {
  return profile.resources.some(entry => entry.path === path);
}

export async function scenario(browser, mode) {
  const store = new Store(':memory:', () => new Date('2026-12-11T00:00:00Z'));
  seed(store, 47);
  const server = application(store, resolve('dist'));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const origin = 'http://127.0.0.1:' + server.address().port;
  const { page, context } = await handset(browser, origin);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  try {
    await page.goto(origin + '/' + mode + '/');
    await page.getByRole('button', { name: /^PILOT-01/ }).waitFor();
    const initial = await sample(page, 'directory-ready');
    assert.equal(initial.scripts.requests, 1);
    assert.equal(initial.data.requests, 1);
    assert.ok(requested(initial, '/api/plans'));
    assert.ok(initial.data.body < 1900);

    await page.getByRole('button', { name: /^PILOT-01/ }).click();
    await page.getByRole('heading', { name: /PILOT-01 · 智能制造/ }).waitFor();
    const overview = await sample(page, 'plan-open');
    assert.equal(overview.scripts.requests, 1);
    assert.equal(overview.data.requests, 2);
    await openTab(page, '培养安排');
    await page.getByText('基础覆盖 14 学分', { exact: false }).waitFor();
    const curriculum = await sample(page, 'curriculum-open');
    assert.ok(requested(curriculum, '/api/plans/PILOT-01/curriculum'));
    assert.ok(!requested(curriculum, '/api/plans/PILOT-01/allocation'));
    if (mode === 'split') {
      assert.ok(curriculum.resources.some(item => /\/curriculum-.*\.js$/.test(item.path)));
      assert.ok(!curriculum.resources.some(item => /\/(allocation|review|history)-.*\.js$/.test(item.path)));
    }

    await page.getByText('修改候选方案').click();
    await page.getByLabel('招生人数', { exact: true }).fill('35');
    await page.getByRole('button', { name: '保存候选' }).click();
    await page.getByText('当前候选 v3 · 35 人').waitFor();
    await openTab(page, '资源占用');
    await page.getByText('存在资源超额').waitFor();
    await page.getByLabel('核对学期').selectOption('4');
    await page.getByText(/综合实验室 .*剩余 -4h/).waitFor();
    const over = await sample(page, 'capacity-failed');

    await openTab(page, '培养安排');
    await page.getByText('修改候选方案').click();
    await page.getByLabel('招生人数', { exact: true }).fill('25');
    await page.getByRole('button', { name: '保存候选' }).click();
    await page.getByText('当前候选 v4 · 25 人').waitFor();
    await openTab(page, '签署发布');
    await sign(page, '培养审阅');
    await openTab(page, '签署发布');
    await sign(page, '资源审阅');
    await openTab(page, '签署发布');
    await page.getByLabel('发布说明').fill('批准核定培养容量');
    await page.getByRole('button', { name: '发布版本' }).click();
    await page.getByText('已发布版本 2', { exact: true }).waitFor();
    await openTab(page, '发布历史');
    await page.getByRole('button', { name: '比较版本' }).click();
    await page.getByRole('heading', { name: '比较版本 1 → 2' }).waitFor();
    await page.getByText('招生 20 → 25 人', { exact: true }).waitFor();
    await page.getByRole('button', { name: '版本 1', exact: true }).click();
    await page.getByRole('heading', { name: '版本 1 · 智能制造试点', exact: true }).waitFor();
    await page.getByText('招生 20 人', { exact: true }).waitFor();
    await page.getByRole('button', { name: '读取候选操作' }).click();
    await page.getByText(/候选 v5.*发布版 2/).waitFor();
    const final = await sample(page, 'edition-comparison');
    assert.ok(requested(final, '/api/plans/PILOT-01/compare'));
    assert.ok(requested(final, '/api/plans/PILOT-01/editions/1'));
    assert.ok(!requested(final, '/api/portfolio'));
    await openTab(page, '生效供给');
    await page.getByLabel('资源类别').selectOption('lab');
    await page.getByLabel('学期').selectOption('4');
    await page.getByText('· 已用 16h · 保留 10h · 余量 4h', { exact: false }).waitFor();
    const supply = await sample(page, 'supply-summary');
    assert.ok(!requested(supply, '/api/portfolio/pool'));
    await page.getByRole('button', { name: '综合实验室', exact: true }).click();
    await page.getByText(/智能制造实验 · 2 个班 · 16h · PILOT-01 25 人/).waitFor();
    const pool = await sample(page, 'supply-attribution');
    assert.ok(requested(pool, '/api/portfolio/pool'));
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    assert.deepEqual(errors, []);
    return { profile: [initial, overview, curriculum, over, final, supply, pool], editions: store.history('PILOT-01'),
      difference: store.difference('PILOT-01', 1, 2), frozen: store.edition('PILOT-01', 1) };
  } finally {
    await context.close();
    const closed = once(server, 'close');
    server.close();
    await closed;
    store.close();
  }
}

const COBUILD_REV1 = {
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

const COBUILD_REV2 = {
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

async function assertNoHorizontalOverflow(page, stage) {
  const fits = await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);
  assert.ok(fits, '移动视口横向溢出：' + stage
    + '（scrollWidth=' + await page.evaluate(() => document.documentElement.scrollWidth)
    + ', innerWidth=' + await page.evaluate(() => window.innerWidth) + '）');
}

async function expectShareValue(page, label, value) {
  const actual = await page.getByLabel(label, { exact: true }).inputValue();
  assert.equal(actual, String(value), '分摊输入框 ' + label + ' 未挂载到预期课程编辑器');
}

export async function cobuildScenario(browser, mode) {
  const store = new Store(':memory:', () => new Date('2026-12-11T00:00:00Z'));
  const desk = actor(store, 'AC-COBUILD');
  // EARLY-01 是同一学期早期已发布方案（16 人），在约定配置前冻结首版。
  desk.create('EARLY-01', manufacturing(16));
  desk.approve('EARLY-01');
  const earlyFrozen = store.edition('EARLY-01', 1);
  // JOINT-01 初始候选 4 人：与 EARLY-01 的 PHY-A 合班 20 人，恰为 1 个 24 座班。
  desk.create('JOINT-01', manufacturing(4));

  const server = application(store, resolve('dist'));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const origin = 'http://127.0.0.1:' + server.address().port;
  const { page, context } = await handset(browser, origin);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  try {
    await page.goto(origin + '/' + mode + '/');
    await page.getByRole('button', { name: /^EARLY-01/ }).waitFor();
    const ready = await sample(page, 'cobuild-ready');
    assert.equal(ready.scripts.requests, 1);
    assert.ok(ready.data.body < 1900, '/api/plans 列表响应须低于 1900 字节');
    if (mode === 'split') assert.ok(ready.scripts.body <= 9500, 'split 首屏脚本解码量 ' + ready.scripts.body);

    // 1) 共建分摊配置：三教学部 + 两实验室，每班整数课时严格守恒（7 / 6）。
    await page.getByRole('button', { name: '共建分摊', exact: true }).click();
    await page.getByRole('heading', { name: '共建分摊约定', exact: true }).waitFor();
    await page.getByLabel('共建课程').selectOption('PHY-A');
    await page.getByText('单班总教师 7h · 单班总实验 6h').waitFor();
    // 等待 PHY-A 编辑器挂载并填入目录兜底值，避免与异步加载竞态。
    await expectShareValue(page, '数理教学部教师课时', 7);
    await page.getByLabel('数理教学部教师课时', { exact: true }).fill('2');
    await page.getByLabel('工程教学部教师课时', { exact: true }).fill('3');
    await page.getByLabel('交叉实践中心教师课时', { exact: true }).fill('2');
    await expectShareValue(page, '基础实验室实验课时', 6);
    await page.getByLabel('基础实验室实验课时', { exact: true }).fill('2');
    await page.getByLabel('综合实验室实验课时', { exact: true }).fill('4');
    await page.getByRole('button', { name: '保存并确认约定', exact: true }).click();
    await page.locator('p.cobuild-state', { hasText: /已确认 · 修订 1/ }).waitFor();
    assert.deepEqual(store.agreement('PHY-A').teacherShares, COBUILD_REV1.teacherShares);
    assert.deepEqual(store.agreement('PHY-A').labShares, COBUILD_REV1.labShares);
    await assertNoHorizontalOverflow(page, '分摊配置修订1');

    // 2) 跨班临界：JOINT 4→9，与 EARLY 合班 20→25 人，PHY-A 由 1 班增为 2 班。
    await page.getByRole('button', { name: /^JOINT-01/ }).click();
    await page.getByRole('heading', { name: /JOINT-01 · 智能制造/ }).waitFor();
    await openTab(page, '培养安排');
    await page.getByText('基础覆盖 14 学分', { exact: false }).waitFor();
    await page.getByText('共建分摊').first().waitFor();
    await page.getByText('修改候选方案').click();
    await page.getByLabel('招生人数', { exact: true }).fill('9');
    await page.getByRole('button', { name: '保存候选' }).click();
    await page.getByText('当前候选 v2 · 9 人').waitFor();
    await openTab(page, '资源占用');
    await page.getByLabel('核对学期').selectOption('1');
    // 班组行的座位分母是开班总座位（2 班 × 24 座 = 48）；临界由 1 班→2 班体现。
    await page.getByText(/实验物理 · 25\/48 人 · 2 个班/).waitFor();
    await page.getByText(/· 已占 10h · 保留 20h · 剩余 14h/).waitFor();
    await assertNoHorizontalOverflow(page, '跨班临界');

    // 3) 依赖修订 1 / v2 候选的双岗签署。
    await openTab(page, '签署发布');
    await sign(page, '培养审阅');
    await openTab(page, '签署发布');
    await sign(page, '资源审阅');
    await openTab(page, '签署发布');
    await page.getByRole('button', { name: '发布版本', exact: true }).waitFor();
    const fpAtRev1 = store.review('JOINT-01').fingerprint;
    assert.ok(store.review('JOINT-01').signatures.every(item => item.valid));

    // 4) 更新分摊约定到修订 2：旧签立即失效、旧指纹被拒、早期快照不变。
    await page.getByRole('button', { name: '共建分摊', exact: true }).click();
    await page.getByRole('heading', { name: '共建分摊约定', exact: true }).waitFor();
    await page.getByLabel('共建课程').selectOption('PHY-A');
    await page.locator('p.cobuild-state', { hasText: /已确认 · 修订 1/ }).waitFor();
    await expectShareValue(page, '数理教学部教师课时', 2);
    await page.getByLabel('数理教学部教师课时', { exact: true }).fill('3');
    await page.getByLabel('工程教学部教师课时', { exact: true }).fill('2');
    await expectShareValue(page, '基础实验室实验课时', 2);
    await page.getByLabel('基础实验室实验课时', { exact: true }).fill('3');
    await page.getByLabel('综合实验室实验课时', { exact: true }).fill('3');
    await page.getByRole('button', { name: '保存并确认约定', exact: true }).click();
    await page.locator('p.cobuild-state', { hasText: /已确认 · 修订 2/ }).waitFor();
    assert.deepEqual(store.agreement('PHY-A').teacherShares, COBUILD_REV2.teacherShares);
    const reviewAfterUpdate = store.review('JOINT-01');
    assert.notEqual(reviewAfterUpdate.fingerprint, fpAtRev1);
    assert.ok(reviewAfterUpdate.signatures.every(item => !item.valid));
    assert.throws(() => desk.sign('JOINT-01', 'degree', fpAtRev1), error => error.code === 'STALE_AUDIT');
    assert.deepEqual(store.edition('EARLY-01', 1), earlyFrozen);
    await assertNoHorizontalOverflow(page, '分摊更新修订2');

    // 5) 按新依据重新双岗签署并发布 JOINT-01 首版。
    await page.getByRole('button', { name: /^JOINT-01/ }).click();
    await page.getByRole('heading', { name: /JOINT-01 · 智能制造/ }).waitFor();
    await openTab(page, '签署发布');
    await page.getByText('签署依据已变化，需重新确认').first().waitFor();
    await sign(page, '培养审阅');
    await openTab(page, '签署发布');
    await sign(page, '资源审阅');
    await openTab(page, '签署发布');
    await page.getByLabel('发布说明').fill('共建分摊更新后核定发布');
    await page.getByRole('button', { name: '发布版本', exact: true }).click();
    await page.getByText('已发布版本 1', { exact: true }).waitFor();

    // 6) 生效供给：逐个点选所有参与共建的教学部与实验室池，核对开班数/本方时数/合班成员。
    await page.getByRole('button', { name: '生效供给', exact: true }).click();
    await page.getByLabel('学期').selectOption('1');
    await page.getByLabel('资源类别').selectOption('teacher');
    await page.getByText(/· 已用 12h · 保留 20h · 余量 12h/).waitFor();
    const memberLine = 'EARLY-01 16 人、JOINT-01 9 人';
    const poolChecks = [
      { type: 'teacher', id: 'math', name: '数理教学部', hours: 6, budget: /· 已用 12h · 保留 20h · 余量 12h/ },
      { type: 'teacher', id: 'systems', name: '工程教学部', hours: 4, budget: /· 已用 4h · 保留 22h · 余量 24h/ },
      { type: 'teacher', id: 'design', name: '交叉实践中心', hours: 4, budget: /· 已用 4h · 保留 13h · 余量 26h/ }
    ];
    for (const check of poolChecks) {
      await page.getByRole('button', { name: check.name, exact: true }).click();
      await page.getByRole('heading', { name: check.name, exact: true }).waitFor();
      await page.getByText(new RegExp('实验物理 · 2 个班 · ' + check.hours + 'h · ' + memberLine))
        .waitFor();
      await assertNoHorizontalOverflow(page, '供给池 ' + check.id);
    }
    await page.getByLabel('资源类别').selectOption('lab');
    const labChecks = [
      { id: 'basic', name: '基础实验室', hours: 6, budget: /· 已用 6h · 保留 14h · 余量 11h/ },
      { id: 'advanced', name: '综合实验室', hours: 6, budget: /· 已用 6h · 保留 10h · 余量 14h/ }
    ];
    for (const check of labChecks) {
      await page.getByText(check.budget).waitFor();
      await page.getByRole('button', { name: check.name, exact: true }).click();
      await page.getByRole('heading', { name: check.name, exact: true }).waitFor();
      await page.getByText(new RegExp('实验物理 · 2 个班 · ' + check.hours + 'h · ' + memberLine))
        .waitFor();
      await assertNoHorizontalOverflow(page, '实验池 ' + check.id);
    }
    // 未参与该课分摊的计算实验室不得列出 PHY-A。
    await page.getByRole('button', { name: '计算实验室', exact: true }).click();
    await page.getByRole('heading', { name: '计算实验室', exact: true }).waitFor();
    await page.getByText('此资源暂无已生效的开课占用').waitFor();

    const final = await sample(page, 'cobuild-final');
    assert.ok(final.cls <= 0.05, '累计布局偏移 ' + final.cls + ' 超过 0.05');
    assert.deepEqual(errors, []);

    return {
      mode,
      readyScripts: ready.scripts,
      cls: final.cls,
      errors,
      joint: store.edition('JOINT-01', 1),
      early: store.edition('EARLY-01', 1),
      agreement: store.agreement('PHY-A'),
      termTeacher: store.publishedTerm(1, 'teacher'),
      pools: {
        math: store.publishedPool(1, 'teacher', 'math'),
        systems: store.publishedPool(1, 'teacher', 'systems'),
        design: store.publishedPool(1, 'teacher', 'design'),
        basic: store.publishedPool(1, 'lab', 'basic'),
        advanced: store.publishedPool(1, 'lab', 'advanced'),
        compute: store.publishedPool(1, 'lab', 'compute')
      }
    };
  } finally {
    await context.close();
    const closed = once(server, 'close');
    server.close();
    await closed;
    store.close();
  }
}

async function main() {
  await build();
  const browser = await browserProcess();
  try {
    const split = await scenario(browser, 'split');
    const single = await scenario(browser, 'single');
    assert.ok(split.profile[0].scripts.body <= 9500);
    assert.ok(split.profile[0].scripts.body * 1.45 < single.profile[0].scripts.body);
    assert.deepEqual(split.editions, single.editions);
    assert.deepEqual(split.difference, single.difference);
    assert.deepEqual(split.frozen, single.frozen);
    const cobuildSplit = await cobuildScenario(browser, 'split');
    const cobuildSingle = await cobuildScenario(browser, 'single');
    for (const key of ['joint', 'early', 'agreement', 'termTeacher', 'pools']) {
      assert.deepEqual(cobuildSplit[key], cobuildSingle[key], '共建流程双入口账目不一致：' + key);
    }
    assert.ok(cobuildSplit.cls <= 0.05 && cobuildSingle.cls <= 0.05);
    assert.deepEqual(cobuildSplit.errors, []);
    assert.deepEqual(cobuildSingle.errors, []);
    console.log(JSON.stringify({
      chromium: browser.version(),
      sameOutcomes: true,
      editions: split.editions,
      cobuild: {
        splitCls: cobuildSplit.cls,
        singleCls: cobuildSingle.cls,
        splitReadyScripts: cobuildSplit.readyScripts,
        singleReadyScripts: cobuildSingle.readyScripts,
        mathCommitted: cobuildSplit.pools.math.budget.committed,
        systemsCommitted: cobuildSplit.pools.systems.budget.committed,
        designCommitted: cobuildSplit.pools.design.budget.committed,
        basicCommitted: cobuildSplit.pools.basic.budget.committed,
        advancedCommitted: cobuildSplit.pools.advanced.budget.committed,
        frozenRevision: cobuildSplit.joint.audit.agreements[0].revision
      },
      profile: { split: split.profile, single: single.profile }
    }, null, 2));
  } finally {
    await browser.close();
  }
}

if (process.argv[1] && resolve(process.argv[1]) === resolve('performance/acceptance.js')) {
  main().catch(error => {
    console.error(error);
    process.exitCode = 1;
  });
}
