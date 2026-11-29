# awesome-agent-permissions

**Least-privilege permissions for AI agents, one ready-to-paste pack per tool.**

[![Tests](https://github.com/aiagentpro/awesome-agent-permissions/actions/workflows/test.yml/badge.svg)](https://github.com/aiagentpro/awesome-agent-permissions/actions/workflows/test.yml)
[![npm](https://img.shields.io/npm/v/awesome-agent-permissions)](https://www.npmjs.com/package/awesome-agent-permissions)
[![Code: MIT](https://img.shields.io/badge/code-MIT-blue)](LICENSE)
[![Packs: CC0](https://img.shields.io/badge/packs-CC0-green)](packs/LICENSE)
[![PRs welcome](https://img.shields.io/badge/PRs-welcome-brightgreen)](CONTRIBUTING.md)

> **Status: pre-release.** The pack format and compilers are being built in the open. The first release, with 25 verified MCP server packs and about 500 drafts, is planned for January 2027. Follow [CHANGELOG.md](CHANGELOG.md) for progress.

Connecting an MCP server gives your agent every tool on it: delete, push, merge, pay and grant access included. Your agent already has the controls to narrow that down (Claude Code deny and ask rules, Codex `disabled_tools`, Cursor allowlists), but every team has to work out, tool by tool, which ones are dangerous. This repo is the shared answer.

## Quick start

Apply the read-only profile for the GitHub MCP server to Claude Code:

```sh
npx awesome-agent-permissions add github --profile read-only --target claude-code
```

You see a diff of your settings file before anything is written. Prefer not to install anything? Every pack folder has the compiled files ready to copy, under `packs/mcp/<server>/out/`.

## How it works

Each pack labels every action of one tool with a risk class, once. Three profiles then decide what the agent may do with each class.

| Class | Covers | read-only | standard | full |
| --- | --- | --- | --- | --- |
| `read` | Gets, lists, searches | Allow | Allow | Allow |
| `write` | Creates and edits that can be undone | Deny | Ask | Allow |
| `destructive` | Deletes, merges, force pushes, drops, destroys | Deny | Deny | Ask |
| `privilege` | Changes who has access: keys, tokens, invites, roles | Deny | Deny | Ask |
| `egress` | Sends, posts, publishes or pays outside the system | Deny | Ask | Ask |

No profile ever lets an agent change who has access without a human: an agent that can create a key or change a role can widen its own access.

Every pack compiles to each target's native format, and the same test cases run against every output, so a profile means the same thing in every agent and gateway.

| Target | Output |
| --- | --- |
| Claude Code | `.claude/settings.json` permission rules |
| Codex | `.codex/config.toml` `[mcp_servers.<name>]` tool settings |
| Cursor CLI | `.cursor/cli.json` `Mcp(server:tool)` rules |
| Cursor IDE | `~/.cursor/permissions.json` `mcpAllowlist` |
| Cedar | `<server>.cedar` policies for Cedar-based gateways |
| OPA / Rego | `<server>.rego` policies |

## Packs

<!-- packs:start -->
| Pack | Status | Tools | Outputs |
| --- | --- | --- | --- |
| [GitHub](packs/mcp/github/pack.yaml) | draft | 96 | [out/](packs/mcp/github/out/) |

This table will be generated from `packs/`. Draft packs are classed with care but are not yet human-verified.
<!-- packs:end -->

New to the format? Read [docs/format.md](docs/format.md).

## What this project does not do

- It does not enforce anything at runtime. Your agent or gateway enforces; this repo supplies the rules.
- It does not cover network, filesystem or container permissions. See [microsoft/policy-mcp](https://github.com/microsoft/policy-mcp) for those.
- It has no hosted service, no accounts and no telemetry.

## Repository layout

```text
schema/        pack and test file schemas
targets.yaml   pinned format version for every agent and gateway
packs/mcp/     one folder per MCP server: pack.yaml, tests.yaml, out/
packs/cli/     command-line tool packs (from v1.1)
core/          pack loader, validation and the reference decision engine
compilers/     one module per target, with golden-file tests
cli/           the npx command
site/          static directory, badges and leaderboard
```

## Contributing

Packs are data, so most contributions are YAML, not code. Add a pack for a server you use, verify a draft, or verify your own server's pack. Start with [CONTRIBUTING.md](CONTRIBUTING.md). All contributors follow the [Code of Conduct](CODE_OF_CONDUCT.md).

## Security

Found a pack that marks a dangerous tool as safe, or a bug in a compiler? Please report it privately as described in [SECURITY.md](SECURITY.md).

## Licence

Code (CLI, compilers, schemas and scripts) is under the [MIT licence](LICENSE). Pack data in `packs/` is dedicated to the public domain under [CC0 1.0](packs/LICENSE), so agents, gateways and vendors can embed it freely.
