#!/usr/bin/env node
// Hook entry point: guard-git. Reads one JSON object on stdin; exit 0 allows, exit 2 blocks.
import { runHook, guardGit } from '../src/hooks.mjs';

process.exitCode = await runHook('guard-git', guardGit);
