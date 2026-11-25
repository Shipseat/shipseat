// Example fixer: the loop runs it with PR_AUTOPILOT_CHANGE, PR_AUTOPILOT_SHA and PR_AUTOPILOT_REASON set.
// A real fixer would check out the change, repair it and push a new commit. This one only reports.
import { createLogger } from '@shipseat/log';

const log = createLogger({ repo: 'shop', component: 'example-fixer', stream: process.stderr });
log.info('fixer.run', `would fix change ${process.env.PR_AUTOPILOT_CHANGE} at ${process.env.PR_AUTOPILOT_SHA}: ${process.env.PR_AUTOPILOT_REASON}`);
