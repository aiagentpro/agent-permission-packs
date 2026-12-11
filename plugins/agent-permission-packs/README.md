# Agent Permission Packs plugin (Claude Code and Codex)

Least-privilege allow, ask or deny for every MCP tool call, decided from the server's
[permission pack](https://aiagentpro.github.io/agent-permission-packs/) before the call runs.
With the default `standard` profile, read tools run, writes ask first, and destructive and
privilege tools are blocked.

## Install

**Claude Code**

```
/plugin marketplace add aiagentpro/agent-permission-packs
/plugin install agent-permission-packs@agent-permission-packs
```

From a terminal: `claude plugin marketplace add aiagentpro/agent-permission-packs`, then
`claude plugin install agent-permission-packs@agent-permission-packs`.

**Codex**

```
codex plugin marketplace add aiagentpro/agent-permission-packs
```

Then open `/plugins` in Codex, install Agent Permission Packs and start a new session. Codex runs
a plugin's hooks only after you trust them: open `/hooks` and approve the two hooks of this plugin
(and again after an update that changes them).

Both need Node.js 20 or later on the PATH (`node`).

### Without the plugin

The same hook runs from the npm package, for agents you configure by hand (or a Codex surface that
does not run plugin hooks). For Codex, add this to `~/.codex/hooks.json`, then trust it in `/hooks`:

```json
{
  "hooks": {
    "PreToolUse": [{ "matcher": "^mcp__.*", "hooks": [{ "type": "command", "command": "npx -y agent-permission-packs@1 hook codex-pre" }] }],
    "PermissionRequest": [{ "matcher": "^mcp__.*", "hooks": [{ "type": "command", "command": "npx -y agent-permission-packs@1 hook codex-permission" }] }]
  }
}
```

For Claude Code, the equivalent is a `PreToolUse` hook with matcher `mcp__.*` running
`npx -y agent-permission-packs@1 hook claude-code`. Through npx each call takes longer than the
plugin's bundled hook, which needs no download.

## How it decides

1. The hook sees the tool name, for example `mcp__github__delete_file`.
2. It finds the `github` server in the agent's own MCP config (Claude Code: `.mcp.json` and
   `~/.claude.json`; Codex: `.codex/config.toml` and `~/.codex/config.toml`) and matches it to a
   pack by what it runs: npm or PyPI package, Docker image or URL. A server's name alone never
   selects a pack.
3. It looks the tool up in the pack and applies the profile:

| Class | read-only | standard (default) | full |
| --- | --- | --- | --- |
| read | allow | allow | allow |
| write | deny | ask | allow |
| destructive | deny | deny | ask |
| privilege | deny | deny | ask |
| egress | deny | ask | ask |

A tool the pack does not list is treated as destructive, so a tool a server adds later is never
trusted by default.

The decisions come from the same engine and the same packs as the settings files that
`npx agent-permission-packs add` writes; `hook/packs.json` is generated from them and checked in CI.

## Settings

| Setting | Claude Code | Codex |
| --- | --- | --- |
| Profile (`read-only`, `standard`, `full`) | `/config`, plugin option `profile` | `AAP_PROFILE` environment variable |
| Use draft packs (not yet checked by a person or test) | plugin option `include_drafts` | `AAP_INCLUDE_DRAFTS=1` |

A profile value that is not one of the three is treated as `read-only`.

## What it does not do

- **No pack, no decision.** A server without a matching pack, a draft pack (unless enabled) or a
  server bundled inside another plugin is left to the agent's normal permission flow.
- **It never loosens your own rules.** In Claude Code a deny rule in your settings still wins over
  the hook's allow. In Codex, the hook approves an allowed tool's prompt and refuses a blocked one;
  a tool that needs approval keeps Codex's own prompt.
- **A failure is not an allow.** If the hook cannot run (no Node.js, a broken config file), it gives
  no decision and the agent's normal permission flow applies.
- **Agent hooks are a guardrail, not a sandbox.** For hard enforcement put a gateway in front of the
  server; the packs also compile to Docker MCP Gateway and ToolHive policies.

## Privacy

The hook runs locally and makes no network requests. From your MCP config it reads only each
server's command, arguments and URL, never environment variables or headers.

## Licence

Code under MIT. The pack data in `hook/packs.json` is CC0 1.0, like everything in `packs/`.
