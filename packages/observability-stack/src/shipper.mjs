// `ship`: tail *.jsonl logs and push valid lines to Loki. Offsets advance only after a successful push.
import { closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, readSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { validateLine } from '@shipseat/log';

const HEAD_BYTES = 64;
const LABELS = ['repo', 'component', 'level']; // low cardinality only; runId and event stay in the line
const sleepMs = (ms, signal) => new Promise((resolve) => {
  if (signal?.aborted) return resolve();
  const t = setTimeout(done, ms);
  function done() { signal?.removeEventListener('abort', done); clearTimeout(t); resolve(); }
  signal?.addEventListener('abort', done, { once: true });
});

/** Read the state file: { files: { name: { offset, head } } }. A missing file is an empty state; a corrupt one is an error. */
export function loadState(file) {
  if (!existsSync(file)) return { files: {} };
  try {
    const s = JSON.parse(readFileSync(file, 'utf8'));
    if (!s || typeof s.files !== 'object') throw new Error('no files object');
    return s;
  } catch (err) { throw new Error(`state file ${file} is unreadable (${err.message}); fix or delete it`); }
}

function saveState(file, state) {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  writeFileSync(tmp, JSON.stringify(state, null, 2) + '\n');
  renameSync(tmp, file);
}

function readRange(file, start, length) {
  const buf = Buffer.alloc(length);
  const fd = openSync(file, 'r');
  try {
    let got = 0;
    while (got < length) {
      const n = readSync(fd, buf, got, length - got, start + got);
      if (n === 0) break;
      got += n;
    }
    return buf.subarray(0, got);
  } finally { closeSync(fd); }
}

/** Build the Loki push body for a list of valid contract lines. Streams are grouped by label set. */
export function buildPushBody(entries) {
  const streams = new Map();
  for (const { line, text } of entries) {
    const labels = Object.fromEntries(LABELS.map((k) => [k, line[k]]));
    const key = LABELS.map((k) => labels[k]).join('\u0000');
    if (!streams.has(key)) streams.set(key, { stream: labels, values: [] });
    streams.get(key).values.push([String(BigInt(Date.parse(line.ts)) * 1_000_000n), text]);
  }
  return { streams: [...streams.values()] };
}

/**
 * POST a body to Loki. Retries network errors, 429 and 5xx with exponential backoff; other 4xx fail at once.
 * Returns the number of retries used.
 */
export async function pushToLoki({ lokiUrl, body, fetchFn = fetch, retries = 5, backoffMs = 500, sleep = sleepMs }) {
  const url = `${lokiUrl.replace(/\/$/, '')}/loki/api/v1/push`;
  const payload = JSON.stringify(body);
  let last;
  for (let attempt = 0; attempt <= retries; attempt++) {
    if (attempt > 0) await sleep(backoffMs * 2 ** (attempt - 1));
    try {
      const res = await fetchFn(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: payload });
      if (res.ok) return attempt;
      const detail = `${res.status} ${(await res.text().catch(() => '')).slice(0, 200)}`.trim();
      if (res.status !== 429 && res.status < 500) throw Object.assign(new Error(`Loki rejected the push at ${url}: ${detail}`), { fatal: true });
      last = new Error(`Loki push at ${url} failed: ${detail}`);
    } catch (err) {
      if (err.fatal) throw err;
      last = err.message.includes(url) ? err : new Error(`Loki push at ${url} failed: ${err.message}`);
    }
  }
  throw new Error(`${last.message} (gave up after ${retries + 1} attempts)`);
}

/** Ship one file. Returns { shipped, dropped, batches, retries }. Throws on a failed push, leaving the offset at the last success. */
async function shipFile({ dir, name, state, stateFile, c, log, push }) {
  const file = join(dir, name);
  const size = statSync(file).size;
  let rec = state.files[name] ?? { offset: 0, head: '' };
  if (rec.offset > 0) {
    const same = size >= rec.offset && readRange(file, 0, Math.min(rec.offset, HEAD_BYTES)).toString('hex') === rec.head;
    if (!same) { log.warn('ship.reset', `${name} was truncated or replaced, reading from the start`, { file: name, offset: rec.offset, size }); rec = { offset: 0, head: '' }; }
  }
  const out = { shipped: 0, dropped: 0, batches: 0, retries: 0 };
  if (size <= rec.offset) { state.files[name] = rec; return out; }

  const chunk = readRange(file, rec.offset, size - rec.offset);
  const complete = chunk.lastIndexOf(0x0a) + 1; // a trailing partial line waits for its newline
  const lines = [];
  let pos = 0;
  while (pos < complete) {
    const end = chunk.indexOf(0x0a, pos);
    lines.push({ text: chunk.toString('utf8', pos, end), end: rec.offset + end + 1 });
    pos = end + 1;
  }

  const commit = (offset) => {
    const head = readRange(file, 0, Math.min(offset, HEAD_BYTES)).toString('hex');
    rec = { offset, head };
    state.files[name] = rec;
    saveState(stateFile, state);
  };

  let batch = [];
  const flush = async (upTo) => {
    if (batch.length) {
      out.retries += await push(buildPushBody(batch));
      out.shipped += batch.length;
      out.batches += 1;
      batch = [];
    }
    commit(upTo);
  };
  for (const { text, end } of lines) {
    let line;
    try { line = JSON.parse(text); } catch { line = null; }
    if (line && !validateLine(line).length) batch.push({ line, text });
    else if (text.trim()) out.dropped += 1;
    if (batch.length >= c.batchSize) await flush(end);
  }
  if (lines.length) await flush(lines[lines.length - 1].end);
  return out;
}

