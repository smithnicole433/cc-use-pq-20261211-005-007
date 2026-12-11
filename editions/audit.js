import { createHash } from 'node:crypto';
import { degreeAudit } from '../curriculum/program.js';
import { capacityChanges, resourceAudit } from '../allocation/budget.js';
import { agreementFingerprint } from '../allocation/cobuild.js';

export function inputFingerprint(plan, portfolio, heads = new Map()) {
  return createHash('sha256').update(JSON.stringify({
    plan: [plan.id, plan.version],
    portfolio: portfolio.map(record => [record.id, record.edition]),
    agreements: agreementFingerprint(heads)
  })).digest('hex');
}

export function auditCandidate(plan, portfolio, catalog, cobuild = {}) {
  const heads = cobuild.heads ?? new Map();
  const effective = cobuild.effective ?? new Map();
  const unchanged = portfolio.filter(other => other.id !== plan.id);
  const degree = degreeAudit(plan, catalog, heads);
  const baseline = resourceAudit(portfolio, catalog, effective);
  const capacity = resourceAudit([...unchanged, plan], catalog, effective);
  return {
    fingerprint: inputFingerprint(plan, portfolio, heads),
    degree,
    capacity,
    changes: capacityChanges(baseline, capacity),
    comparableEditions: portfolio.map(item => ({ program: item.id, edition: item.edition, entrants: item.entrants })),
    agreements: [...effective.values()].map(agreement => ({
      course: agreement.course, revision: agreement.revision, status: agreement.status,
      teacherShares: agreement.teacherShares, labShares: agreement.labShares
    }))
  };
}

export function relevantSignatures(signatures, fingerprint) {
  return ['degree', 'capacity'].map(key => {
    const signature = signatures[key];
    return {
      key,
      recorded: signature ?? null,
      valid: Boolean(signature && signature.fingerprint === fingerprint)
    };
  });
}
