# Drafting a pack

`draft` gives you a starting pack from a real server, so you review classes instead of typing tool names. Every draft is `status: draft` until a person verifies it.

## From a server package

```sh
npx awesome-agent-permissions draft npm:@modelcontextprotocol/server-memory --server-version 2.2.2
```

The server is installed in a fresh Docker volume, then started with no network, a read-only file system, limited memory and CPU, and none of your environment variables. If it refuses to start without credentials, `draft` retries once with placeholder values (see `config/draft.yaml`). Docker must be running.

## From a saved tool list (hosted servers that need a login)

Hosted servers such as GitHub, Linear, Notion, Atlassian, Sentry or Stripe only list their tools after you log in. Capture the `tools/list` response yourself and draft from the file:

1. Connect to the server in an MCP client you trust, for example the MCP Inspector (`npx @modelcontextprotocol/inspector`), and log in.
2. Open the **Tools** tab, choose **List Tools**, and copy the JSON response. Every page counts: if the result has a `nextCursor`, list again and save every page.
3. Save it as `tools.json`. Accepted shapes: `{"tools": [...]}`, a full JSON-RPC response, a bare array of tools, or an array of pages.
4. Draft from it:

```sh
npx awesome-agent-permissions draft remote:https://mcp.example.com/mcp --from-tools-json tools.json --server-version 1.4.0
```

Remove anything account-specific from the file before sharing it. Tool lists should not contain secrets, but check descriptions and examples anyway.

## How tools are classed

- `readOnlyHint: true` gives `read`.
- A tool that is not read-only is `destructive` unless it sets `destructiveHint: false` (this follows the MCP spec, where `destructiveHint` defaults to true).
- A non-destructive tool with `openWorldHint: true` is `egress`; otherwise `write`.
- A tool with no annotations is `write`, so the read-only profile stays safe.
- Name heuristics (words like delete, merge, invite, token, send, pay) can raise a class, never lower it. Every raise is noted in the pack.

Then review every tool, add hand-written tests for each class, and open a PR. See [CONTRIBUTING.md](../CONTRIBUTING.md).
