// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 The agent-permission-packs Authors

// Entry point of the plugin hook (bundled into plugins/agent-permission-packs/hook/aap-hook.mjs).
// Usage: node aap-hook.mjs <claude-code|codex-pre|codex-permission>, with the hook event on stdin.
// It reads packs.json from its own folder, so it needs no network and no node_modules.
// Any failure prints to stderr and exits 0 without a decision, so the agent's normal
// permission flow applies; a broken hook never allows a call by itself.
import { readFileSync } from "node:fs";
import { defaultIo } from "../cli/context.js";
import { HOOK_KINDS, type HookKind, hookOptions, runHook } from "./run.js";
import type { Table } from "./table.js";

const readStdin = async (): Promise<string> => {
  const chunks: Buffer[] = [];
  for await (const c of process.stdin) chunks.push(c as Buffer);
  return Buffer.concat(chunks).toString("utf8");
};

const main = async (): Promise<void> => {
  const kind = process.argv[2];
  if (!(HOOK_KINDS as readonly string[]).includes(kind ?? ""))
    throw new Error(`usage: aap-hook.mjs <${HOOK_KINDS.join("|")}>`);
  const table = JSON.parse(readFileSync(new URL("./packs.json", import.meta.url), "utf8")) as Table;
  const input = JSON.parse(await readStdin()) as unknown;
  const io = { ...defaultIo(), confirm: undefined };
  const out = runHook(kind as HookKind, input, table, io, hookOptions(process.env));
  if (out) process.stdout.write(`${out}\n`);
};

main().catch((err: unknown) => {
  process.stderr.write(`agent-permission-packs hook: ${(err as Error).message}\n`);
  process.exit(0);
});
