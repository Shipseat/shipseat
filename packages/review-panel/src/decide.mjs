// Decision rules: a pure function from reviewer verdicts to one decision.

/** One-line description of every rule. */
export const RULES = Object.freeze({
  unanimous: 'approve only when every available reviewer approves',
  majority: 'approve when more than half of the available reviewers approve',
  'any-block': 'block when any reviewer requests changes, otherwise approve',
  quorum: 'approve when at least `quorum` reviewers approve',
  weighted: 'approve when the summed weight of approvals is above `threshold`',
});

const weightOf = (v, config) => config.weights?.[v.reviewerId] ?? v.weight ?? 1;
const hasBlocker = (v) => v.findings?.some((f) => f.severity === 'blocker') ?? false;
const sum = (list, config) => list.reduce((s, v) => s + weightOf(v, config), 0);

/**
 * Turn reviewer verdicts into one decision.
 *
 * A verdict is `{ reviewerId, status: 'ok' | 'unavailable', verdict?, findings?, weight?, reason? }`.
 * Any `request-changes` or blocker finding blocks; a comment is a vote that neither approves nor blocks.
 * Ties and "nobody blocked but not enough approved" give `needs-human`.
 * @param {object[]} verdicts
 * @param {object} config full config (see DEFAULTS)
 * @returns {{decision: 'approve'|'block'|'needs-human', reasons: string[], verdicts: object[]}}
 */
export function decide(verdicts, config) {
  const done = (decision, reasons) => ({ decision, reasons, verdicts });
  const ok = verdicts.filter((v) => v.status === 'ok');
  const missing = verdicts.filter((v) => v.status !== 'ok');
  const missingText = missing.map((v) => `${v.reviewerId} (${v.reason ?? 'unavailable'})`).join(', ');

  if (missing.length && config.onUnavailable !== 'ignore') return done('block', [`unavailable reviewers: ${missingText}`]);
  const reasons = missing.length ? [`ignored unavailable reviewers: ${missingText}`] : [];
  if (!ok.length) return done('needs-human', [...reasons, 'no reviewer produced a verdict']);

  if (config.blockerOverrides !== false) {
    const blockers = ok.filter(hasBlocker).map((v) => v.reviewerId);
    if (blockers.length) return done('block', [...reasons, `blocker finding from: ${blockers.join(', ')}`]);
  }

  const approvals = ok.filter((v) => v.verdict === 'approve');
  const changes = ok.filter((v) => v.verdict === 'request-changes');
  const n = ok.length;
  const a = approvals.length;
  const r = changes.length;
  const notApproved = () => (r ? done('block', [...reasons, `changes requested by: ${changes.map((v) => v.reviewerId).join(', ')}`]) : done('needs-human', [...reasons, 'not enough approvals and nobody requested changes']));
  const approved = (why) => done('approve', [...reasons, why]);
  const tie = (why) => done('needs-human', [...reasons, `tie: ${why}`]);

  switch (config.rule) {
    case 'unanimous':
      return a === n ? approved(`all ${n} reviewers approve`) : notApproved();
    case 'majority':
      if (a * 2 > n) return approved(`${a} of ${n} reviewers approve`);
      return a * 2 === n ? tie(`${a} of ${n} reviewers approve`) : notApproved();
    case 'any-block':
      return r ? notApproved() : approved('no reviewer requested changes');
    case 'quorum':
      return a >= config.quorum ? approved(`${a} approvals, quorum is ${config.quorum}`) : notApproved();
    case 'weighted': {
      const w = sum(approvals, config);
      if (w > config.threshold) return approved(`approval weight ${w} is above threshold ${config.threshold}`);
      return w === config.threshold ? tie(`approval weight ${w} equals threshold ${config.threshold}`) : notApproved();
    }
    default:
      throw new Error(`unknown rule ${config.rule}`);
  }
}
