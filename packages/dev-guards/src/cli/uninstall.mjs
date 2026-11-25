#!/usr/bin/env node
// Command entry: uninstall.
import { uninstallCommand } from '../commands.mjs';

process.exitCode = await uninstallCommand(process.argv.slice(2));
