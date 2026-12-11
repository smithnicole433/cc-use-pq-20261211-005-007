import { button, chooser, el, get, labeled } from '../elements.js';

const statusText = status => status === 'confirmed' ? '已确认' : '草稿';

function hourInput(name, value, max) {
  const control = el('input');
  control.type = 'number';
  control.name = name;
  control.min = '0';
  control.max = String(max);
  control.step = '1';
  control.inputMode = 'numeric';
  control.value = String(value);
  return control;
}

function shareLabel(pool, kind) {
  return pool.title + (kind === 'teacher' ? '教师课时' : '实验课时');
}

function shareSummary(shares, idKey) {
  return shares.map(share => {
    const poolTitle = share[idKey] === 'math' ? '数理教学部'
      : share[idKey] === 'systems' ? '工程教学部'
      : share[idKey] === 'design' ? '交叉实践中心'
      : share[idKey] === 'basic' ? '基础实验室'
      : share[idKey] === 'advanced' ? '综合实验室' : '计算实验室';
    return poolTitle + ' ' + share.hours + 'h';
  }).join('、');
}

export async function render(context) {
  const ctx = await context.get('/api/cobuild/context');
  const pane = el('section', undefined, 'pane cobuild-pane');
  pane.append(el('h2', '共建分摊约定'));
  pane.append(el('p', '按教学班配置整数课时：各参与教学部每班教师课时之和必须等于课程单班总教师课时，'
    + '各参与实验室每班实验课时之和必须等于单班总实验课时。确认后的约定计入生效供给，'
    + '并决定共建基础课的跨部门基础覆盖广度；更新约定会使旧签署立即失效。', 'muted'));

  const courseSelect = chooser('course',
    ctx.courses.map(course => [course.id, course.id + ' · ' + course.title]),
    ctx.agreements[0]?.course);
  const meta = el('div', undefined, 'cobuild-meta');
  const editor = el('div');
  const notice = el('p', undefined, 'muted');
  notice.setAttribute('role', 'status');
  pane.append(labeled('共建课程', courseSelect), meta, editor, notice);

  let currentAgreement = undefined;
  let teacherInputs = new Map();
  let labInputs = new Map();
  let saving = false;
  let loadTurn = 0;

  function setNotice(message, problem = false) {
    notice.textContent = message;
    notice.className = problem ? 'problem' : 'muted';
  }

  function renderMeta(course, agreement, revisions) {
    meta.replaceChildren();
    meta.append(el('p', '单班总教师 ' + course.teachingHours + 'h · 单班总实验 '
      + (course.labHours ?? 0) + 'h · 座位 ' + course.seats + ' · '
      + (course.shareable ? '同学期合班' : '专用班次'), 'cobuild-totals'));
    if (agreement) {
      const badge = el('p', '约定状态：' + statusText(agreement.status)
        + ' · 修订 ' + agreement.revision + ' · ' + agreement.stamp, 'fact cobuild-state');
      meta.append(badge);
    } else {
      meta.append(el('p', '尚未配置共建约定：当前按目录主挂部门「'
        + (ctx.teachers.find(pool => pool.id === course.department)?.title ?? course.department)
        + '」与主挂实验室全额核算。', 'muted'));
    }
    if (revisions?.length) {
      const history = el('details', undefined, 'cobuild-history');
      history.append(el('summary', '协议演进（' + revisions.length + ' 次修订）'));
      history.append(el('ul', undefined, 'records'),
        ...revisions.map(item => el('li', '修订 ' + item.revision + ' · '
          + statusText(item.status) + ' · ' + item.stamp
          + '；教师 ' + shareSummary(item.agreement.teacherShares, 'department')
          + '；实验 ' + shareSummary(item.agreement.labShares, 'lab'))));
      meta.append(history);
    }
  }

  function readShares() {
    return {
      teacherShares: ctx.teachers.map(pool => ({
        department: pool.id, hours: Number(teacherInputs.get(pool.id).value)
      })),
      labShares: ctx.labs.map(pool => ({
        lab: pool.id, hours: Number(labInputs.get(pool.id).value)
      }))
    };
  }

  function refreshSums() {
    const course = ctx.courses.find(item => item.id === courseSelect.value);
    const shares = readShares();
    const teacherSum = shares.teacherShares.reduce((sum, row) => sum + (Number.isFinite(row.hours) ? row.hours : 0), 0);
    const labSum = shares.labShares.reduce((sum, row) => sum + (Number.isFinite(row.hours) ? row.hours : 0), 0);
    const teacherOk = teacherSum === course.teachingHours;
    const labOk = labSum === (course.labHours ?? 0);
    sumLine.textContent = '教师分摊合计 ' + teacherSum + '/' + course.teachingHours + 'h'
      + (teacherOk ? ' ✓' : ' ✗ 必须严格守恒') + '　实验分摊合计 ' + labSum + '/'
      + (course.labHours ?? 0) + 'h' + (labOk ? ' ✓' : ' ✗ 必须严格守恒');
    sumLine.className = 'share-sum ' + (teacherOk && labOk ? 'ok' : 'bad');
    saveDraft.disabled = saving || !(teacherOk && labOk);
    saveConfirmed.disabled = saving || !(teacherOk && labOk);
  }

  const sumLine = el('p', '', 'share-sum');
  const saveDraft = button('保存草稿', () => save('draft'));
  const saveConfirmed = button('保存并确认约定', () => save('confirmed'));

  function renderEditor(course, agreement) {
    editor.replaceChildren();
    teacherInputs = new Map();
    labInputs = new Map();
    const teacherGrid = el('div', undefined, 'share-grid');
    const labGrid = el('div', undefined, 'share-grid');
    for (const pool of ctx.teachers) {
      const existing = agreement?.teacherShares.find(row => row.department === pool.id)?.hours;
      const fallback = course.department === pool.id ? course.teachingHours : 0;
      const control = hourInput('teacher-' + pool.id, existing ?? fallback, course.teachingHours);
      control.addEventListener('input', refreshSums);
      teacherInputs.set(pool.id, control);
      teacherGrid.append(labeled(shareLabel(pool, 'teacher'), control));
    }
    for (const pool of ctx.labs) {
      const existing = agreement?.labShares.find(row => row.lab === pool.id)?.hours;
      const fallback = course.lab === pool.id ? (course.labHours ?? 0) : 0;
      const control = hourInput('lab-' + pool.id, existing ?? fallback, course.labHours ?? 0);
      control.addEventListener('input', refreshSums);
      labInputs.set(pool.id, control);
      labGrid.append(labeled(shareLabel(pool, 'lab'), control));
    }
    const actions = el('div', undefined, 'actions cobuild-actions');
    actions.append(saveDraft, saveConfirmed);
    editor.append(el('h3', '参与教学部 · 每班整数教师课时'), teacherGrid,
      el('h3', '参与实验室 · 每班整数实验课时'), labGrid, sumLine, actions);
    refreshSums();
  }

  async function loadCourse() {
    const turn = ++loadTurn;
    const course = ctx.courses.find(item => item.id === courseSelect.value);
    setNotice('正在读取 ' + course.id + ' 的分摊约定');
    try {
      const detail = await get('/api/agreements/' + course.id);
      if (turn !== loadTurn || !context.active()) return;
      currentAgreement = detail.agreement ?? undefined;
      renderMeta(course, currentAgreement, detail.revisions);
      renderEditor(course, currentAgreement);
      setNotice(currentAgreement ? '可调整课时后保存为新修订；确认后立即重算供给并作废旧签署。'
        : '填写各方每班课时，合计与单班总量一致后即可保存。');
    } catch (error) {
      if (turn === loadTurn && context.active()) setNotice(error.message, true);
    }
  }

  async function save(status) {
    if (saving) return;
    const courseId = courseSelect.value;
    const payload = { course: courseId, status, ...readShares() };
    saving = true;
    saveDraft.disabled = true;
    saveConfirmed.disabled = true;
    setNotice('正在保存分摊约定');
    try {
      const code = 'WEB-' + crypto.randomUUID().replaceAll('-', '').slice(0, 20).toUpperCase();
      const result = await get('/api/actions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id: courseId, request: code,
          version: currentAgreement?.revision ?? 0,
          action: 'agreement-save', data: payload
        })
      });
      if (!context.active()) return;
      currentAgreement = result.agreement;
      const detail = await get('/api/agreements/' + courseId);
      if (!context.active()) return;
      currentAgreement = detail.agreement ?? result.agreement;
      const course = ctx.courses.find(item => item.id === courseId);
      renderMeta(course, currentAgreement, detail.revisions);
      renderEditor(course, currentAgreement);
      setNotice(status === 'confirmed'
        ? '已确认 · 修订 ' + result.revision + '，生效分摊已记入各资源池'
        : '草稿 · 修订 ' + result.revision + '，确认前共建课不得放行审阅');
    } catch (error) {
      if (context.active()) setNotice(error.message, true);
      refreshSums();
    } finally {
      saving = false;
      if (context.active()) refreshSums();
    }
  }

  let selectedCourse = courseSelect.value;
  courseSelect.addEventListener('change', () => {
    if (courseSelect.value === selectedCourse) return;
    selectedCourse = courseSelect.value;
    loadCourse();
  });
  await loadCourse();
  return pane;
}
