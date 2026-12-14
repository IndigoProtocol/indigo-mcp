#!/usr/bin/env node
// Claude Code PostToolUse hook: run Prettier on a file the agent just edited,
// if it is one `pnpm format:check` covers (src/**/*.{ts,js,json,md}).
// It never blocks the edit: any problem (no Prettier installed, a syntax error
// Prettier cannot parse) is left for `pnpm format:check` and CI to report.

import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';

try {
  const input = JSON.parse(readFileSync(0, 'utf8'));
  const file = input?.tool_input?.file_path;
  const root = process.env.CLAUDE_PROJECT_DIR || input?.cwd;
  if (!file || !root) process.exit(0);

  const rel = relative(root, file);
  const inSrc = rel.startsWith(`src${sep}`) && !rel.startsWith('..');
  if (!inSrc || !/\.(ts|js|json|md)$/.test(rel) || !existsSync(file)) process.exit(0);

  const prettier = join(root, 'node_modules', '.bin', 'prettier');
  if (!existsSync(prettier)) process.exit(0);

  execFileSync(prettier, ['--write', '--log-level', 'warn', file], { cwd: root, stdio: 'ignore' });
} catch {
  // Formatting is a convenience; never fail the tool call because of it.
}
process.exit(0);