/** One pass over every *.jsonl file in logDir. Failures are collected per file; the pass then throws. */
export async function shipOnce({ config: c, log, fetchFn, retries, backoffMs, sleep }) {
  const total = { files: 0, shipped: 0, dropped: 0, batches: 0, retries: 0 };
  if (!existsSync(c.logDir)) { log.warn('ship.nodir', `log directory ${c.logDir} does not exist, nothing to ship`, { logDir: c.logDir }); return total; }
  const state = loadState(c.stateFile);
  const push = (body) => pushToLoki({ lokiUrl: c.lokiUrl, body, fetchFn, retries, backoffMs, sleep });
  const failures = [];
  for (const name of readdirSync(c.logDir).filter((n) => n.endsWith('.jsonl')).sort()) {
    try {
      const r = await shipFile({ dir: c.logDir, name, state, stateFile: c.stateFile, c, log, push });
      total.files += 1;
      for (const k of ['shipped', 'dropped', 'batches', 'retries']) total[k] += r[k];
      if (r.dropped) log.warn('ship.dropped', `${name}: dropped ${r.dropped} invalid lines`, { file: name, dropped: r.dropped });
      if (r.shipped) log.info('ship.file', `${name}: shipped ${r.shipped} lines in ${r.batches} batches`, { file: name, shipped: r.shipped, batches: r.batches });
    } catch (err) {
      failures.push(`${name}: ${err.message}`);
      log.error('ship.file.fail', `${name}: ${err.message}`, { file: name });
    }
  }
  if (failures.length) throw Object.assign(new Error(`shipping failed for ${failures.length} file(s): ${failures.join(' | ')}`), { total });
  return total;
}

/**
 * `ship`: with once, one pass and return; otherwise poll every pollSeconds until the signal aborts.
 * A failed pass in poll mode is logged and retried on the next poll.
 */
export function ship({ config: c, log, once = false, signal, ...io }) {
  return log.action('ship', async () => {
    if (once) {
      const t = await shipOnce({ config: c, log, ...io });
      if (!t.shipped && !t.dropped) log.info('ship.nothing', 'no new lines, nothing shipped');
      return t;
    }
    let last;
    while (!signal?.aborted) {
      try {
        last = await shipOnce({ config: c, log, ...io });
        if (last.shipped) log.info('ship.pass', `shipped ${last.shipped} lines`, { shipped: last.shipped });
      } catch (err) { log.warn('ship.pass.fail', `pass failed, will retry in ${c.pollSeconds}s: ${err.message}`); }
      await (io.sleep ?? sleepMs)(c.pollSeconds * 1000, signal);
    }
    return last ?? { files: 0, shipped: 0, dropped: 0, batches: 0, retries: 0 };
  });
}

/**
 * `smoke`: wait for Loki, ship a marker line through the shipper, query it back.
 * Throws when the marker is not found within timeoutSeconds.
 */
export function smoke({ config: c, log, timeoutSeconds = 60, fetchFn = fetch, sleep = sleepMs, pollMs = 1000 }) {
  return log.action('smoke', async () => {
    const base = c.lokiUrl.replace(/\/$/, '');
    const deadline = Date.now() + timeoutSeconds * 1000;
    const until = async (what, probe) => {
      let lastErr = 'no response';
      for (;;) {
        try { const r = await probe(); if (r.ok) return r.value; lastErr = r.reason ?? lastErr; } catch (err) { lastErr = err.message; }
        if (Date.now() >= deadline) throw new Error(`${what} not satisfied within ${timeoutSeconds}s at ${base} (${lastErr})`);
        await sleep(pollMs);
      }
    };
    await until('Loki readiness', async () => { const r = await fetchFn(`${base}/ready`); return { ok: r.ok, reason: `status ${r.status}` }; });

    const marker = `smoke-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
    const dir = mkdtempSync(join(tmpdir(), 'shipseat-smoke-'));
    const line = { protocol: 1, ts: new Date().toISOString(), level: 'info', repo: 'smoke', component: 'smoke', runId: marker, event: 'smoke.marker', message: 'observability smoke marker' };
    writeFileSync(join(dir, 'smoke.jsonl'), JSON.stringify(line) + '\n');
    const probeConfig = { ...c, logDir: dir, stateFile: join(dir, 'state.json'), batchSize: 1 };
    let shipped;
    try { shipped = await shipOnce({ config: probeConfig, log, fetchFn, sleep }); } finally { rmSync(dir, { recursive: true, force: true }); }
    if (shipped.shipped !== 1) throw new Error(`smoke marker was not shipped (shipped=${shipped.shipped}, dropped=${shipped.dropped})`);

    const params = new URLSearchParams({ query: `{repo="smoke", component="smoke"} |= "${marker}"`, limit: '5', start: String((Date.parse(line.ts) - 60_000) * 1_000_000), end: String((Date.now() + 60_000) * 1_000_000) });
    await until('smoke marker query', async () => {
      const r = await fetchFn(`${base}/loki/api/v1/query_range?${params}`);
      if (!r.ok) return { ok: false, reason: `status ${r.status}` };
      const found = (await r.json())?.data?.result?.some((s) => s.values?.some((v) => v[1].includes(marker)));
      return { ok: Boolean(found), reason: 'marker not visible yet' };
    });
    log.info('smoke.found', 'marker line was shipped and queried back', { marker });
    return { marker };
  });
}
