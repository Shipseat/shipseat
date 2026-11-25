#!/usr/bin/env node
// Command entry: mcp-config.
import { mcpConfigCommand } from '../commands.mjs';

process.exitCode = await mcpConfigCommand(process.argv.slice(2));
