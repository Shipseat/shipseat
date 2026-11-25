// In-memory DbEngine: a fake for tests and the demo. Records statements, can be told to fail one,
// and applies a file plus its ledger row atomically (all or nothing).
// Options: failToken (a statement containing it fails, default "__fail__"),
// stateFile (JSON file that keeps the state between processes, for demos).
import { existsSync, readFileSync, writeFileSync } from 'node:fs';

const DEFAULT_FAIL_TOKEN = '__fail__';

/** Split SQL into statements on `;` at the end of a line or of the text. */
export function splitStatements(sql) {
  return sql.split(/;[ \t]*(?:\r\n|\r|\n|$)/).map((s) => s.trim()).filter(Boolean);
}

/** @returns {import('../engine-conformance.mjs').DbEngine} */
export function createEngine(config = {}) {
  const opts = config.engineOptions ?? {};
  const failToken = opts.failToken ?? DEFAULT_FAIL_TOKEN;
  const stateFile = opts.stateFile;
  let state = { catalogs: {} };
  if (stateFile && existsSync(stateFile)) state = JSON.parse(readFileSync(stateFile, 'utf8'));
  const save = () => { if (stateFile) writeFileSync(stateFile, JSON.stringify(state, null, 2) + '\n'); };
  const need = (catalog) => {
    if (!state.catalogs[catalog]) throw new Error(`memory engine: ledger for catalog ${catalog} not created; call ensureLedger first`);
    return state.catalogs[catalog];
  };

  return {
    async ensureLedger(catalog) {
      state.catalogs[catalog] ??= { ledger: [], statements: [] };
      save();
    },
    async listApplied(catalog) {
      return (state.catalogs[catalog]?.ledger ?? []).map(({ key, fingerprint, appliedAt }) => ({ key, fingerprint, appliedAt }));
    },
    async applyFile(catalog, { key, sql, fingerprint, durationMs, toolVersion }) {
      const cat = need(catalog);
      const t0 = Date.now();
      if (cat.ledger.some((r) => r.key === key)) throw new Error(`memory engine: ${key} is already in the ledger of ${catalog}`);
      const ran = [];
      for (const statement of splitStatements(sql)) {
        if (statement.includes(failToken)) throw new Error(`memory engine: statement failed in ${key}: ${statement}`);
        ran.push(statement);
      }
      cat.statements.push(...ran);
      cat.ledger.push({ key, fingerprint, appliedAt: new Date().toISOString(), durationMs: durationMs ?? Date.now() - t0, toolVersion: toolVersion ?? null });
      save();
    },
    async close() {},
    /** Test helper: statements run so far in a catalog, in order. */
    statements: (catalog) => [...need(catalog).statements],
    /** Test helper: full ledger rows, including duration and tool version. */
    ledgerRows: (catalog) => structuredClone(need(catalog).ledger),
  };
}
