// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 The agent-permission-packs Authors

// Which pack governs an MCP tool call. The server is found in the agent's own config by the
// name in the tool call, then matched to a pack by what it runs (package, image or URL), the
// same way `scan` does. A name alone never selects a pack: a server the user happened to call
// "github" must not be trusted with the GitHub pack's allow rules.
import type { Io } from "../cli/context.js";
import { matchPack } from "../cli/scan/match.js";
import { readSources } from "../cli/scan/sources.js";
import type { Pack } from "../core/model.js";
import type { Table, TablePack } from "./table.js";

export interface ToolCall {
  /** The server segment of the tool name, as the agent wrote it. */
  server: string;
  tool: string;
}

/** Split mcp__<server>__<tool>. Tool names may themselves contain "__". */
export const parseToolName = (name: string): ToolCall | undefined => {
  const m = /^mcp__(.+?)__(.+)$/.exec(name);
  return m ? { server: m[1] as string, tool: m[2] as string } : undefined;
};

/** Agents replace characters outside A-Z, a-z, 0-9, _ and - with _ when they build tool names. */
export const toolNameSegment = (serverName: string): string =>
  serverName.replace(/[^A-Za-z0-9_-]/g, "_");

export type Resolution =
  | { pack: TablePack; serverName: string }
  | { pack?: undefined; why: string };

export const resolvePack = (call: ToolCall, agent: string, table: Table, io: Io): Resolution => {
  const servers = readSources(io, table.scan).servers.filter((s) => s.agent === agent);
  const server = servers.find((s) => toolNameSegment(s.name) === call.server);
  if (!server) return { why: `no MCP server named '${call.server}' in the ${agent} config` };
  // matchPack only reads id and distributions, which the table keeps.
  const candidates = table.packs.map(
    (p) => ({ id: p.id, server: { distributions: p.distributions } }) as unknown as Pack,
  );
  const hit = matchPack(server.def, candidates);
  const pack = hit && table.packs.find((p) => p.id === hit.pack.id);
  if (!pack) return { why: `no pack matches the '${server.name}' server` };
  return { pack, serverName: server.name };
};
