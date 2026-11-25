#!/usr/bin/env node
import { main } from '../src/cli.mjs';

// `npx shipseat` inside an npm workspace starts in the workspace package folder; npm keeps the
// folder the user typed the command in as INIT_CWD. Plugins run in that folder.
process.exitCode = await main(process.argv.slice(2), { cwd: process.env.INIT_CWD || process.cwd() });
