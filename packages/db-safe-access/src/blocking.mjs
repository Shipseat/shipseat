// Turn blocking edges ({ blockerId, blockedId, waitMs, resource }) into chains.

/**
 * buildChains(edges) -> [{ path: [id, ...], waitMs, resource, cycle }].
 * One chain per root blocker and per leaf; a chain's waitMs is the longest wait on it.
 * Sessions that only block each other (a deadlock-like cycle) have no root and are reported with cycle: true.
 * @param {{blockerId: string|number, blockedId: string|number, waitMs: number, resource?: string}[]} edges
 */
export function buildChains(edges) {
  const next = new Map();
  const blocked = new Set();
  for (const e of edges) {
    const from = String(e.blockerId);
    next.set(from, [...(next.get(from) ?? []), e]);
    blocked.add(String(e.blockedId));
  }
  const chains = [];
  const walk = (path, wait, resource, cycle) => {
    const here = path[path.length - 1];
    const out = next.get(here) ?? [];
    if (!out.length) { chains.push({ path, waitMs: wait, resource, cycle }); return; }
    for (const e of out) {
      const to = String(e.blockedId);
      const step = [wait > e.waitMs ? wait : e.waitMs, e.resource ?? resource];
      if (path.includes(to)) chains.push({ path: [...path, to], waitMs: step[0], resource: step[1], cycle: true });
      else walk([...path, to], step[0], step[1], cycle);
    }
  };
  const roots = [...next.keys()].filter((id) => !blocked.has(id)).sort();
  for (const r of roots) walk([r], 0, undefined, false);
  for (const id of [...next.keys()].sort()) if (!chains.some((c) => c.path.includes(id))) walk([id], 0, undefined, true);
  return chains;
}
