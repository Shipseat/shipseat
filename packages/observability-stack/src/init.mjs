// `init`: write the starter config and .env.example. Never overwrites, never writes real secrets.
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { CONFIG_FILE, DEFAULTS, ENV_FILE_EXAMPLE, REQUIRED_ENV } from './config.mjs';

const ENV_HINTS = {
  OAUTH2_PROXY_CLIENT_ID: 'OAuth client id from the Google Cloud console',
  OAUTH2_PROXY_CLIENT_SECRET: 'OAuth client secret from the Google Cloud console',
  OAUTH2_PROXY_COOKIE_SECRET: 'random 32 byte secret, for example: openssl rand -base64 32 | tr -- "+/" "-_"',
};

/** Text of .env.example: names and placeholders only. */
export function envExampleText() {
  return '# Copy to .env and fill in. Never commit .env.\n' + REQUIRED_ENV.map((n) => `# ${ENV_HINTS[n]}\n${n}=<${n.toLowerCase().replaceAll('_', '-')}>\n`).join('');
}

/** Text of the starter config. */
export function configText() {
  return JSON.stringify(DEFAULTS, null, 2) + '\n';
}

/** Write missing files into dir. Returns { created: [...], kept: [...] }. */
export function init({ dir, log }) {
  return log.action('init', () => {
    const created = [];
    const kept = [];
    for (const [name, text] of [[CONFIG_FILE, configText()], [ENV_FILE_EXAMPLE, envExampleText()]]) {
      const file = join(dir, name);
      if (existsSync(file)) { kept.push(name); log.info('init.kept', `${name} exists, left unchanged`, { file: name }); continue; }
      writeFileSync(file, text);
      created.push(name);
      log.info('init.created', `wrote ${name}`, { file: name });
    }
    if (!created.length) log.info('init.nothing', 'nothing to do, everything already exists');
    return { created, kept };
  });
}
