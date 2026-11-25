// Declared coverage map: features in coverage.json, scenes name the ones they cover.
import { readFileSync } from 'node:fs';

const FEATURE_KEYS = ['id', 'title', 'area'];

/** Read and validate a coverage file. Throws one error naming the file and every problem. */
export function loadCoverage(file) {
  let data;
  try { data = JSON.parse(readFileSync(file, 'utf8')); } catch (err) { throw new Error(`cannot read coverage file ${file}: ${err.message}`); }
  const e = [];
  if (!data || typeof data !== 'object' || Array.isArray(data)) e.push('must be an object with a features list');
  else {
    for (const k of Object.keys(data)) if (k !== 'features') e.push(`unknown field ${k}`);
    if (!Array.isArray(data.features)) e.push('features must be a list');
    else {
      const seen = new Set();
      data.features.forEach((f, i) => {
        const w = `feature ${f?.id ?? `#${i + 1}`}`;
        if (!f || typeof f !== 'object') { e.push(`${w}: must be an object`); return; }
        for (const k of Object.keys(f)) if (!FEATURE_KEYS.includes(k)) e.push(`${w}: unknown field ${k}`);
        for (const k of FEATURE_KEYS) if (typeof f[k] !== 'string' || !f[k]) e.push(`${w}: ${k} required`);
        if (seen.has(f.id)) e.push(`${w}: duplicate id`);
        seen.add(f.id);
      });
    }
  }
  if (e.length) throw new Error(`coverage file ${file}: ${e.join('; ')}`);
  return data;
}

/**
 * Which features have a scene. percent is exact (100 when there are no features).
 * unknown lists scene and feature pairs where a scene names a feature that is not declared.
 */
export function computeCoverage(coverage, scenes) {
  const used = new Set(scenes.flatMap((s) => s.covers ?? []));
  const known = new Set(coverage.features.map((f) => f.id));
  const areas = new Map();
  for (const f of coverage.features) {
    if (!areas.has(f.area)) areas.set(f.area, { area: f.area, covered: [], uncovered: [] });
    areas.get(f.area)[used.has(f.id) ? 'covered' : 'uncovered'].push(f);
  }
  const covered = coverage.features.filter((f) => used.has(f.id)).length;
  const total = coverage.features.length;
  const unknown = scenes.flatMap((s) => (s.covers ?? []).filter((f) => !known.has(f)).map((feature) => ({ scene: s.id, feature })));
  return { total, covered, percent: total ? (covered / total) * 100 : 100, areas: [...areas.values()], unknown };
}
