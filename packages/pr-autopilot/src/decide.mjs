// The state machine. `decide` is a pure function: no I/O, no clock, no randomness.
import { matchesAny } from './glob.mjs';

export const PHASES = ['waiting-checks', 'fixing', 'waiting-review', 'ready-to-merge', 'merged', 'needs-human', 'stopped'];
export const CHECKS = ['pending', 'passing', 'failing'];

/** @returns {object} the state of a change the loop has never seen */
export function initialState() {
  return { phase: 'waiting-checks', attempts: 0, headSha: null, failureKeys: [], reviewRequestedSha: null, readySha: null, mergeRequestedSha: null, reason: '' };
}

/** Throws an error naming the first bad field. */
export function assertObservation(o) {
  const bad = (m) => { throw new Error(`invalid observation${o?.id ? ` for change ${o.id}` : ''}: ${m}`); };
  if (!o || typeof o !== 'object') bad('must be an object');
  if (typeof o.id !== 'string' || !o.id) bad('id must be a non-empty string');
  if (typeof o.headSha !== 'string' || !o.headSha) bad('headSha must be a non-empty string');
  if (!CHECKS.includes(o.checks)) bad(`checks must be one of ${CHECKS.join(', ')}, got ${o.checks}`);
  if (!Array.isArray(o.reviews)) bad('reviews must be an array');
  if (!Array.isArray(o.labels)) bad('labels must be an array');
  if (o.files !== undefined && !Array.isArray(o.files)) bad('files must be an array when present');
}

/** Latest decision per reviewer on the current head. Reviews for other shas are ignored; `comment` never overrides. */
function currentVerdicts(obs) {
  const latest = new Map();
  for (const r of obs.reviews) {
    if (r.sha !== obs.headSha || (r.decision !== 'approve' && r.decision !== 'request-changes')) continue;
    latest.set(r.by, r.decision);
  }
  return latest;
}

/** Reviewers who approved the current head, never counting the author identity. */
export function approvalsFor(obs, config) {
  return [...currentVerdicts(obs)].filter(([by, d]) => d === 'approve' && by && by !== config.authorIdentity).map(([by]) => by);
}

const changesRequestedBy = (obs) => [...currentVerdicts(obs)].filter(([, d]) => d === 'request-changes').map(([by]) => by);

/**
 * The merge gate. Every reason that stops an automatic merge, empty when all gates hold.
 * @returns {{ok: boolean, reasons: string[]}}
 */
export function evaluateGate(obs, config) {
  const reasons = [];
  if (config.autoMerge !== true) reasons.push('autoMerge is off');
  if (obs.canMerge === false) reasons.push('provider has no merge capability');
  if (obs.checks !== 'passing') reasons.push(`checks are ${obs.checks}`);
  const n = approvalsFor(obs, config).length;
  if (n < config.requiredApprovals) reasons.push(`${n} of ${config.requiredApprovals} required approvals on ${obs.headSha}`);
  if (obs.labels.includes(config.holdLabel)) reasons.push(`label ${config.holdLabel} is set`);
  if (!config.mergeBranches.includes(obs.base)) reasons.push(`base branch ${obs.base} is not in mergeBranches`);
  if (!Array.isArray(obs.files)) reasons.push('file list unavailable, denyPaths cannot be checked');
  else {
    const denied = obs.files.filter((f) => matchesAny(f, config.denyPaths));
    if (denied.length) reasons.push(`denyPaths matched: ${denied.slice(0, 5).join(', ')}`);
  }
  if (obs.draft) reasons.push('change is a draft');
  if (obs.mergeable === false) reasons.push('change has conflicts');
  const blockers = changesRequestedBy(obs);
  if (blockers.length) reasons.push(`changes requested by ${blockers.join(', ')}`);
  return { ok: reasons.length === 0, reasons };
}

