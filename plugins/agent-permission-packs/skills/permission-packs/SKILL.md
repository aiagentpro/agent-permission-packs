---
name: permission-packs
description: Explain or change how agent-permission-packs decides MCP tool calls. Use when an MCP tool call was blocked or needed approval with a reason starting "agent-permission-packs:", or when the user asks which MCP tools are allowed, how to change the permission profile, or how to cover a server that has no pack.
---

# Permission packs

This plugin decides every MCP tool call from the server's permission pack before the call runs.
Each tool in a pack has a risk class, and the profile turns the class into a decision:

| Class | read-only | standard (default) | full |
| --- | --- | --- | --- |
| read | allow | allow | allow |
| write | deny | ask | allow |
| destructive | deny | deny | ask |
| privilege | deny | deny | ask |
| egress | deny | ask | ask |

A tool the pack does not list is treated as destructive. Your own permission rules still apply on
top: the plugin can block or ask, but it never overrides a rule that denies a call.

## When a call was blocked

The reason names the tool, the pack and the profile. Tell the user which tool was blocked and why,
and do not try to reach the same effect another way. If the user wants the call to run, they can
switch profile (below) or approve that one tool in their own settings.

## Changing the profile

- Claude Code: run `/config`, open the agent-permission-packs plugin options and set `profile` to
  `read-only`, `standard` or `full`. A mistyped value is treated as `read-only`.
- Codex: set the environment variable `AAP_PROFILE` before starting Codex, for example
  `AAP_PROFILE=read-only codex`.

## Which servers are covered

The plugin finds each server in the agent's own MCP config and matches it to a pack by what it runs
(npm package, PyPI package, Docker image or URL), never by the name it was given. A server with no
matching pack is left to the agent's normal permission flow. Draft packs, which no person or test
has checked yet, are skipped unless `include_drafts` (Claude Code) or `AAP_INCLUDE_DRAFTS=1` is set.

To see each configured server, its pack and what applies, run:

```sh
npx agent-permission-packs scan
```

To write the same rules into the agent's settings file instead of relying on the hook:

```sh
npx agent-permission-packs add <pack> --profile standard --target claude-code   # or --target codex
```

Browse all packs at https://aiagentpro.github.io/agent-permission-packs/. To request a pack for a
server that has none, open an issue:
https://github.com/aiagentpro/agent-permission-packs/issues/new?template=pack-request.yml
