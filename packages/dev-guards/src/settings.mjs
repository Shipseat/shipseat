// Pure edits of .claude/settings.json hook entries. Entries added here carry a marker field,
// so uninstall can remove exactly those and nothing else.

export const MARK = 'dev-guards';
export const HOOKS = {
  'guard-git': { event: 'PreToolUse', matcher: 'Bash' },
  'guard-push': { event: 'PreToolUse', matcher: 'Bash' },
  'record-result': { event: 'PostToolUse', matcher: 'Bash' },
};

const isOurs = (h) => h && h._managedBy === MARK;

function eventGroups(settings, event) {
  const { hooks } = settings;
  if (hooks !== undefined && (typeof hooks !== 'object' || hooks === null || Array.isArray(hooks))) throw new Error('settings.json: "hooks" must be an object');
  if (hooks?.[event] !== undefined && !Array.isArray(hooks[event])) throw new Error(`settings.json: hooks.${event} must be a list`);
  return hooks?.[event] ?? [];
}

/**
 * Add or update the wanted hook entries.
 * @param {object} settings parsed settings.json
 * @param {{name: string, command: string}[]} wanted
 * @returns {{next: object, changes: {action: 'add'|'update'|'unchanged', hook: string, trigger: string, command: string}[]}}
 */
export function planInstall(settings, wanted) {
  const next = structuredClone(settings);
  const changes = [];
  for (const { name, command } of wanted) {
    const { event, matcher } = HOOKS[name];
    const groups = eventGroups(next, event);
    const existing = groups.flatMap((g) => (Array.isArray(g.hooks) ? g.hooks : [])).find((h) => isOurs(h) && h._hook === name);
    if (existing && existing.command === command) { changes.push({ action: 'unchanged', hook: name, trigger: event, command }); continue; }
    if (existing) { existing.command = command; changes.push({ action: 'update', hook: name, trigger: event, command }); continue; }
    next.hooks ??= {};
    next.hooks[event] = groups;
    let group = groups.find((g) => g.matcher === matcher && Array.isArray(g.hooks));
    if (!group) groups.push((group = { matcher, hooks: [] }));
    group.hooks.push({ type: 'command', command, _managedBy: MARK, _hook: name });
    changes.push({ action: 'add', hook: name, trigger: event, command });
  }
  return { next, changes };
}

/**
 * Remove the entries this tool added (all of them, or only the named hooks).
 * Groups and events that become empty because of the removal are dropped too.
 */
export function planUninstall(settings, names) {
  const next = structuredClone(settings);
  const changes = [];
  for (const event of new Set(Object.values(HOOKS).map((h) => h.event))) {
    const groups = eventGroups(next, event);
    for (const group of groups) {
      if (!Array.isArray(group.hooks)) continue;
      const keep = [];
      for (const h of group.hooks) {
        if (isOurs(h) && (!names || names.includes(h._hook))) changes.push({ action: 'remove', hook: h._hook, trigger: event, command: h.command });
        else keep.push(h);
      }
      group.hooks = keep;
    }
    if (!changes.some((c) => c.trigger === event)) continue;
    next.hooks[event] = groups.filter((g) => !Array.isArray(g.hooks) || g.hooks.length);
    if (!next.hooks[event].length) delete next.hooks[event];
  }
  if (next.hooks && !Object.keys(next.hooks).length && changes.length) delete next.hooks;
  return { next, changes };
}