/**
 * Decide the next state and the actions to run. Replaying the same observation on the returned
 * state returns no further actions.
 * @param {object} prev state from initialState() or an earlier decide
 * @param {object} obs {id, headSha, base, checks, reviews:[{sha,decision,by}], mergeable, labels, draft, files, changeState, canMerge}
 * @param {object} config a validated config
 * @returns {{state: object, actions: object[]}}
 */
export function decide(prev, obs, config) {
  assertObservation(obs);
  const s = structuredClone(prev);
  const actions = [];
  const done = () => ({ state: s, actions });
  if (s.phase === 'merged' || s.phase === 'needs-human') return done();
  if (obs.changeState === 'merged') { s.phase = 'merged'; s.reason = 'merged outside the loop'; return done(); }

  const sha = obs.headSha;
  s.headSha = sha;
  s.failureKeys = s.failureKeys.filter((k) => k.startsWith(`${sha}|`));
  const dropReadyLabel = () => {
    if (!s.readySha) return;
    actions.push({ type: 'label', add: [], remove: [config.readyLabel] });
    s.readySha = null;
  };
  const stop = (reason) => { s.phase = 'stopped'; s.reason = reason; dropReadyLabel(); return done(); };

  if (obs.changeState === 'closed') return stop('change is closed');
  if (obs.draft) return stop('change is a draft');
  if (obs.labels.includes(config.holdLabel)) return stop(`label ${config.holdLabel} is set`);

  const events = [];
  if (obs.checks === 'failing') events.push({ key: `${sha}|checks`, why: 'checks failing' });
  for (const by of changesRequestedBy(obs)) events.push({ key: `${sha}|review|${by}`, why: `changes requested by ${by}` });
  if (obs.mergeable === false) events.push({ key: `${sha}|conflict`, why: 'change has conflicts' });

  if (events.length) {
    const fresh = events.filter((e) => !s.failureKeys.includes(e.key));
    s.phase = 'fixing';
    dropReadyLabel();
    if (!fresh.length) return done(); // already counted: wait for a new push
    s.attempts += 1;
    s.failureKeys.push(...fresh.map((e) => e.key));
    const why = fresh.map((e) => e.why).join('; ');
    if (!config.fixer.command || s.attempts > config.maxFixAttempts) {
      const cause = config.fixer.command ? `${config.maxFixAttempts} fix attempts used` : 'no fixer configured';
      s.phase = 'needs-human';
      s.reason = `${cause}; last failure: ${why}`;
      actions.push(
        { type: 'label', add: [config.needsHumanLabel], remove: [config.readyLabel, config.reviewLabel] },
        { type: 'notify', text: `needs a human: ${s.reason}` },
        { type: 'give-up', reason: s.reason },
      );
      return done();
    }
    s.reason = why;
    actions.push({ type: 'run-fixer', reason: why });
    return done();
  }

  if (obs.checks === 'pending') { s.phase = 'waiting-checks'; s.reason = 'checks pending'; dropReadyLabel(); return done(); }

  if (approvalsFor(obs, config).length < config.requiredApprovals) {
    s.phase = 'waiting-review';
    s.reason = 'no approval for the current head';
    dropReadyLabel();
    if (s.reviewRequestedSha !== sha) {
      s.reviewRequestedSha = sha;
      actions.push({ type: 'request-review' }, { type: 'label', add: [config.reviewLabel], remove: [] });
    }
    return done();
  }

  const gate = evaluateGate(obs, config);
  s.phase = 'ready-to-merge';
  s.reason = gate.ok ? 'every merge gate passed' : gate.reasons.join('; ');
  if (s.readySha !== sha) {
    s.readySha = sha;
    actions.push(
      { type: 'label', add: [config.readyLabel], remove: [config.reviewLabel] },
      { type: 'notify', text: gate.ok ? 'ready to merge, merging now' : `ready to merge by a human (${s.reason})` },
    );
  }
  if (gate.ok && s.mergeRequestedSha !== sha) { s.mergeRequestedSha = sha; actions.push({ type: 'merge' }); }
  return done();
}
