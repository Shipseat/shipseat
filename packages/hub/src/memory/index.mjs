// In-memory reference implementations of every port. Used for tests, demos and as the
// executable definition of each port's behaviour.
import { ProviderError, WORK_STATES } from '../ports.mjs';

const clone = (v) => structuredClone(v);

export class MemoryWorkTracker {
  #items = new Map();
  #seq = 0;

  async listItems({ labels = [], state } = {}) {
    return [...this.#items.values()]
      .filter((i) => labels.every((l) => i.labels.includes(l)) && (!state || i.state === state))
      .map(clone);
  }
  async getItem(id) {
    const i = this.#items.get(String(id));
    if (!i) throw new ProviderError('not-found', `item ${id}`);
    return clone(i);
  }
  async createItem({ title, body = '', labels = [] }) {
    if (!title) throw new ProviderError('fatal', 'title required');
    const id = String(++this.#seq);
    this.#items.set(id, { id, title, body, labels: [...labels], state: 'open', owner: null, comments: [] });
    return clone(this.#items.get(id));
  }
  async updateItem(id, patch) {
    const i = this.#items.get(String(id));
    if (!i) throw new ProviderError('not-found', `item ${id}`);
    if (patch.state && !WORK_STATES.includes(patch.state)) throw new ProviderError('fatal', `bad state ${patch.state}`);
    for (const k of ['title', 'body', 'labels', 'state']) if (patch[k] !== undefined) i[k] = clone(patch[k]);
    if (patch.state === 'open') i.owner = null;
    return clone(i);
  }
  async addComment(id, body) {
    const i = this.#items.get(String(id));
    if (!i) throw new ProviderError('not-found', `item ${id}`);
    i.comments.push(body);
  }
  // capability: atomic-claim. Single-threaded JS makes this check-and-set atomic here;
  // a real provider must get the same guarantee from its backend.
  async claim(id, owner) {
    const i = this.#items.get(String(id));
    if (!i) throw new ProviderError('not-found', `item ${id}`);
    if (i.state !== 'open') return { ok: false, owner: i.owner };
    i.state = 'claimed';
    i.owner = owner;
    return { ok: true, owner };
  }
  async release(id, owner) {
    const i = this.#items.get(String(id));
    if (!i) throw new ProviderError('not-found', `item ${id}`);
    if (i.owner !== owner) throw new ProviderError('conflict', 'not the owner');
    i.state = 'open';
    i.owner = null;
  }
}

export class MemorySourceControl {
  #refs = new Map();
  #commits = new Map();
  #n = 0;

  constructor({ base = 'main', files = { 'README.md': 'seed' } } = {}) {
    this.#refs.set(base, this.#commit(null, files, 'seed'));
  }
  #commit(parent, files, message) {
    const sha = `c${String(++this.#n).padStart(6, '0')}`;
    this.#commits.set(sha, { parent, files: clone(files), message });
    return sha;
  }
  async getRef(name) {
    const sha = this.#refs.get(name);
    if (!sha) throw new ProviderError('not-found', `ref ${name}`);
    return sha;
  }
  async createBranch(name, from) {
    if (this.#refs.has(name)) throw new ProviderError('conflict', `branch ${name} exists`);
    this.#refs.set(name, await this.getRef(from));
  }
  async commitFiles(branch, files, message) {
    const head = this.#commits.get(await this.getRef(branch));
    const sha = this.#commit(await this.getRef(branch), { ...head.files, ...files }, message);
    this.#refs.set(branch, sha);
    return sha;
  }
  async diff(base, head) {
    const a = this.#commits.get(await this.getRef(base)).files;
    const b = this.#commits.get(await this.getRef(head)).files;
    const out = [];
    for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) {
      if (!(k in a)) out.push(`A ${k}`); else if (!(k in b)) out.push(`D ${k}`); else if (a[k] !== b[k]) out.push(`M ${k}`);
    }
    return out.sort().join('\n');
  }
  // Used by MemoryChangeReview to fast-forward the base on merge.
  async _setRef(name, sha) { this.#refs.set(name, sha); }
}

export class MemoryChangeReview {
  #changes = new Map();
  #seq = 0;
  #sc;
  constructor(sourceControl) { this.#sc = sourceControl; }

  async #view(c) {
    const headSha = await this.#sc.getRef(c.head);
    return clone({ ...c, headSha, currentReviews: c.reviews.filter((r) => r.sha === headSha) });
  }
  async openChange({ head, base, title, body = '', draft = false }) {
    await this.#sc.getRef(head); await this.#sc.getRef(base);
    const id = String(++this.#seq);
    this.#changes.set(id, { id, head, base, title, body, draft, state: 'open', labels: [], reviews: [] });
    return this.#view(this.#changes.get(id));
  }
  async getChange(id) {
    const c = this.#changes.get(String(id));
    if (!c) throw new ProviderError('not-found', `change ${id}`);
    return this.#view(c);
  }
  // A review is bound to a commit. If the head moved, the review is rejected as stale.
  async submitReview(id, { sha, verdict, body = '', reviewer }) {
    const c = this.#changes.get(String(id));
    if (!c) throw new ProviderError('not-found', `change ${id}`);
    if (!['approve', 'request-changes', 'comment'].includes(verdict)) throw new ProviderError('fatal', `bad verdict ${verdict}`);
    if (sha !== (await this.#sc.getRef(c.head))) throw new ProviderError('stale', 'head moved since review started');
    c.reviews.push({ sha, verdict, body, reviewer });
  }
  async setLabels(id, labels) {
    const c = this.#changes.get(String(id));
    if (!c) throw new ProviderError('not-found', `change ${id}`);
    c.labels = [...labels];
  }
  // capability: merge. Refuses when the head is not the commit the caller looked at.
  async merge(id, { sha }) {
    const c = this.#changes.get(String(id));
    if (!c) throw new ProviderError('not-found', `change ${id}`);
    if (c.state !== 'open') throw new ProviderError('conflict', `change is ${c.state}`);
    if (c.draft) throw new ProviderError('conflict', 'draft cannot merge');
    const head = await this.#sc.getRef(c.head);
    if (sha !== head) throw new ProviderError('stale', 'head moved');
    await this.#sc._setRef(c.base, head);
    c.state = 'merged';
  }
}

export class MemoryNotifier {
  sent = [];
  async notify({ channel, text, threadId }) {
    if (!channel || !text) throw new ProviderError('fatal', 'channel and text required');
    const id = `m${this.sent.length + 1}`;
    this.sent.push({ id, channel, text, threadId: threadId ?? null });
    return { id };
  }
}

/**
 * Scripted model. `respond(request)` returns the raw output (any JSON value).
 * The caller's validate() decides whether the output counts; invalid output is an error, never a vote.
 */
export class MemoryLlm {
  calls = [];
  #respond;
  constructor(respond = () => ({ ok: true })) { this.#respond = respond; }
  async complete({ system = '', messages = [], validate, signal } = {}) {
    if (signal?.aborted) throw new ProviderError('cancelled', 'aborted');
    this.calls.push({ system, messages });
    const output = await this.#respond({ system, messages });
    if (validate) {
      const r = validate(output);
      if (!r || r.ok !== true) throw new ProviderError('invalid-output', (r?.errors ?? ['failed validation']).join('; '));
    }
    return { output, usage: { inputTokens: system.length + messages.length, outputTokens: JSON.stringify(output).length } };
  }
}

export class MemoryStatusStore {
  #m = new Map();
  async get(key) { const e = this.#m.get(key); return e ? clone(e) : null; }
  async put(key, value, { expectedVersion } = {}) {
    const cur = this.#m.get(key)?.version ?? 0;
    if (expectedVersion !== undefined && expectedVersion !== cur) throw new ProviderError('conflict', `version ${cur}, expected ${expectedVersion}`);
    this.#m.set(key, { value: clone(value), version: cur + 1 });
    return { version: cur + 1 };
  }
  async list(prefix = '') { return [...this.#m.keys()].filter((k) => k.startsWith(prefix)).sort(); }
}

export class MemoryCompute {
  #nodes = new Map();
  async provision({ name, size = 1 }) { this.#nodes.set(name, { name, size, healthy: true }); return { name }; }
  async resize(name, size) { this.#nodes.get(name).size = size; }
  async health(name) { const n = this.#nodes.get(name); if (!n) throw new ProviderError('not-found', name); return { healthy: n.healthy }; }
  async destroy(name) { this.#nodes.delete(name); }
}
