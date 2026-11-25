// Run the reviewers on one change, turn their verdicts into a decision, and post it.
import { ProviderError, isProviderError, assertShape } from '@shipseat/hub';
import { redact } from '@shipseat/log';
import { decide } from './decide.mjs';
import { validateVerdict } from './verdict.mjs';
import { redactText, loadTemplate, buildPrompt, SYSTEM } from './prompt.mjs';

const CHANGE_KEYS = ['id', 'headSha', 'title', 'body'];
const REVIEW_VERDICT = { approve: 'approve', block: 'request-changes', 'needs-human': 'comment' };

/** Check a change reference `{ id, headSha, title, body? }`; returns error strings. */
export function validateChange(change) {
  if (change === null || typeof change !== 'object' || Array.isArray(change)) return ['change must be an object'];
  const errors = Object.keys(change).filter((k) => !CHANGE_KEYS.includes(k)).map((k) => `unknown field ${k}`);
  if (!(typeof change.id === 'string' && change.id) && !Number.isInteger(change.id)) errors.push('id must be a non-empty string or an integer');
  if (!/^[A-Za-z0-9]{4,64}$/.test(change.headSha ?? '')) errors.push('headSha must be 4-64 letters or digits');
  if (typeof change.title !== 'string' || !change.title) errors.push('title must be a non-empty string');
  if (change.body !== undefined && typeof change.body !== 'string') errors.push('body must be a string');
  return errors;
}

/** Run `fn` over `items` with at most `limit` in flight, keeping input order. `fn` must not throw. */
export async function pool(items, limit, fn) {
  const out = new Array(items.length);
  let next = 0;
  const worker = async () => { while (next < items.length) { const i = next++; out[i] = await fn(items[i], i); } };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}

/** One reviewer, one deadline for all its attempts (first try plus repairs). Resolves to a valid verdict or throws. */
async function ask(reviewer, provider, prompt, config) {
  const ac = new AbortController();
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => {
      ac.abort();
      reject(new ProviderError('cancelled', `reviewer ${reviewer.id} timed out after ${config.timeoutMs} ms`, { providerCode: 'timeout' }));
    }, config.timeoutMs);
  });
  timeout.catch(() => {}); // a deadline that fires between attempts is raised by the next race
  const first = [{ role: 'user', content: prompt }];
  let messages = first;
  try {
    for (let attempt = 0; ; attempt++) {
      try {
        const res = await Promise.race([provider.complete({ model: reviewer.model, system: SYSTEM, messages, validate: validateVerdict, signal: ac.signal }), timeout]);
        const checked = validateVerdict(res?.output);
        if (!checked.ok) throw new ProviderError('invalid-output', checked.errors.join('; '));
        return checked.value;
      } catch (err) {
        if (!isProviderError(err, 'invalid-output') || attempt >= config.repairAttempts) throw err;
        messages = [...first, { role: 'user', content: `Your previous reply failed validation: ${err.message}. Reply again with one valid JSON object only.` }];
      }
    }
  } finally {
    clearTimeout(timer);
  }
}

const reasonOf = (err) => (err?.providerCode === 'timeout' ? 'timeout' : isProviderError(err) ? err.kind : 'error');

async function review(reviewer, provider, prompt, config, log) {
  const base = { reviewerId: reviewer.id, provider: reviewer.provider, model: reviewer.model, weight: config.weights[reviewer.id] ?? reviewer.weight ?? 1 };
  const attempts = config.onUnavailable === 'retry-then-block' ? 2 : 1;
  let last;
  for (let i = 0; i < attempts; i++) {
    const t0 = Date.now();
    try {
      const v = await ask(reviewer, provider, prompt, config);
      log.info('reviewer.verdict', `${reviewer.id}: ${v.verdict}`, { reviewer: reviewer.id, verdict: v.verdict, findings: v.findings.length, durationMs: Date.now() - t0 });
      return { ...base, status: 'ok', verdict: v.verdict, summary: v.summary, findings: v.findings };
    } catch (err) {
      last = err;
      log.warn('reviewer.unavailable', `${reviewer.id}: ${err.message}`, { reviewer: reviewer.id, reason: reasonOf(err), attempt: i + 1, durationMs: Date.now() - t0 });
    }
  }
  return { ...base, status: 'unavailable', reason: reasonOf(last) };
}

/**
 * Run the panel on one change.
 * @param {object} args
 * @param {{id: string, headSha: string, title: string, body?: string}} args.change
 * @param {string} args.diff
 * @param {object} args.config full config (see DEFAULTS)
 * @param {{llm: Record<string, object>}} args.providers llm providers by name
 * @param {object} args.log
 * @returns {Promise<{decision: string, reasons: string[], verdicts: object[], changeId: string, headSha: string, redactions: number}>}
 */
