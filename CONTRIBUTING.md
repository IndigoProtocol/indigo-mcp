# Contributing to indigo-mcp

Thanks for helping. This guide covers how to propose a change, what a pull
request needs before it can be merged, and how we treat code written with AI
coding agents. Project conventions for agents and newcomers are in
[AGENTS.md](AGENTS.md).

## Code written with AI agents

Contributions written with coding agents (Claude Code, Codex, Cursor,
Copilot and others) are welcome on the same terms as any other code:

- **You are the author.** You are responsible for every line in your pull
  request, whoever or whatever typed it.
- **You have read it and run it.** Do not open a PR with code you have not
  reviewed, or with checks you have not run locally.
- **You can explain it.** Be ready to answer review questions about the change
  without going back to the agent for the answer.
- **Say so.** If an agent wrote a significant part of the change, mention it
  in the PR description. This helps reviewers. It is not a reason to reject a PR.
- **Keep it focused.** Agents tend to touch more than they need to. Remove
  unrelated reformatting, renames and refactors before you open the PR.

## Licence and the right to contribute

indigo-mcp is released under the [MIT licence](LICENSE). By opening a pull
request you confirm that:

- you have the right to submit the contribution, and
- you agree that it is released under the MIT licence.

This applies whether you or an agent wrote the code. Do not submit code you
copied from a source whose licence does not allow it, and check that what an
agent produced does not reproduce such code.

## Before you start

- For anything larger than a small fix, open an issue first so we can agree
  on the approach before you write it.
- One change per pull request. Separate PRs are easier to review than one
  large one.

## Making a change

1. Fork the repository and create a branch from `main`, for example
   `feat/chain-provider-env` or `fix/stableswap-direction`.
2. Set up: Node.js 22.23.4+ or 24.22.1+, and pnpm 10.

   ```bash
   pnpm install --frozen-lockfile
   ```

3. Make the change, with tests for any new or changed behaviour.
4. Use [Conventional Commits](https://www.conventionalcommits.org) for commit
   messages and the PR title, for example
   `feat(provider): read the chain endpoint from CHAIN_API_ENDPOINT`.
5. Keep your branch up to date with `main` (rebase is preferred).

## Checks a pull request must pass

Run them locally before you push. CI runs the same steps on Node 22 and 24,
and a PR cannot be merged until they pass.

```bash
pnpm typecheck
pnpm lint
pnpm format:check
pnpm test
pnpm build
pnpm smoke
```

`pnpm smoke` packs the build, installs the tarball into an empty folder and
starts the server from it. It catches packaging mistakes that unit tests
cannot, such as a missing runtime dependency or WASM file.

CI on pull requests from forks starts only after a maintainer approves it.

## Testing against mainnet safely

- Write tools return **unsigned** transactions as CBOR hex. **Never sign or
  submit a transaction** from tests, scripts or manual checks. Building one is
  enough to test a change.
- Use your own chain provider key (Blockfrost, or any Blockfrost-compatible
  API such as Demeter). See "Environment Variables" in the README.
- Unit tests must not need a key or network access. Mock the SDK and HTTP
  calls.

## Secrets

Never commit or paste into an issue or PR:

- provider API keys, or endpoints that contain a key,
- `.env` files,
- wallet seed phrases or private keys.

If you commit a secret by mistake, rotate it at the provider first. Then tell
a maintainer. Removing it from git history does not make it safe again.

## Review

- A maintainer reviews every pull request. Code owners are listed in
  [.github/CODEOWNERS](.github/CODEOWNERS).
- Fill in the checklist in the pull request template.
- Maintainers squash or merge. Releases are cut by maintainers, following
  "Cutting a release" in the README.

## Reporting a security issue

Do not open a public issue for a vulnerability. Contact the Indigo team
privately through [indigoprotocol.io](https://indigoprotocol.io) or
[GitHub private vulnerability reporting](https://github.com/IndigoProtocol/indigo-mcp/security/advisories/new).
