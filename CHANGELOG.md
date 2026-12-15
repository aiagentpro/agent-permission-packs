# Changelog

All notable changes to this project are documented here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project uses [Semantic Versioning](https://semver.org/).

## [Unreleased]

## [1.1.1] - 2026-12-14

### Fixed

- Codex plugin: the manifest moved to `.codex-plugin/plugin.json`, where Codex reads it. In 1.1.0 Codex installed the plugin but loaded none of its hooks, so no call was checked. A test now installs the plugin into a real Codex and asks Codex which hooks it loaded.
- `scan`, `add` and the plugin hook follow `CODEX_HOME` and `CLAUDE_CONFIG_DIR` when the agent's config folder was moved (set in `config/scan.yaml` under `config_dirs`). Before, servers configured there were not found and the hook gave no decision.

### Changed

- Nightly drift results for 22 packs: new tools added as `destructive` until classed (profiles only get stricter); tools that five draft packs (runx, coinpaprika, mastra-docs, agent-room, hasdata) no longer list were removed. The kage and sooperset-atlassian reports look like tool lists gated by config and are held for review.
- TypeScript 7. Dependabot skips vitest 5, which needs Node 22, while Node 20 is supported.

## [1.1.0] - 2026-12-11

### Added

- A Claude Code and Codex plugin (`plugins/agent-permission-packs`). Its hook decides every MCP tool call from the server's pack before the call runs: allow, ask or deny in Claude Code; deny before the call and approve or refuse at the approval prompt in Codex. It finds each server in the agent's own MCP config and matches it to a pack by what it runs, never by its name; servers without a pack, and draft packs unless enabled, are left to the agent's normal permission flow. Profile and drafts are plugin options in Claude Code and `AAP_PROFILE` / `AAP_INCLUDE_DRAFTS` in Codex. Install from the repository's marketplaces (`.claude-plugin/marketplace.json`, `.agents/plugins/marketplace.json`).
- The plugin carries a decision table generated from the packs by the reference engine (`hook/packs.json`) and a self-contained hook (`hook/aap-hook.mjs`, about 50 ms per call, no network), both rebuilt by `npm run compile` and checked in CI. A skill explains blocked calls and how to change the profile.
- `npx agent-permission-packs hook <claude-code|codex-pre|codex-permission>`: the same hook for agents configured by hand, without the plugin.

### Changed

- The repository groups source under `src/` and maintainer tooling under `tools/`; `contributors.json` and `reviewers.yaml` moved to `.github/`. The npm package contents and every pack path are unchanged.
- Chrome DevTools: 4 DevTools-comments tools that 1.16.0 serves by default (`open_devtools`, `get_devtools_comments` and `reveal_in_devtools` are read, `resolve_devtools_comment` is write), confirmed by a maintainer; the pack stays verified.
- Google Drive: `share_file` (privilege: it can grant anyone-with-link access), `add_comment_reply` and `resolve_comment_thread` (write).
- Hugging Face: `hub_repo_search` is removed (the hosted server no longer serves it since 0.5.7); `create_repo`, `hf_jobs` and `dynamic_space` are tagged optional, since only logged-in users get them.

### Fixed

- Drift detection adds new tools to pack.yaml without reformatting its other lines.
- The release workflow publishes with npm trusted publishing (no stored npm token) and skips a version already on npm.

## [1.0.0] - 2026-12-01

### Added

- Packs for infrastructure and observability servers, each checked against the server's source at a pinned version and behaviour-tested against throwaway local targets where possible:
- Packs for database MCP servers, behaviour-tested against a throwaway database in a container on an internal network: PostgreSQL reference server, Postgres MCP Pro, SQLite and Redis are verified (every tool tested); MongoDB is AI-checked with its 27 database tools tested (the 26 Atlas and Atlas Local tools need an account).
- The PostgreSQL reference server's `query` tool is privilege: SQL that starts with `COMMIT` escapes its read-only transaction. In Postgres MCP Pro, `explain_query` and `analyze_query_indexes` also run any SQL in the default unrestricted mode.
- Behaviour scenarios can run a throwaway service (`service`) on a network of their own, read a resource as state (`observe` with `resource`), count a non-HTTP connection to the probe as egress, and judge a call that errors after doing its work by the state (`errorAfterWork`).
- AI-checked packs for search, AI-platform and developer servers: Brave Search (9 tools), Perplexity (5), Neon (143), Browserbase (6), Apify (51), E2B (1), Hugging Face (11) and Shopify Dev MCP (5, upgraded from a draft). Their 14 keyless tools are behaviour-tested; the rest need an account.
- The check gate accepts behaviour-tested tools in a pack moving to AI-checked when `behaviour.yaml` confirms the same class.
- AI-checked packs for popular SaaS MCP servers: Atlassian Rovo (261 tools), Vercel (259), Figma (44) and Stripe (16), from each vendor's published tool reference because their servers are closed, and the open-source MCP Atlassian by sooperset (98 tools, 0.24.8) and Slack MCP Server by korotovsky (22 tools, v1.3.0), from source. Slack's own hosted server and Linear's are not covered yet: neither vendor publishes its tool names.

### Verified

- 25 packs are verified: every tool's class is confirmed by a behaviour test against the real server or by a maintainer. New this release: Tavily, PostgreSQL (reference and Postgres MCP Pro), SQLite, Redis and Elasticsearch (all tools behaviour-tested), and Supabase, Sentry and Next DevTools (behaviour tests plus a maintainer's sign-off on the tools a test cannot reach safely).
- Sentry: `create_dsn` is now privilege (a new client key grants access) and `remove_team_from_project` is destructive (it only removes access), on behaviour-test evidence.
- Notion: 22 of 24 tools behaviour-tested on a throwaway page, with no class changes; the two comment tools need comment capabilities on the integration, so the pack stays AI-checked.
- Firecrawl: 30 of 37 tools behaviour-tested with a free-plan key, with no class changes; the rest need a public site we control or have no way to read back, so the pack stays AI-checked. `run.ts --only --keep` keeps earlier results for tools not rerun.
- README reorganised for people using the packs: what is inside, four ways to use them (CLI, copying files, gateways, the data itself), more badges and a contents line; more npm keywords.
- Creating billed resources is egress tagged moves-money in every pack (Neon `create_project` and `create_branch`, Browserbase `start`), as in Supabase, so `full` asks first.
- `scripts/review/apply.ts` marks a pack `verified_by_tests` when its sign-off completes a pack that also has behaviour-tested tools.

