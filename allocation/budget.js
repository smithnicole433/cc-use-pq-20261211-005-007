import { terms } from '../curriculum/catalog.js';
import { groupAttributions } from './cobuild.js';
import { labPools, teacherPools } from './pools.js';

export function capacityCalendar() {
  return terms.flatMap(term => [
    ...teacherPools.map(({ id, limit, protectedHours, title }) => ({
      type: 'teacher', id, title, limit, protectedHours, term
    })),
    ...labPools.map(({ id, limit, protectedHours, title }) => ({
      type: 'lab', id, title, limit, protectedHours, term
    }))
  ]);
}

function groupedOfferings(programs, catalog, agreements = new Map()) {
  const groups = new Map();
  for (const program of programs) {
    for (const { course: id, term } of program.offerings) {
      const course = catalog.byId(id);
      const key = [term, id, course.shareable ? 'shared' : program.id].join('/');
      if (!groups.has(key)) {
        groups.set(key, { course, term, entries: [] });
      }
      groups.get(key).entries.push({ program: program.id, entrants: program.entrants });
    }
  }
  return [...groups.values()].map(({ course, term, entries }) => {
    entries.sort((left, right) => left.program.localeCompare(right.program, 'en'));
    const entrants = entries.reduce((total, member) => total + member.entrants, 0);
    const sections = Math.ceil(entrants / course.seats);
    const group = {
      course: course.id,
      title: course.title,
      term,
      department: course.department,
      lab: course.lab,
      entrants,
      sections,
      seats: sections * course.seats,
      teachingHours: sections * course.teachingHours,
      labHours: sections * (course.labHours ?? 0),
      entries
    };
    const attributions = groupAttributions(course, sections, agreements.get(course.id));
    group.teacherAttributions = attributions.teacher;
    group.labAttributions = attributions.lab;
    return group;
  }).sort((left, right) => left.term - right.term || left.course.localeCompare(right.course, 'en')
     || left.entries[0].program.localeCompare(right.entries[0].program, 'en'));
}

function budgetKey(type, id, term) {
  return [type, id, term].join('/');
}

function recordUsage(rows, group, type, id, hours) {
  const budget = rows.get(budgetKey(type, id, group.term));
  budget.hours += hours;
  budget.uses.push({
    course: group.course, sections: group.sections, hours,
    members: group.entries.map(entry => entry.program)
  });
}

export function resourceAudit(programs, catalog, agreements = new Map()) {
  const rooms = new Map(capacityCalendar().map(entry => [
    budgetKey(entry.type, entry.id, entry.term), { ...entry, hours: 0, uses: [] }
  ]));
  const offerings = groupedOfferings(programs, catalog, agreements);
  for (const group of offerings) {
    for (const attribution of group.teacherAttributions) {
      recordUsage(rooms, group, 'teacher', attribution.id, attribution.hours);
    }
    for (const attribution of group.labAttributions) {
      recordUsage(rooms, group, 'lab', attribution.id, attribution.hours);
    }
  }
  const budgets = [...rooms.values()].map(row => ({
    ...row,
    available: row.limit - row.protectedHours,
    remaining: row.limit - row.protectedHours - row.hours
  }));
  const overbooked = budgets.filter(row => row.remaining < 0).map(row => ({
    code: 'CAPACITY', type: row.type, pool: row.id, term: row.term,
    demand: row.hours, available: row.available, excess: -row.remaining
  }));
  return { offerings, budgets, overbooked, passed: overbooked.length === 0 };
}

function demandKey(row) {
  return [row.type, row.id, row.term].join('/');
}

export function capacityChanges(before, after) {
  const previous = new Map(before.budgets.map(row => [demandKey(row), row]));
  return after.budgets.flatMap(row => {
    const prior = previous.get(demandKey(row));
    if (row.hours === prior.hours) return [];
    return [{
      pool: row.title, type: row.type, term: row.term, id: row.id,
      before: prior.hours, after: row.hours, available: row.available,
      remainingBefore: prior.remaining, remainingAfter: row.remaining
    }];
  });
}
