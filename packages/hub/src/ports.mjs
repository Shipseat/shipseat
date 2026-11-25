// Provider ports. A port is a name, a method list, and a set of capability names.
// A provider declares which capabilities it implements; it must not fake the rest.

export const WORK_STATES = ['open', 'claimed', 'blocked', 'needs-human', 'delivered'];

export const PORT_SPECS = {
  // Track work items. Knows nothing about code.
  workTracker: {
    stability: 'stable',
    methods: ['listItems', 'getItem', 'createItem', 'updateItem', 'addComment'],
    capabilities: { 'atomic-claim': ['claim', 'release'], labels: ['addLabels', 'removeLabels'], comments: [] },
  },
  // Branches, commits, diffs. Knows nothing about reviews.
  sourceControl: {
    stability: 'stable',
    methods: ['getRef', 'createBranch', 'commitFiles', 'updateRef', 'diff'],
    capabilities: {},
  },
  // Change requests: open, review (bound to a commit), merge.
  changeReview: {
    stability: 'stable',
    methods: ['openChange', 'getChange', 'submitReview', 'setLabels'],
    capabilities: { merge: ['merge'], draft: [] },
  },
  // One-way messages. Interactive chat is provider-specific on purpose.
  notifier: { stability: 'stable', methods: ['notify'], capabilities: { threads: [] } },
  // Language model. Output is untrusted until it passes the caller's validate().
  llm: { stability: 'stable', methods: ['complete'], capabilities: { 'structured-output': [], streaming: [] } },
  // Small versioned key/value store for status documents.
  statusStore: { stability: 'stable', methods: ['get', 'put', 'list'], capabilities: {} },
  // Experimental: one real implementation planned; do not build third-party providers yet.
  compute: { stability: 'experimental', methods: ['provision', 'resize', 'health', 'destroy'], capabilities: {} },
};

/**
 * Normative error kinds. Callers must treat an unknown kind as 'fatal'.
 *   not-found, conflict (already exists / wrong state), stale (expected head or revision moved),
 *   unsupported (capability not claimed), invalid-argument (caller bug), retryable (try again, see retryAfterMs),
 *   invalid-output (model output failed validation), refused (policy or safety), cancelled (aborted by caller),
 *   fatal (provider failure, not retryable).
 * outcome says whether the operation took effect: 'not-applied' | 'applied' | 'unknown'.
 * Wire form: { name, kind, message, retryAfterMs?, providerCode?, outcome? } (see toJSON).
 */
export const ERROR_KINDS = ['not-found', 'conflict', 'stale', 'unsupported', 'invalid-argument', 'retryable', 'invalid-output', 'refused', 'cancelled', 'fatal'];

export class ProviderError extends Error {
  constructor(kind, message, { retryAfterMs, providerCode, outcome = 'not-applied', cause } = {}) {
    super(message, { cause });
    this.name = 'ProviderError';
    this.kind = ERROR_KINDS.includes(kind) ? kind : 'fatal';
    this.retryAfterMs = retryAfterMs;
    this.providerCode = providerCode;
    this.outcome = outcome;
  }
  toJSON() { return { name: this.name, kind: this.kind, message: this.message, retryAfterMs: this.retryAfterMs, providerCode: this.providerCode, outcome: this.outcome }; }
}

/** Duck-typed so errors that crossed a process or package boundary still count. */
export const isProviderError = (e, kind) => e?.name === 'ProviderError' && ERROR_KINDS.includes(e.kind) && (!kind || e.kind === kind);

/** Throws if impl lacks a port method, or claims a capability without its methods. */
export function assertShape(port, impl, capabilities = []) {
  const spec = PORT_SPECS[port];
  if (!spec) throw new Error(`unknown port ${port}`);
  for (const m of spec.methods) if (typeof impl?.[m] !== 'function') throw new Error(`${port}: missing method ${m}`);
  for (const cap of capabilities) {
    if (!(cap in spec.capabilities)) throw new Error(`${port}: unknown capability ${cap}`);
    for (const m of spec.capabilities[cap]) if (typeof impl?.[m] !== 'function') throw new Error(`${port}: capability ${cap} needs method ${m}`);
  }
}