### Changed

- The project is now called **agent-permission-packs** (it was awesome-agent-permissions): it is a tested rule set, not an awesome list. The npm package, CLI command and repository use the new name, and `AGENT_PERMISSION_PACKS_DIR` replaces the old packs-folder variable.

### Added

- `add` prints how many of a server's tools the chosen profile allows, asks about and denies (also in `--json` as `tools`). When `standard` blocks most of a server, such as a browser where nearly every action can change things, it suggests `--profile full`, which asks before each of those tools instead.
- README section "Lock down every MCP server you use": scan, add per server, picking a profile, CI with `scan --strict`, and what happens to tools a pack does not list.
- Behaviour tests for 41 GitHub tools on a throwaway repository; `update_pull_request_branch` is now destructive.
- Repository scaffold, licences (MIT for code, CC0 for packs) and contribution guidelines.
- Pack format: JSON Schema for `pack.yaml` and `tests.yaml`, five risk classes, three profiles and semantic lints that reject profiles looser than the canonical matrix.
- Reference decision engine: the single answer every compiled output is tested against. Tools missing from a pack are treated as destructive.
- Compilers for Claude Code, Codex, Cursor CLI, Cursor IDE, Cedar and OPA / Rego, with golden-file tests and pinned formats in `targets.yaml`.
- Parity runner: every test case runs against every compiled output, using the official Cedar engine and OPA; only documented target limits may differ.
- GitHub pack for the official GitHub MCP server (v2.3.0, 96 tools), as a draft awaiting human verification.
- Pack format guide in `docs/format.md`.
- `npx agent-permission-packs` CLI:
  - `add`: merges a profile into Claude Code, Codex, Cursor CLI or Cursor IDE settings, shows a diff first and keeps a backup. It detects the server name from your MCP config and refuses draft packs without `--allow-draft`.
  - `scan`: lists configured MCP servers, their pack and the profile applied, without printing any secrets from your configs.
  - `validate` and `test`: check packs and run every test case against every compiled output.
- Settings-file merge engine that keeps unrelated keys, comments and formatting in JSON, JSONC and TOML.
- CI workflows: `validate.yml` and `test.yml`, with a parity summary on every PR.
- Generated root README: the first-screen snippet, the pack table (verified packs first, then the most popular drafts) and the coverage line come from `packs/`; `make readme` regenerates them and CI fails when they are stale.
- Generated pack READMEs (`packs/mcp/<id>/README.md`): a draft banner, the add command and raw snippet for every agent and profile, Cedar and Rego query shapes, the tool table, constraints that need a gateway, each target's known limits, the CC0 licence line and, for verified packs, a badge for server authors. `make compile` writes them and the compile check fails when they are stale.
- Static site (`make site`, deployed to GitHub Pages by `pages.yml` on pushes to `main`): search over packs and tool names, filters by status and by destructive or privilege tools, and a page per pack with copy buttons and downloads for every compiled file. Plain HTML, CSS and a little JavaScript, with no analytics, cookies or third-party scripts.
- Badge endpoint: the site publishes `/badges/<id>.json` in shields.io endpoint format, "least-privilege ready" for verified packs and "needs review" while drift is pending; drafts get none. Verified pack READMEs and pages carry the badge Markdown for server authors.
- Contributor leaderboard: `schema/contributors.schema.json` (public GitHub handles only, validated in CI by `make contributors-check`) and a leaderboard page that ranks contributors by points, then packs verified, then packs drafted, with links to each profile and a search for their merged PRs.

### Fixed

- Behaviour evidence for scenarios that need the network no longer says the server ran with no network.
