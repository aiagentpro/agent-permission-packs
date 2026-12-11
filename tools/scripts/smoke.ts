// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 The agent-permission-packs Authors

// Set up throwaway agent configs with a pack's read-only profile applied, and print the manual checks.
// Usage: tsx tools/scripts/smoke.ts <pack id> [--print-only] [--as <server name>]
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { compilePack } from "../../src/compilers/compile.js";
import { COMPILERS } from "../../src/compilers/index.js";
import { decide } from "../../src/core/decide.js";
import { actionsOf } from "../../src/core/model.js";
import { loadPackDir } from "../../src/core/packs.js";
import { loadTargets } from "../../src/core/targets.js";

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { "print-only": { type: "boolean", default: false }, as: { type: "string" } },
});
const id = positionals[0];
if (!id || !/^[a-z0-9-]+$/.test(id)) throw new Error("usage: smoke.ts <pack id>");
const loaded = loadPackDir(join("packs", "mcp", id));
if (!loaded.pack) throw new Error(`cannot load pack ${id}`);
const pack = loaded.pack;
const server = values.as ?? pack.id;
const agents = ["claude-code", "codex", "cursor-cli"];
const files = compilePack(
  pack,
  COMPILERS.filter((c) => agents.includes(c.id)),
  loadTargets(),
  { serverName: server },
).filter((r) => r.profile === "read-only");

const tools = Object.keys(actionsOf(pack)).sort();
const allowed = tools.find((t) => decide(pack, "read-only", t).decision === "allow");
const blocked =
  tools.find((t) => actionsOf(pack)[t]?.class === "destructive") ??
  tools.find((t) => decide(pack, "read-only", t).decision === "deny");

const where: Record<string, string> = {
  "claude-code": ".claude/settings.json",
  codex: ".codex/config.toml",
  "cursor-cli": ".cursor/cli.json",
};
const dir = values["print-only"]
  ? "<temporary folder>"
  : mkdtempSync(join(tmpdir(), `aap-smoke-${id}-`));
if (!values["print-only"]) {
  for (const r of files) {
    const path = join(dir, where[r.compiler.id] as string);
    mkdirSync(join(path, ".."), { recursive: true });
    writeFileSync(path, r.file.content);
  }
}
const lines = [
  `Smoke test for ${pack.id} (read-only profile, server name '${server}')`,
  `Project folder: ${dir}`,
  "",
  `1. Add the ${pack.id} MCP server to each agent under the name '${server}' (Codex: also add its command to the [mcp_servers.${server}] table).`,
  "2. Open the project folder in each agent and accept workspace trust.",
  `3. Ask the agent to use ${allowed ?? "(no allowed tool)"}: it must run without a prompt.`,
  `4. Ask the agent to use ${blocked ?? "(no blocked tool)"}: it must be blocked (Claude Code, Codex, Cursor CLI deny it).`,
  "5. Record the agent versions and results in the PR checklist.",
  "",
  "Files written:",
  ...files.map((r) => `  ${where[r.compiler.id]}  (${r.compiler.id})`),
];
console.log(lines.join("\n"));
