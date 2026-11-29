# Contributing

Thank you for helping make AI agents safer. Most contributions here are YAML packs, not code.

## Ways to contribute

1. **Add a pack** for an MCP server that has none.
2. **Verify a draft pack**: check every tool's class against the server's docs or source, add tests, and open a PR.
3. **Verify your own server's pack** if you maintain the server. This needs one extra independent reviewer.
4. **Improve a compiler** when an agent or gateway changes its settings format.

The step-by-step guides for packs arrive with the pack tooling. Until then, open an issue to discuss what you want to add.

## Development setup

Requirements: Node.js 20 or later.

```sh
npm install
make ci        # lint, type check and tests; CI runs exactly this
```

Run the CLI from source with `npx tsx cli/index.ts --help`. It reads the packs bundled with the package; to point it at another packs folder, pass `--packs-dir <dir>` or set `AWESOME_AGENT_PERMISSIONS_PACKS_DIR`. The package size budget lives in `config/cli.yaml` and is checked by the test suite.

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
