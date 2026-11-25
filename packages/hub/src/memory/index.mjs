// In-memory reference implementations of every port. Used for tests, demos and as the
// executable definition of each port's behaviour.
import { ProviderError, WORK_STATES } from '../ports.mjs';

const clone = (v) => structuredClone(v);
const bad = (m) => new ProviderError('invalid-argument', m);
const page = (all, { limit = 100, cursor } = {}) => {
  const start = cursor ? Number(cursor) : 0;
  if (!Number.isInteger(start) || start < 0 || !Number.isInteger(limit) || limit < 1) throw bad('bad limit or cursor');
  const items = all.slice(start, start + limit);
  return { items, nextCursor: start + limit < all.length ? String(start + limit) : null };
};

export class MemoryWorkTracker {
  #items = new Map();
  #seq = 0;

  #get(id) {
    const i = this.#items.get(String(id));
    if (!i) throw new ProviderError('not-found', `item ${id}`);
    return i;
  }
  #touch(i) { i.revision += 1; return clone(i); }

  /** listItems({labels, state, limit, cursor}) -> {items, nextCursor}; ordered by creation. */
  async listItems({ labels = [], state, limit, cursor } = {}) {
    const all = [...this.#items.values()]
      .filter((i) => labels.every((l) => i.labels.includes(l)) && (!state || i.state === state)).map(clone);
    return page(all, { limit, cursor });
  }
  async getItem(id) { return clone(this.#get(id)); }
  async createItem({ title, body = '', labels = [] }) {
    if (!title) throw bad('title required');
    const id = String(++this.#seq);
    this.#items.set(id, { id, title, body, labels: [...labels], state: 'open', owner: null, comments: [], revision: 1 });
    return clone(this.#items.get(id));
  }
  /** updateItem(id, patch, {expectedRevision}) - throws `stale` if the item changed since you read it. */
  async updateItem(id, patch, { expectedRevision } = {}) {
    const i = this.#get(id);
    if (expectedRevision !== undefined && expectedRevision !== i.revision) throw new ProviderError('stale', `revision ${i.revision}, expected ${expectedRevision}`);
    if (patch.state && !WORK_STATES.includes(patch.state)) throw bad(`bad state ${patch.state}`);
    for (const k of ['title', 'body', 'labels', 'state']) if (patch[k] !== undefined) i[k] = clone(patch[k]);
    if (patch.state === 'open') i.owner = null;
    return this.#touch(i);
  }
  async addComment(id, body) {
    if (!body) throw bad('comment body required');
    const i = this.#get(id);
    const c = { id: `${id}-c${i.comments.length + 1}`, body };
    i.comments.push(c);
    this.#touch(i);
    return clone(c);
  }
  // capability: labels. Atomic add/remove, so concurrent actors cannot erase each other's labels.
  async addLabels(id, labels) { const i = this.#get(id); i.labels = [...new Set([...i.labels, ...labels])]; return this.#touch(i); }
  async removeLabels(id, labels) { const i = this.#get(id); i.labels = i.labels.filter((l) => !labels.includes(l)); return this.#touch(i); }
  // capability: atomic-claim. Single-threaded JS makes this check-and-set atomic here;
  // a real provider must get the same guarantee from its backend.
  async claim(id, owner) {
    if (!owner) throw bad('owner required');
    const i = this.#get(id);
    if (i.state !== 'open') return { ok: false, owner: i.owner };
    i.state = 'claimed';
    i.owner = owner;
    this.#touch(i);
    return { ok: true, owner };
  }
  async release(id, owner) {
    const i = this.#get(id);
    if (i.owner !== owner) throw new ProviderError('conflict', 'not the owner');
    i.state = 'open';
    i.owner = null;
    this.#touch(i);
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
  /** Accepts a ref name or a commit sha; returns the commit sha. */
  async getRef(nameOrSha) {
    const sha = this.#refs.get(nameOrSha) ?? (this.#commits.has(nameOrSha) ? nameOrSha : undefined);
    if (!sha) throw new ProviderError('not-found', `ref ${nameOrSha}`);
    return sha;
  }
  async createBranch(name, from) {
    if (!name) throw bad('branch name required');
    if (this.#refs.has(name)) throw new ProviderError('conflict', `branch ${name} exists`);
    this.#refs.set(name, await this.getRef(from));
  }
  /**
   * commitFiles(branch, changes, message, {expectedHead}). changes: [{op:'upsert',path,content}|{op:'delete',path}].
   * Paths are repo-relative, '/'-separated, no '..' or leading '/'. Throws `stale` when expectedHead is not the branch head.
   */
  async commitFiles(branch, changes, message, { expectedHead } = {}) {
    if (!Array.isArray(changes) || !changes.length) throw bad('changes must be a non-empty list');
    const parent = this.#refs.get(branch);
    if (!parent) throw new ProviderError('not-found', `branch ${branch}`);
    if (expectedHead !== undefined && expectedHead !== parent) throw new ProviderError('stale', `head is ${parent}, expected ${expectedHead}`);
    const files = clone(this.#commits.get(parent).files);
    for (const c of changes) {
      if (typeof c?.path !== 'string' || !c.path || c.path.startsWith('/') || c.path.includes('\\') || c.path.split('/').some((s) => s === '..' || s === '')) throw bad(`bad path ${c?.path}`);
      if (c.op === 'upsert') files[c.path] = String(c.content ?? '');
      else if (c.op === 'delete') { if (!(c.path in files)) throw new ProviderError('not-found', `no file ${c.path}`); delete files[c.path]; }
      else throw bad(`bad op ${c.op}`);
    }
    const sha = this.#commit(parent, files, message);
    this.#refs.set(branch, sha);
    return sha;
  }
  /** Conditional ref update (the primitive a merge needs). `stale` when expectedHead does not match. */
  async updateRef(name, sha, { expectedHead } = {}) {
    const cur = this.#refs.get(name);
    if (!cur) throw new ProviderError('not-found', `ref ${name}`);
    if (!this.#commits.has(sha)) throw new ProviderError('not-found', `commit ${sha}`);
    if (expectedHead !== undefined && expectedHead !== cur) throw new ProviderError('stale', `head is ${cur}, expected ${expectedHead}`);
    this.#refs.set(name, sha);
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
}

export class MemoryChangeReview {
  #changes = new Map();
  #seq = 0;
  #sc;
  constructor(sourceControl) { this.#sc = sourceControl; }

  #get(id) {
    const c = this.#changes.get(String(id));
    if (!c) throw new ProviderError('not-found', `change ${id}`);
    return c;
  }
  async #view(c) {
    const headSha = await this.#sc.getRef(c.head);
    return clone({ ...c, headSha, currentReviews: c.reviews.filter((r) => r.sha === headSha) });
  }
  async openChange({ head, base, title, body = '', draft = false }) {
    if (!title) throw bad('title required');
    await this.#sc.getRef(head); await this.#sc.getRef(base);
    const id = String(++this.#seq);
    this.#changes.set(id, { id, head, base, title, body, draft, state: 'open', labels: [], reviews: [] });
    return this.#view(this.#changes.get(id));
  }
  async getChange(id) { return this.#view(this.#get(id)); }
  // A review is bound to a commit. If the head moved, the review is rejected as stale.
  async submitReview(id, { sha, verdict, body = '', reviewer }) {
    const c = this.#get(id);
    if (!['approve', 'request-changes', 'comment'].includes(verdict)) throw bad(`bad verdict ${verdict}`);
    if (!reviewer) throw bad('reviewer required');
    if (c.state !== 'open') throw new ProviderError('conflict', `change is ${c.state}`);
    if (sha !== (await this.#sc.getRef(c.head))) throw new ProviderError('stale', 'head moved since review started');
    const r = { id: `${id}-r${c.reviews.length + 1}`, sha, verdict, body, reviewer };
    c.reviews.push(r);
    return clone(r);
  }
  async setLabels(id, labels) { this.#get(id).labels = [...labels]; }
  // capability: merge. Owned by this provider; moves the base through the public conditional ref update.
  async merge(id, { sha }) {
    const c = this.#get(id);
    if (c.state !== 'open') throw new ProviderError('conflict', `change is ${c.state}`);
    if (c.draft) throw new ProviderError('conflict', 'draft cannot merge');
    if (sha !== (await this.#sc.getRef(c.head))) throw new ProviderError('stale', 'head moved');
    await this.#sc.updateRef(c.base, sha, { expectedHead: await this.#sc.getRef(c.base) });
    c.state = 'merged';
    return { mergedSha: sha };
  }
}

export class MemoryNotifier {
  sent = [];
  async notify({ channel, text, threadId }) {
    if (!channel || !text) throw bad('channel and text required');
    const id = `m${this.sent.length + 1}`;
    this.sent.push({ id, channel, text, threadId: threadId ?? null });
    return { id };
  }
}

/**
 * Scripted model. `respond(request)` returns the raw output (any JSON value).
 * The caller's validate() decides whether the output counts; invalid output is an error, never a vote.
 * Token usage is null here because nothing was measured; real providers report what the API returned.
 */
export class MemoryLlm {
  calls = [];
  #respond;
  constructor(respond = () => ({ ok: true })) { this.#respond = respond; }
  async complete({ system = '', messages = [], validate, signal } = {}) {
    if (signal?.aborted) throw new ProviderError('cancelled', 'aborted');
    this.calls.push({ system, messages });
    const output = await Promise.race([
      this.#respond({ system, messages }),
      new Promise((_, reject) => signal?.addEventListener('abort', () => reject(new ProviderError('cancelled', 'aborted')), { once: true })),
    ]);
    if (validate) {
      const r = validate(output);
      if (!r || r.ok !== true) throw new ProviderError('invalid-output', (r?.errors ?? ['failed validation']).join('; '));
    }
    return { output, usage: { inputTokens: null, outputTokens: null } };
  }
}

export class MemoryStatusStore {
  #m = new Map();
  async get(key) { const e = this.#m.get(key); return e ? clone(e) : null; }
  async put(key, value, { expectedVersion } = {}) {
    if (!key) throw bad('key required');
    const cur = this.#m.get(key)?.version ?? 0;
    if (expectedVersion !== undefined && expectedVersion !== cur) throw new ProviderError('conflict', `version ${cur}, expected ${expectedVersion}`);
    this.#m.set(key, { value: clone(value), version: cur + 1 });
    return { version: cur + 1 };
  }
  /** list(prefix, {limit, cursor}) -> {items: keys, nextCursor}; sorted. */
  async list(prefix = '', opts) { return page([...this.#m.keys()].filter((k) => k.startsWith(prefix)).sort(), opts); }
}

export class MemoryCompute {
  #nodes = new Map();
  async provision({ name, size = 1 }) {
    if (!name) throw bad('name required');
    if (this.#nodes.has(name)) throw new ProviderError('conflict', `node ${name} exists`);
    this.#nodes.set(name, { name, size, healthy: true });
    return { name };
  }
  async resize(name, size) { const n = this.#nodes.get(name); if (!n) throw new ProviderError('not-found', name); n.size = size; }
  async health(name) { const n = this.#nodes.get(name); if (!n) throw new ProviderError('not-found', name); return { healthy: n.healthy }; }
  /** Idempotent: destroying a missing node succeeds. */
  async destroy(name) { this.#nodes.delete(name); }
}
