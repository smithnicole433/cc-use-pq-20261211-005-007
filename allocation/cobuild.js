import { assertFact, identifier, number, select } from '../curriculum/input.js';
import { labPoolIds, teacherPoolIds } from './pools.js';

export const AGREEMENT_STATUSES = Object.freeze(['draft', 'confirmed']);

export const COBUILD_UNCONFIRMED = 'COBUILD_UNCONFIRMED';
export const AGREEMENT_CONSERVATION = 'AGREEMENT_CONSERVATION';
export const AGREEMENT_CAPACITY = 'AGREEMENT_CAPACITY';
export const STALE_AGREEMENT = 'STALE_AGREEMENT';

/**
 * 校验并归一化一份共建分摊约定。
 *
 * 约定按「每个教学班」描述：teacherShares 的小时之和必须严格等于课程单班
 * 总教师课时 course.teachingHours；labShares 之和必须严格等于单班总实验
 * 课时 course.labHours。所有课时均为非负整数，资源池不得重复出现。
 */
export function normalizeAgreement(data, course) {
  assertFact(data && typeof data === 'object' && !Array.isArray(data),
    'AGREEMENT_FIELDS', '分摊约定字段有误');
  const courseId = identifier(data.course, '课程编号');
  assertFact(courseId === course.id, 'AGREEMENT_COURSE', '分摊约定与课程不一致',
    { expected: course.id, actual: courseId });
  const status = select(data.status, AGREEMENT_STATUSES, '确认状态');
  const teacherShares = parseShares(data.teacherShares, 'teacher', course.teachingHours);
  const labShares = parseShares(data.labShares, 'lab', course.labHours ?? 0);
  return { course: course.id, status, teacherShares, labShares };
}

function parseShares(value, kind, expectedTotal) {
  const isTeacher = kind === 'teacher';
  const idKey = isTeacher ? 'department' : 'lab';
  const allowed = isTeacher ? teacherPoolIds : labPoolIds;
  const label = isTeacher ? '教学部' : '实验室';
  assertFact(Array.isArray(value) && value.length >= 1 && value.length <= allowed.length,
    'AGREEMENT_SHARES', '每类分摊须列出 ' + allowed.length + ' 个资源池以内的参与方');
  const seen = new Set();
  const shares = [];
  let total = 0;
  for (const row of value) {
    assertFact(row && typeof row === 'object' && !Array.isArray(row),
      'AGREEMENT_SHARES', '分摊行格式有误');
    const id = select(row[idKey], allowed, label + '编号');
    assertFact(!seen.has(id), 'AGREEMENT_DUPLICATE', label + '分摊不得重复', { [idKey]: id });
    seen.add(id);
    const hours = number(row.hours, label + '每班课时', 0, 240);
    total += hours;
    shares.push({ [idKey]: id, hours });
  }
  assertFact(total === expectedTotal, AGREEMENT_CONSERVATION,
    (isTeacher ? '教师' : '实验') + '课时分摊之和为 ' + total + '，必须严格等于单班总'
      + (isTeacher ? '教师' : '实验') + '课时 ' + expectedTotal,
    { kind, expected: expectedTotal, actual: total });
  return shares;
}

/**
 * 把单班分摊按开班数放大为班组级归属。没有生效约定时回退到目录主挂的
 * 单一教学部/实验室，保持原有单部门课程核算行为。
 */
export function groupAttributions(course, sections, agreement) {
  if (!agreement) {
    return {
      teacher: [{ id: course.department, hours: course.teachingHours * sections }],
      lab: course.lab ? [{ id: course.lab, hours: (course.labHours ?? 0) * sections }] : []
    };
  }
  const teacher = agreement.teacherShares
    .filter(share => share.hours > 0)
    .map(share => ({ id: share.department, hours: share.hours * sections, perClass: share.hours }));
  const lab = agreement.labShares
    .filter(share => share.hours > 0)
    .map(share => ({ id: share.lab, hours: share.hours * sections, perClass: share.hours }));
  return { teacher, lab };
}

/** 约定指纹材料：任何修订（含草稿）都必须使旧签审阅失效。 */
export function agreementFingerprint(agreements) {
  return [...agreements.values()]
    .map(agreement => [
      agreement.course, agreement.revision, agreement.status,
      agreement.teacherShares, agreement.labShares
    ])
    .sort((left, right) => left[0].localeCompare(right[0], 'en'));
}

export function agreementStatusText(status) {
  return status === 'confirmed' ? '已确认' : '草稿';
}
