import { number, select } from '../curriculum/input.js';
import { departmentNames } from '../curriculum/catalog.js';
import { resourceAudit } from './budget.js';

const modes = ['all', 'teacher', 'lab'];

function termDemand(audit, term, type) {
  return audit.budgets.filter(row => row.term === term
    && (type === 'all' || row.type === type)).map(row => ({
    id: row.id,
    title: row.title,
    type: row.type,
    available: row.available,
    reserved: row.protectedHours,
    committed: row.hours,
    remaining: row.remaining,
    programCount: new Set(row.uses.flatMap(use => use.members)).size
  }));
}

function roster(programs, courses, term, agreements = new Map()) {
  const departmentFor = new Map(courses.map(course => [course.id, course.department]));
  return programs.flatMap(program => {
    const scheduled = program.offerings.filter(offering => offering.term === term);
    if (!scheduled.length) return [];
    const departmentIds = new Set();
    for (const item of scheduled) {
      departmentIds.add(departmentFor.get(item.course));
      const agreement = agreements.get(item.course);
      if (agreement) {
        for (const share of agreement.teacherShares) {
          if (share.hours > 0) departmentIds.add(share.department);
        }
      }
    }
    return [{
      id: program.id, title: program.title, edition: program.edition, entrants: program.entrants,
      departments: [...departmentIds].map(id => departmentNames[id])
    }];
  });
}

export function portfolioTerm(programs, catalog, term = 1, type = 'all', agreements = new Map()) {
  number(term, '供给学期', 1, 6);
  select(type, modes, '资源类别');
  const audit = resourceAudit(programs, catalog, agreements);
  const budgets = termDemand(audit, term, type);
  return {
    term,
    type,
    budgets,
    portfolio: roster(programs, catalog.inDependencyOrder(), term, agreements)
  };
}

export function portfolioPool(programs, catalog, term, type, id, agreements = new Map()) {
  const summary = portfolioTerm(programs, catalog, term, type, agreements);
  const budget = summary.budgets.find(item => item.id === id);
  if (!budget) return undefined;
  const audit = resourceAudit(programs, catalog, agreements);
  const attributionKey = budget.type === 'teacher' ? 'teacherAttributions' : 'labAttributions';
  const rows = audit.offerings
    .filter(group => group.term === term)
    .flatMap(group => group[attributionKey]
      .filter(attribution => attribution.id === id)
      .map(attribution => ({
        course: group.course, title: group.title, entries: group.entries, sections: group.sections,
        seats: group.seats, hours: attribution.hours
      })));
  return { term, budget, offerings: rows };
}
