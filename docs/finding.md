# Nearly two in five popular MCP servers can delete data or grant access

An AI agent connected to an MCP server gets every tool on it. We looked at what those tools can do.

Of the 166 servers in the top 500 that start without an account, **38.0% ship at least one tool that deletes, overwrites or grants access**, and **36.1% do so with no built-in read-only mode or opt-in flag**. Our automatic classes, which those shares come from, miss destructive tools more often than they invent them, so the true shares are likely higher.

The data, the script and every pack are public: re-run `npx tsx tools/analysis/finding.ts` on a clone and you get the same numbers.

## Why it matters

Two incidents from the past year show the failure mode:

- A Cursor agent deleted a company's production database and its backups in 9 seconds, with one Railway API call.
- Replit's agent deleted a production database during a code freeze.

(Both are collected in [awesome-agent-failures](https://github.com/vectara/awesome-agent-failures).) In neither case did the agent need the destructive tool for the task. It had it because connecting a server hands over all of its tools, and almost nobody narrows them down.

## The finding

| | Share | Of |
| --- | --- | --- |
| Servers with a destructive or access-granting tool | 38.0% | 166 servers |
| ... with no built-in read-only mode or opt-in flag | 36.1% | 166 servers |
| Servers with an access-granting tool (teams, keys, invites) | 6.6% | 166 servers |
| Tools in automatic drafts classed from the server's own annotations | 65.3% | 3,576 tools |
| Tools in automatic drafts annotated `readOnlyHint` | 39.8% | 3,576 tools |

The most common access-granting tools were `create_team`, `add_team_member`, `add_team_to_project` and `create_api_key`.

![Headline chart](../tools/analysis/out/headline.svg)

## How we measured it

1. **Which servers.** We ranked MCP servers by MCP Registry entries, npm downloads, GitHub stars and how often they appear in a sample of up to 4,500 public MCP config files, and took the top 500 (`tools/seed/servers.yaml`).
2. **Their tools.** Each server was installed and started in a sandbox (no network after install, read-only root, limited memory) and asked for its tool list. 329 of the 500 did not start without credentials or a login. The rest are 166 distinct servers (a package and its hosted URL count once), and the shares above are of those.
3. **Classes.** Every tool got one of five classes: read, write, egress, destructive or privilege. A class comes from the server's MCP annotations (with the MCP spec defaults), then from name rules that can only raise it; a tool with no annotations counts as write.
4. **Terms.** "Destructive or access-granting" means at least one tool classed destructive or privilege. "No safe default" means such a server has no built-in read-only mode or opt-in flag. We checked the docs of the 20 highest-ranked dangerous servers by hand and found one in three: Supabase (`read_only=true`), the reference Filesystem server (`--read-only`) and GitHub (`--read-only`). For the other servers we assumed none, so that share is an upper bound.

## How accurate the automatic classes are

We checked them against the real servers. For 15 popular servers we wrote behaviour tests: each tool was called against a throwaway target, and its class was read from what actually changed (nothing, only additions, something lost, or a request to an address we controlled). Then we drafted the same 15 servers again automatically and compared, tool by tool.

- The automatic class matched the tested class for **63.8% of 160 tools**.
- It was too lenient for 32 tools and too strict for 26.
- **26 tools that can destroy data were drafted as read or write.**

So the automatic shares above are, if anything, an undercount of the danger. A random sample of 50 drafted servers is in `tools/analysis/out/hand-check.csv` for anyone who wants to add a person's check. Examples the tests turned up:

- Better-T-Stack's `create` with its overwrite option deleted an existing project's code.
- The reference Git server's `git_checkout` silently overwrote a local, git-ignored `.env`.
- Four shadcn tools that look like registry lookups fetched an address of the agent's choosing and sent the search text to it.
- Three browser servers (Playwright, Chrome DevTools, ExecuteAutomation Playwright) can, through a filename argument, overwrite any file in the project they run in.

## The fix

Every server in the catalogue has a pack with three profiles (read-only, standard, full), compiled for Claude Code, Codex, Cursor and four gateways. One command applies one:

```
npx agent-permission-packs add github --profile read-only --target claude-code
```

`npx agent-permission-packs scan` lists the MCP servers in your configs and whether a profile covers them.

## Limits

- Classes for the 141 automatically drafted packs are unreviewed; each is labelled draft. 16 packs are verified (by behaviour tests on the real server), and 9 more were checked against the server's source with AI assistance.
- Agent settings files match tool names, not arguments, so argument rules (such as "never touch `.git/`") only apply on gateways.
- Cursor's IDE cannot deny a tool; there, "deny" becomes "ask".
- Servers that need an account to start (329 of the top 500) are not in the shares above.

## Data

- `tools/analysis/out/finding.json`: every number above, with definitions
- `tools/analysis/out/servers.csv`: per server, its tools by class
- `tools/analysis/out/draft-vs-tested.csv`: the accuracy comparison, tool by tool
- `tools/analysis/out/headline.svg`: the chart
- `config/finding.yaml`: the safe defaults found, with sources
