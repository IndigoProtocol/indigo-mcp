#!/usr/bin/env node
// Smoke test for the published package.
//
// Packs the built package, installs the tarball into an empty folder (the way
// `npx @indigoprotocol/indigo-mcp` would), starts the installed server over
// stdio and checks that it answers `initialize` and `tools/list`.
//
// Unit tests import the TypeScript sources, so they cannot catch packaging
// mistakes: a runtime dependency missing from `dependencies` (0.4.2) or a WASM
// file that build.sh did not copy. This test runs against what users install.
//
// Usage: pnpm build && pnpm smoke
// No chain provider key is needed: the server must start without one.

import { spawn, execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const ROOT = resolve(import.meta.dirname, '..');
const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
const MIN_TOOLS = 60;
const TIMEOUT_MS = 90_000;
const EXPECTED_WASM = [
  'cardano_multiplatform_lib_bg.wasm',
  'uplc_tx_bg.wasm',
  'cardano_message_signing_bg.wasm',
];

function fail(message) {
  console.error(`smoke: FAIL: ${message}`);
  process.exitCode = 1;
  throw new Error(message);
}

if (!existsSync(join(ROOT, 'dist', 'index.js'))) {
  console.error('smoke: dist/index.js not found. Run `pnpm build` first.');
  process.exit(1);
}

const work = mkdtempSync(join(tmpdir(), 'indigo-mcp-smoke-'));
let child;

try {
  console.log(`smoke: packing ${pkg.name}@${pkg.version}`);
  const packOut = execFileSync('npm', ['pack', '--json', '--pack-destination', work], {
    cwd: ROOT,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  const tarball = join(work, JSON.parse(packOut)[0].filename);

  const app = join(work, 'app');
  mkdirSync(app);
  writeFileSync(join(app, 'package.json'), JSON.stringify({ name: 'smoke', private: true }));
  console.log('smoke: installing the tarball into an empty folder');
  execFileSync('npm', ['install', '--no-audit', '--no-fund', '--loglevel=error', tarball], {
    cwd: app,
    stdio: ['ignore', 'inherit', 'inherit'],
  });

  const installed = join(app, 'node_modules', ...pkg.name.split('/'));
  for (const file of EXPECTED_WASM) {
    if (!existsSync(join(installed, 'dist', file)))
      fail(`dist/${file} is missing from the package`);
  }

  // Start with a clean environment so a developer's .env or shell keys do not
  // hide a server that only starts when a key is present.
  const env = { PATH: process.env.PATH, HOME: process.env.HOME, MCP_TRANSPORT: 'stdio' };
  child = spawn(process.execPath, [join(installed, 'dist', 'index.js')], {
    cwd: app,
    env,
    stdio: ['pipe', 'pipe', 'pipe'],
  });

  let stderr = '';
  child.stderr.on('data', (d) => (stderr += d));

  const pending = new Map();
  let buffer = '';
  child.stdout.on('data', (chunk) => {
    buffer += chunk;
    let nl;
    while ((nl = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, nl).trim();
      buffer = buffer.slice(nl + 1);
      if (!line) continue;
      let msg;
      try {
        msg = JSON.parse(line);
      } catch {
        continue; // stray log output on stdout; the JSON-RPC lines are what matter
      }
      if (msg.id !== undefined && pending.has(msg.id)) {
        pending.get(msg.id)(msg);
        pending.delete(msg.id);
      }
    }
  });

  const exited = new Promise((_, reject) =>
    child.on('exit', (code, signal) =>
      reject(new Error(`server exited early (code ${code}, signal ${signal})\n${stderr}`))
    )
  );
  const timeout = new Promise((_, reject) =>
    setTimeout(
      () => reject(new Error(`no answer within ${TIMEOUT_MS / 1000}s\n${stderr}`)),
      TIMEOUT_MS
    ).unref()
  );

  let nextId = 1;
  const request = (method, params = {}) => {
    const id = nextId++;
    const answer = new Promise((res) => pending.set(id, res));
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    return Promise.race([answer, exited, timeout]);
  };

  const init = await request('initialize', {
    protocolVersion: '2025-06-18',
    capabilities: {},
    clientInfo: { name: 'indigo-mcp-smoke', version: '1.0.0' },
  });
  if (init.error) fail(`initialize returned an error: ${JSON.stringify(init.error)}`);
  const info = init.result?.serverInfo ?? {};
  if (info.version !== pkg.version) {
    fail(`server reports version ${info.version}, package.json has ${pkg.version}`);
  }
  child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');

  const list = await request('tools/list');
  if (list.error) fail(`tools/list returned an error: ${JSON.stringify(list.error)}`);
  const tools = list.result?.tools ?? [];
  if (tools.length < MIN_TOOLS) fail(`only ${tools.length} tools listed, expected >= ${MIN_TOOLS}`);

  console.log(
    `smoke: OK: ${info.name} ${info.version} started from the tarball, ${tools.length} tools`
  );
} catch (err) {
  if (!process.exitCode) {
    console.error(`smoke: FAIL: ${err.message}`);
    process.exitCode = 1;
  }
} finally {
  child?.kill();
  rmSync(work, { recursive: true, force: true });
}
