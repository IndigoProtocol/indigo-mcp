# AGENTS.md

Instructions for coding agents (Claude Code, Codex, Cursor and others) and for
people new to the repo. `CLAUDE.md` imports this file. The rules for opening a
pull request are in [CONTRIBUTING.md](CONTRIBUTING.md).

## What this project is

indigo-mcp is an MCP server for [Indigo Protocol](https://indigoprotocol.io),
the synthetic-asset protocol on Cardano. It is published to npm as
`@indigoprotocol/indigo-mcp` and runs over stdio (default) or HTTP.

- **Read tools** query the Indigo analytics indexer (`INDEXER_URL`) and, for
  V3 state, the chain through a Blockfrost-compatible provider.
- **Write tools** build **unsigned** transactions with
  `@indigo-labs/indigo-sdk` and `@lucid-evolution/lucid`, and return CBOR hex.
  The user's wallet signs and submits. This server never holds keys.

## Commands

Use pnpm (the lockfile is `pnpm-lock.yaml`; CI uses pnpm 10).

```bash
pnpm install --frozen-lockfile
pnpm typecheck
pnpm lint
pnpm format:check     # pnpm format to fix
pnpm test             # vitest, src/tests
pnpm build            # scripts/build.sh: esbuild bundle + WASM copy
pnpm smoke            # after build: pack, install the tarball, start it, list tools
```

Run all six before you say a change is done. CI runs the same steps on Node
22 and 24.

## Layout

- `src/index.ts`: entry. Node version guard, then `setup` CLI or the server.
- `src/server.ts`: MCP server, stdio and HTTP transports.
- `src/tools/<family>-tools.ts`: one file per tool family, each exporting a
  `register...Tools(server)` function wired up in `src/tools/index.ts`.
- `src/utils/`: `lucid-provider.ts` (chain provider), `sdk-config.ts` (system
  params), `v3-finders.ts`, `indexer-client.ts`, `tx-builder.ts`,
  `validators.ts` (zod schemas such as `AssetParam`).
- `src/payment.ts`: optional x402 payment gating.
- `src/tests/unit`, `src/tests/integration`, `src/tests/e2e`.
- `scripts/build.sh`, `scripts/smoke-test.mjs`.

## Adding or changing a tool

1. Put it in the matching `src/tools/<family>-tools.ts`, following the shape
   of the tools next to it (zod input schema, `try`/`catch`, text content).
2. Return JSON-safe output: convert `bigint` to strings before
   `JSON.stringify`.
3. Write tools must end in `buildUnsignedTx` and return unsigned CBOR.
4. Add unit tests under `src/tests/unit/tools`. Mock the SDK and the network;
   tests must not need a chain provider key.
5. Update the tool tables and tool counts in `README.md`.

## Rules

- **Never sign or submit a transaction**, not in code, tests or manual checks.
  Building an unsigned transaction against mainnet is fine.
- **Never commit or print secrets**: provider keys, endpoints with a key in
  the URL, `.env` files, wallet seeds or private keys.
- **Prefer the SDK's finders** (`find*` in `@indigo-labs/indigo-sdk`) to
  hand-written UTxO scans. ROB positions and stableswap pools were both once
  looked up at the wrong address because of hand-written scans.
- Do not hand-edit `dist/`, `pnpm-lock.yaml` (use pnpm) or the version fields
  in `package.json` and `server.json` (releases change those).

## Pitfalls we have hit

- **External runtime dependencies.** The bundle keeps `undici`,
  `libsodium-sumo` and `libsodium-wrappers-sumo` external, so they must stay
  in `dependencies`. 0.4.2 shipped without them and could not start.
  Everything else is bundled and belongs in `devDependencies`.
- **WASM files.** `scripts/build.sh` copies the CML, UPLC and message-signing
  WASM files from the exact packages the bundle loads. When you bump the SDK
  or Lucid, check that the paths still resolve. The CML path broke on the
  Lucid 0.8.7 bump.
- **Unit tests do not cover packaging.** They import the TypeScript sources.
  Only `pnpm smoke` runs what users install.
- **Node version.** The server refuses to start below Node 22.23.4
  (CVE-2026-111497, Brotli decoder). Develop on 22.23.4+ or 24.22.1+.
- **Chain provider.** Any Blockfrost-compatible API works (Blockfrost,
  Demeter). The network in the endpoint must match `CARDANO_NETWORK`.
- **Stableswap lookups are slow** (about 30 seconds on mainnet) because the
  SDK scans every CDP UTxO. Allow for it in manual tests.

## Releases

Maintainers only. Follow "Cutting a release" in `README.md`. A `v*` tag
publishes to npm (trusted publishing) and then to the MCP Registry. The
hosted endpoint is deployed separately with `fly deploy`. Smithery is no
longer a target.
