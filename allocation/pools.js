import { departmentNames } from '../curriculum/catalog.js';

// 教师资源池按教学部划分，实验资源池按实验室划分；每学期各有容量与保留时数。
export const teacherPools = Object.freeze([
  Object.freeze({ id: 'math', title: departmentNames.math, limit: 44, protectedHours: 20 }),
  Object.freeze({ id: 'systems', title: departmentNames.systems, limit: 50, protectedHours: 22 }),
  Object.freeze({ id: 'design', title: departmentNames.design, limit: 43, protectedHours: 13 })
]);

export const labPools = Object.freeze([
  Object.freeze({ id: 'basic', title: '基础实验室', limit: 31, protectedHours: 14 }),
  Object.freeze({ id: 'advanced', title: '综合实验室', limit: 30, protectedHours: 10 }),
  Object.freeze({ id: 'compute', title: '计算实验室', limit: 35, protectedHours: 12 })
]);

export const teacherPoolIds = Object.freeze(teacherPools.map(pool => pool.id));
export const labPoolIds = Object.freeze(labPools.map(pool => pool.id));

const poolIndex = new Map([
  ...teacherPools.map(pool => ['teacher', pool.id, pool]),
  ...labPools.map(pool => ['lab', pool.id, pool])
].map(([type, id, pool]) => [type + '/' + id, pool]));

export function poolDefinition(type, id) {
  return poolIndex.get(type + '/' + id);
}

export function poolTitle(type, id) {
  return poolDefinition(type, id)?.title ?? id;
}
