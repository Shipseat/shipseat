#!/usr/bin/env node
// Hook entry point: record-result. Reads one JSON object on stdin; exit 0 allows, exit 2 blocks.
import { runHook, recordResult } from '../src/hooks.mjs';

process.exitCode = await runHook('record-result', recordResult);
