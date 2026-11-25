// Tiny glob matcher for file paths: `**` crosses directories, `*` and `?` stay inside one segment.
const normalize = (p) => String(p).replaceAll('\\', '/').replace(/^\.\//, '');

/**
 * @param {string} glob
 * @returns {RegExp}
 */
export function globToRegExp(glob) {
  let re = '';
  for (let i = 0; i < glob.length; i++) {
    if (glob.startsWith('**/', i)) { re += '(?:.*/)?'; i += 2; }
    else if (glob.startsWith('**', i)) { re += '.*'; i += 1; }
    else if (glob[i] === '*') re += '[^/]*';
    else if (glob[i] === '?') re += '[^/]';
    else re += glob[i].replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`^${re}$`);
}

/** True when the path matches any glob. */
export const matchesAny = (path, globs) => globs.some((g) => globToRegExp(normalize(g)).test(normalize(path)));
