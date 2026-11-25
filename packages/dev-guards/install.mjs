#!/usr/bin/env node
// Command entry: install. Opt-in per hook, rerunnable. `--dry-run` lists every change and writes nothing.
import { installCommand } from './src/commands.mjs';

process.exitCode = await installCommand(process.argv.slice(2));
