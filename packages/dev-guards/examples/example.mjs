// Runnable example: judge a few commands for a made-up shop repository, then show the failure counter.
// Run: node packages/dev-guards/examples/example.mjs   (from the monorepo root)
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createLogger } from '@shipseat/log';
import { evaluateGitCommand, withDefaults, recordOutcome, failureCount } from '../src/main.mjs';

/** Judge sample commands and walk a failure counter to the push-block limit. Returns a summary. */
export function run({ log }) {
  const config = withDefaults({ protectedBranches: ['main', 'release'] });
  const commands = [
    'git push origin feature/checkout-page',
    'git push --force origin main',
    'git push --force-with-lease origin feature/checkout-page',
    'ls && git reset --hard',
    'echo "git push --force origin main"',
    'git -C shop-api branch -D old-orders',
    'git commit --no-verify -m "wip"',
  ];
  const verdicts = commands.map((command) => {
    const v = evaluateGitCommand(command, config);
    log.info(v.allow ? 'example.allow' : 'example.block', command, v.allow ? {} : { rule: v.rule, reason: v.reason });
    return v.allow;
  });

  const dir = mkdtempSync(join(tmpdir(), 'dev-guards-example-'));
  try {
    const file = join(dir, 'state.json');
    for (let i = 0; i < config.maxFailuresBeforePushBlock; i++) recordOutcome(file, 'session-1', { passed: false, command: 'npm test' });
    const failures = failureCount(file, 'session-1');
    log.info('example.counter', `${failures} consecutive failures; git push would now be blocked`, { failures });
    return { verdicts, failures };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  run({ log: createLogger({ repo: 'shop-api', component: 'dev-guards-example', format: 'pretty' }) });
}
