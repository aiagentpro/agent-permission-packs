// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 The agent-permission-packs Authors

// Apply a person's review answers to packs: each answered tool gets source: human (and the class
// the person chose, if they changed it), the reviewer joins verified_by, and a pack whose every tool
// is now confirmed by a person or a behaviour test becomes verified. Run it yourself, as the
// reviewer: it records your sign-off.
// Usage: tsx tools/scripts/review/apply.ts <folder of decision files> --by <github handle>
// Each decision file is JSON: { "pack": "<id>", "tools": { "<tool>": "ok" | "<class>" } }.
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { applyDecision } from "./lib.js";

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: { by: { type: "string" } },
});
const dir = positionals[0];
const by = values.by;
if (!dir || !by || !/^[A-Za-z0-9-]+$/.test(by))
  throw new Error("usage: apply.ts <folder of decision files> --by <github handle>");

for (const f of readdirSync(dir).filter((x) => x.endsWith(".json"))) {
  const d = JSON.parse(readFileSync(join(dir, f), "utf8")) as {
    pack: string;
    tools: Record<string, string>;
  };
  if (!/^[a-z0-9-]+$/.test(d.pack)) throw new Error(`${f}: bad pack id`);
  const file = join("packs", "mcp", d.pack, "pack.yaml");
  const r = applyDecision(readFileSync(file, "utf8"), d.tools, by);
  writeFileSync(file, r.text);
  console.log(
    `${d.pack}: ${r.confirmed} confirmed, ${r.changed.length} changed${r.changed.length ? ` (${r.changed.join(", ")})` : ""}${r.unknown.length ? `, unknown tools skipped: ${r.unknown.join(", ")}` : ""}; ${r.verified ? "now verified" : `${r.left} tool(s) still unconfirmed`}`,
  );
}
