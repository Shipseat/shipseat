// Provider ports. A port is a name, a method list, and a set of capability names.
// A provider declares which capabilities it implements; it must not fake the rest.

export const WORK_STATES = ['open', 'claimed', 'blocked', 'needs-human', 'delivered'];

export const PORT_SPECS = {
  // Track work items. Knows nothing about code.
  workTracker: {
    stability: 'stable',
    methods: ['listItems', 'getItem', 'createItem', 'updateItem', 'addComment'],
    capabilities: { 'atomic-claim': ['claim', 'release'], labels: [], comments: [] },
  },
  // Branches, commits, diffs. Knows nothing about reviews.
  sourceControl: {
    stability: 'stable',
    methods: ['getRef', 'createBranch', 'commitFiles', 'diff'],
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

export class ProviderError extends Error {
  /** kind: not-found | conflict | stale | unsupported | retryable | invalid-output | refused | fatal */
  constructor(kind, message) { super(message); this.name = 'ProviderError'; this.kind = kind; }
}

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
