#!/usr/bin/env node
// Hook entry point: guard-push. Reads one JSON object on stdin; exit 0 allows, exit 2 blocks.
import { runHook, guardPush } from '../src/hooks.mjs';

process.exitCode = await runHook('guard-push', guardPush);