export async function runPanel({ change, diff, config, providers, log }) {
  const errors = validateChange(change);
  if (errors.length) throw new Error(`change: ${errors.join('; ')}`);
  if (typeof diff !== 'string' || !diff) throw new Error(`change ${change.id}: diff is empty`);
  if (!config.reviewers.length) throw new Error('no reviewers configured');
  for (const r of config.reviewers) {
    if (!providers?.llm?.[r.provider]) throw new Error(`reviewer ${r.id}: no llm provider named ${r.provider}`);
  }
  const meta = { changeId: String(change.id), headSha: change.headSha };

  return log.action('review-panel.review', async () => {
    const bytes = Buffer.byteLength(diff);
    if (bytes > config.maxDiffBytes) {
      const reason = `diff is ${bytes} bytes, over the ${config.maxDiffBytes} byte limit; not sent to any reviewer`;
      log.warn('diff.too-large', reason, { bytes, maxDiffBytes: config.maxDiffBytes });
      return { ...meta, decision: 'needs-human', reasons: [reason], verdicts: [], redactions: 0 };
    }
    const safe = {
      diff: redactText(diff, config.extraRedactPatterns),
      title: redactText(change.title, config.extraRedactPatterns),
      body: redactText(change.body ?? '', config.extraRedactPatterns),
    };
    const redactions = safe.diff.count + safe.title.count + safe.body.count;
    log.info('redact.applied', `${redactions} replacements before sending`, { count: redactions });

    const template = loadTemplate(config.promptFile);
    const verdicts = await pool(config.reviewers, config.concurrency, (r) => {
      const prompt = buildPrompt(template, { role: r.role, change: { ...change, title: safe.title.text, body: safe.body.text }, diff: safe.diff.text });
      return review(r, providers.llm[r.provider], prompt, config, log);
    });
    const result = decide(verdicts, config);
    log.info('panel.decision', `${result.decision}: ${result.reasons.join('; ')}`, { decision: result.decision, rule: config.rule, available: verdicts.filter((v) => v.status === 'ok').length, total: verdicts.length });
    return { ...meta, ...result, redactions };
  }, meta);
}

/** Plain-text body for the posted review: decision, reasons, then each reviewer's summary and findings. */
export function formatReviewBody(result, config) {
  const lines = [`Review panel decision: ${result.decision} (rule: ${config.rule}, commit ${result.headSha})`, '', ...result.reasons.map((r) => `- ${r}`)];
  for (const v of result.verdicts) {
    lines.push('', v.status === 'ok' ? `${v.reviewerId} (${v.model}): ${v.verdict}` : `${v.reviewerId} (${v.model}): unavailable (${v.reason})`);
    if (v.summary) lines.push(v.summary);
    for (const f of v.findings ?? []) lines.push(`- [${f.severity}] ${f.file}${f.line ? `:${f.line}` : ''} ${f.message}`);
  }
  lines.push('', 'Model review is advice, not proof. A person decides what to merge.');
  return redact(lines.join('\n'));
}

/**
 * Run the panel, then post one combined review bound to the head sha.
 * A moved head gives `{ stale: true, posted: false }` and posts nothing; `dryRun` posts nothing.
 * @param {object} args same as runPanel, plus `providers.changeReview` and `dryRun`
 */
export async function submitPanel({ dryRun = false, ...args }) {
  const { change, config, providers, log } = args;
  if (!dryRun) assertShape('changeReview', providers?.changeReview);
  const result = await runPanel(args);
  const body = formatReviewBody(result, config);
  const verdict = REVIEW_VERDICT[result.decision];
  if (dryRun) {
    log.info('submit.dry-run', `would post ${verdict} on change ${change.id} at ${change.headSha}`, { verdict, changeId: String(change.id), headSha: change.headSha });
    return { ...result, posted: false, stale: false, dryRun: true, body };
  }
  try {
    const posted = await log.action('review-panel.submit', () => providers.changeReview.submitReview(change.id, { sha: change.headSha, verdict, body, reviewer: config.identity }), { changeId: String(change.id), headSha: change.headSha });
    return { ...result, posted: true, stale: false, reviewId: posted?.id ?? null, body };
  } catch (err) {
    if (!isProviderError(err, 'stale')) throw err;
    log.warn('submit.stale', `change ${change.id} moved past ${change.headSha}; nothing posted`, { changeId: String(change.id), headSha: change.headSha });
    return { ...result, posted: false, stale: true, body };
  }
}
