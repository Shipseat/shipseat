// Superseded-run selection. Pure; executing the cancels is the caller's injected function.
const ACTIVE = ['in_progress', 'queued'];

function neverCancelled(run, list) {
  return list.some((e) => (typeof e === 'string' ? e === run.workflow : e.workflow === run.workflow && (e.branch === undefined || e.branch === run.branch)));
}

const compareIds = (a, b) => {
  const na = Number(a);
  const nb = Number(b);
  return Number.isFinite(na) && Number.isFinite(nb) ? na - nb : String(a).localeCompare(String(b));
};

/**
 * In each workflow+branch group, every in-progress or queued run except the newest is superseded.
 * The default branch and protectedBranches are never touched, nor groups matched by neverCancel.
 * @param {{id:string|number, workflow:string, branch:string, sha:string, startedAt:string, status:string}[]} runs
 * @param {{defaultBranch:string, protectedBranches:string[], neverCancel:(string|{workflow:string,branch?:string})[]}} config
 * @returns {(string|number)[]} run ids to cancel
 */
export function supersededRuns(runs, config) {
  const protectedSet = new Set([config.defaultBranch, ...config.protectedBranches]);
  const groups = new Map();
  for (const run of runs) {
    if (!ACTIVE.includes(run.status) || protectedSet.has(run.branch) || neverCancelled(run, config.neverCancel)) continue;
    const t = Date.parse(run.startedAt);
    if (Number.isNaN(t)) throw new Error(`run ${run.id}: startedAt is not a valid timestamp (${run.startedAt})`);
    const key = JSON.stringify([run.workflow, run.branch]);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push({ id: run.id, t });
  }
  const out = [];
  for (const group of groups.values()) {
    group.sort((a, b) => b.t - a.t || compareIds(b.id, a.id));
    out.push(...group.slice(1).reverse().map((r) => r.id));
  }
  return out;
}

/**
 * Cancel each run through `cancelRun`. A failure on one run is logged and the rest still run.
 * @returns {Promise<{cancelled:(string|number)[], failed:(string|number)[]}>}
 */
export async function executeCancels(ids, cancelRun, log) {
  const cancelled = [];
  const failed = [];
  for (const id of ids) {
    try {
      await cancelRun(id);
      cancelled.push(id);
      log.info('plan-cancel.cancelled', `cancelled run ${id}`, { ciRunId: id });
    } catch (err) {
      failed.push(id);
      log.error('plan-cancel.cancel.fail', `run ${id}: ${err.message}`, { ciRunId: id });
    }
  }
  return { cancelled, failed };
}
