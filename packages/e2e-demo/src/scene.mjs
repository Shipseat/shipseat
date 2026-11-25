// Scene files: schema validation (unknown fields rejected), loading, cross-scene checks.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { OP_NAMES } from './assert.mjs';

export const SCENE_SUFFIX = '.scene.json';
const ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const VAR = /^[A-Za-z_][A-Za-z0-9_]*$/;
const MODULE = /^[A-Za-z0-9._-]+(\/[A-Za-z0-9._-]+)*\.mjs$/;
const SCENE_KEYS = ['id', 'title', 'covers', 'tags', 'timeoutMs', 'retries', 'module', 'steps', 'cleanup'];
const STEP_KEYS = ['id', 'action', 'expect', 'save', 'timeoutMs'];
const ACTION_KEYS = ['name', 'args'];
const EXPECT_KEYS = ['path', 'op', 'value'];

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const unknown = (o, allowed, w) => Object.keys(o).filter((k) => !allowed.includes(k)).map((k) => `${w}: unknown field ${k}`);
const hasRef = (v) => typeof v === 'string' && v.includes('{{');

function validateExpect(x, w, e) {
  if (!isObj(x)) { e.push(`${w}: expect entries must be objects`); return; }
  e.push(...unknown(x, EXPECT_KEYS, w));
  if (typeof x.path !== 'string' || !x.path) e.push(`${w}: expect needs a path`);
  if (!OP_NAMES.includes(x.op)) { e.push(`${w}: unknown op ${JSON.stringify(x.op)}; use one of ${OP_NAMES.join(', ')}`); return; }
  const has = 'value' in x;
  if (x.op === 'exists') {
    if (has && typeof x.value !== 'boolean') e.push(`${w}: exists takes a boolean value`);
  } else if (!has) e.push(`${w}: op ${x.op} needs a value`);
  else if (['lt', 'gt'].includes(x.op) && typeof x.value !== 'number' && !hasRef(x.value)) e.push(`${w}: op ${x.op} needs a number`);
  else if (x.op === 'oneOf' && !(Array.isArray(x.value) && x.value.length) && !hasRef(x.value)) e.push(`${w}: oneOf needs a non-empty list`);
  else if (x.op === 'matches' && typeof x.value !== 'string') e.push(`${w}: matches needs a pattern string`);
  else if (x.op === 'matches' && !hasRef(x.value)) {
    try { new RegExp(x.value); } catch { e.push(`${w}: invalid pattern ${JSON.stringify(x.value)}`); }
  }
}

/** Validate one step; returns how many expectations it declares. */
function validateStep(st, i, scene, seen, e) {
  const w = `scene ${scene}: step ${isObj(st) && typeof st.id === 'string' ? st.id : `#${i + 1}`}`;
  if (!isObj(st)) { e.push(`${w}: must be an object`); return 0; }
  e.push(...unknown(st, STEP_KEYS, w));
  if (!ID.test(st.id ?? '')) e.push(`${w}: id must match ${ID}`);
  else if (seen.has(st.id)) e.push(`${w}: duplicate step id ${st.id}`);
  else seen.add(st.id);
  if (!isObj(st.action) || typeof st.action.name !== 'string' || !st.action.name) e.push(`${w}: action needs a name`);
  else {
    e.push(...unknown(st.action, ACTION_KEYS, `${w} action`));
    if (st.action.args !== undefined && !isObj(st.action.args)) e.push(`${w}: action.args must be an object`);
  }
  if (st.expect !== undefined && !Array.isArray(st.expect)) e.push(`${w}: expect must be a list`);
  else (st.expect ?? []).forEach((x) => validateExpect(x, w, e));
  if (st.save !== undefined && !(isObj(st.save) && Object.entries(st.save).every(([k, p]) => VAR.test(k) && typeof p === 'string' && p))) {
    e.push(`${w}: save must map names (letters, digits, _) to result paths`);
  }
  if (st.timeoutMs !== undefined && !(Number.isInteger(st.timeoutMs) && st.timeoutMs > 0)) e.push(`${w}: timeoutMs must be a positive integer`);
  return Array.isArray(st.expect) ? st.expect.length : 0;
}

/** Returns error strings for one scene object; empty means valid. */
export function validateScene(s, where = 'scene') {
  if (!isObj(s)) return [`${where}: must be an object`];
  const e = [];
  const w = typeof s.id === 'string' && s.id ? `scene ${s.id}` : where;
  e.push(...unknown(s, SCENE_KEYS, w));
  if (!ID.test(s.id ?? '')) e.push(`${w}: id must match ${ID}`);
  if (typeof s.title !== 'string' || !s.title) e.push(`${w}: title required`);
  for (const k of ['covers', 'tags']) {
    if (s[k] !== undefined && !(Array.isArray(s[k]) && s[k].every((v) => typeof v === 'string' && v))) e.push(`${w}: ${k} must be a list of strings`);
  }
  if (s.timeoutMs !== undefined && !(Number.isInteger(s.timeoutMs) && s.timeoutMs >= 1)) e.push(`${w}: timeoutMs must be an integer of 1 or more`);
  if (s.retries !== undefined && !(Number.isInteger(s.retries) && s.retries >= 0)) e.push(`${w}: retries must be an integer of 0 or more`);
  if (s.module !== undefined && !(typeof s.module === 'string' && MODULE.test(s.module) && !s.module.split('/').includes('..'))) {
    e.push(`${w}: module must be a relative .mjs path inside the scenes directory`);
  }
  const seen = new Set();
  let assertions = 0;
  if (!Array.isArray(s.steps) || !s.steps.length) e.push(`${w}: steps must be a non-empty list`);
  else s.steps.forEach((st, i) => { assertions += validateStep(st, i, s.id, seen, e); });
  if (s.cleanup !== undefined) {
    if (!Array.isArray(s.cleanup)) e.push(`${w}: cleanup must be a list`);
    else s.cleanup.forEach((st, i) => validateStep(st, i, s.id, seen, e));
  }
  if (Array.isArray(s.steps) && s.steps.length && assertions === 0) e.push(`${w}: has no assertion (add an expect to at least one step)`);
  return e;
}

/** Read every *.scene.json in dir, sorted by file name. Throws naming the file on unreadable JSON. */
export function loadSceneFiles(dir) {
  let names;
  try { names = readdirSync(dir).filter((n) => n.endsWith(SCENE_SUFFIX)).sort(); } catch (err) { throw new Error(`cannot read scenes directory ${dir}: ${err.message}`); }
  return names.map((name) => {
    const file = join(dir, name);
    try { return { file, scene: JSON.parse(readFileSync(file, 'utf8')) }; } catch (err) { throw new Error(`cannot read scene file ${file}: ${err.message}`); }
  });
}

/** Validate loaded scenes together: each scene, duplicate ids, and (when given) unknown feature ids. */
export function validateScenes(entries, coverage) {
  const e = [];
  const ids = new Map();
  for (const { file, scene } of entries) {
    e.push(...validateScene(scene, file).map((m) => `${m} (${file})`));
    if (isObj(scene) && typeof scene.id === 'string') {
      if (ids.has(scene.id)) e.push(`scene ${scene.id}: duplicate id in ${file} and ${ids.get(scene.id)}`);
      else ids.set(scene.id, file);
    }
  }
  if (coverage) {
    const known = new Set(coverage.features.map((f) => f.id));
    for (const { file, scene } of entries) {
      for (const f of isObj(scene) && Array.isArray(scene.covers) ? scene.covers : []) {
        if (!known.has(f)) e.push(`scene ${scene.id}: covers unknown feature ${f} (${file})`);
      }
    }
  }
  return e;
}
