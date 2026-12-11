# Contributing

Thank you for helping make AI agents safer. Most contributions here are YAML packs, not code.

## Ways to contribute

1. **Add a pack** for an MCP server that has none.
2. **Verify a draft pack**: check every tool's class against the server's docs or source, add tests, and open a PR.
3. **Verify your own server's pack** if you maintain the server. This needs one extra independent reviewer.
4. **Improve a compiler** when an agent or gateway changes its settings format.

Read [docs/format.md](docs/format.md) for the pack format and [docs/drafting.md](docs/drafting.md) to generate a draft from a real server, including hosted servers that need a login.

## Drafting a pack

1. Run `npx agent-permission-packs draft <server>` (see [docs/drafting.md](docs/drafting.md)), or write `pack.yaml` by hand.
2. Check that every tool the server exposes is listed, then run `make ci`.
3. Open a PR with the **new pack** template. New packs land as `status: draft`.

## Checking a pack against its source

Between draft and verified there is `checked`: every tool's class was checked against the server's source (often with AI assistance, recorded as `source: assisted`), `checked_against` names the version and source files, and `tests.yaml` has a hand-written case for every class. The `verify-gate` check enforces this. Checked packs are labelled "AI-checked" everywhere and install without `--allow-draft`; they make no claim that a person confirmed them.

## Verifying a pack

Verification is how a draft or checked pack becomes trusted. Follow [docs/verifying.md](docs/verifying.md), then open a PR with the **verify pack** template. The `verify-gate` check blocks the PR until:

- `tests.yaml` has at least one hand-written case for every class in the pack;
- every tool has `source: human`, meaning a person checked it against the server's docs or source;
- you are listed in `verified_by`;
- a maintainer or reviewer from [.github/reviewers.yaml](.github/reviewers.yaml) approves the latest commit.

## Verifying your own server

Server authors are welcome to verify their own pack. Set `verified_by_author: true` and use the **server author verification** template. Your PR needs two independent approvals from `reviewers.yaml` instead of one. Once merged, your server gets the "least-privilege ready" badge.

## Review rules

- Reviewers check the classes, not just the YAML: open the server's docs or source for anything not obviously read-only.
- When in doubt, choose the stricter class and explain it in `notes`.
- Nobody approves their own PR; self-approvals never count.
- Merged PRs earn leaderboard points (see `config/points.yaml`), recorded in `.github/contributors.json`.

## Development setup

Requirements: Node.js 20 or later.

```sh
npm install
make ci        # lint, type check and tests; CI runs exactly this
```

Run the CLI from source with `npx tsx src/cli/index.ts --help`. It reads the packs bundled with the package; to point it at another packs folder, pass `--packs-dir <dir>` or set `AGENT_PERMISSION_PACKS_DIR`. The package size budget lives in `config/cli.yaml` and is checked by the test suite.

## Pull requests

- Keep each PR to one pack or one change.
- Every code change ships with tests. For bugs, add the failing test first.
- Use the commit format `type: description [story-N]` or `type: description (#issue)`, for example `feat: add Linear pack (#42)`. Types: `feat`, `fix`, `docs`, `test`, `chore`, `ci`, `refactor`.
- Do not commit secrets, real tokens or personal data, including in test fixtures.

## Developer Certificate of Origin

Every commit must be signed off, to certify you wrote it or have the right to submit it under this project's licences (the [Developer Certificate of Origin](https://developercertificate.org/)):

```sh
git commit -s -m "feat: add Linear pack"
```

## Licensing of contributions

Code contributions are accepted under the [MIT licence](LICENSE). Pack data under `packs/` is accepted under [CC0 1.0](packs/LICENSE).

## Code of Conduct

Everyone taking part follows the [Code of Conduct](CODE_OF_CONDUCT.md).
