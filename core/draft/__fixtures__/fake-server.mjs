// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 The awesome-agent-permissions Authors
// A tiny stdio MCP server for tests. FAKE_MODE: ok (default), needs-creds, crash, slow.
import { createInterface } from "node:readline";

const mode = process.env.FAKE_MODE ?? "ok";
if (mode === "needs-creds" && process.env.API_KEY !== "placeholder") {
  process.stderr.write("API_KEY is required\n");
  process.exit(1);
}
if (mode === "crash") process.exit(3);

const pages = [
  [{ name: "get_item", annotations: { readOnlyHint: true } }, { name: "create_item" }],
  [{ name: "delete_item", annotations: { readOnlyHint: false } }, { name: "add_member" }],
];
const rl = createInterface({ input: process.stdin });
process.stdout.write("server starting (not JSON)\n");
rl.on("line", (line) => {
  const m = JSON.parse(line);
  if (m.id === undefined) return;
  const reply = (result) =>
    process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", id: m.id, result })}\n`);
  if (mode === "slow") return;
  if (m.method === "initialize")
    reply({
      protocolVersion: m.params.protocolVersion,
      capabilities: { tools: {} },
      serverInfo: { name: "fake", version: "9.9.9" },
    });
  if (m.method === "tools/list") {
    const i = m.params?.cursor ? Number(m.params.cursor) : 0;
    reply({ tools: pages[i], ...(i + 1 < pages.length ? { nextCursor: String(i + 1) } : {}) });
  }
});
