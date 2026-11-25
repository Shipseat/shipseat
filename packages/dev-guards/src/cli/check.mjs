#!/usr/bin/env node
// Command entry: check.
import { checkCommand } from '../commands.mjs';

process.exitCode = await checkCommand(process.argv.slice(2));
