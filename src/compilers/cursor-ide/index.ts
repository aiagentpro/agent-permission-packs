// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 The agent-permission-packs Authors

import { serverNameOf, stableJson, toolsByDecision } from "../common.js";
import type { Compiler } from "../types.js";

export const CURSOR_IDE_NOTE =
  "Cursor IDE has no deny list: tools outside mcpAllowlist prompt instead of being blocked, and users report allowlist entries that are never matched (https://forum.cursor.com/t/mcp-allowlist-entries-are-written-but-never-matched-every-mcp-call-re-prompts/169566). Prefer Cursor CLI, Claude Code or Codex where blocking matters.";

interface CursorIdePermissions {
  mcpAllowlist?: string[];
}

const glob = (p: string, v: string) =>
  new RegExp(
    `^${p
      .split("*")
      .map((s) => s.replace(/[.+?^${}()|[\]\\]/g, "\\$&"))
      .join(".*")}$`,
    "i",
  ).test(v);

export const cursorIde: Compiler = {
  id: "cursor-ide",
  kind: "agent",
  mode: "per-profile",
  argSupport: "none",
  compile(pack, profile, opts, spec) {
    const server = serverNameOf(pack, opts);
    const by = toolsByDecision(pack, profile);
    const config: CursorIdePermissions = { mcpAllowlist: by.allow.map((t) => `${server}:${t}`) };
    return {
      filename: spec.files.out.replace("{profile}", profile),
      content: stableJson(config),
      warnings: [CURSOR_IDE_NOTE],
    };
  },
  async evaluate(file, call) {
    const list = (JSON.parse(file.content) as CursorIdePermissions).mcpAllowlist ?? [];
    const hit = list.some((e) => {
      const i = e.indexOf(":");
      return i > 0 && glob(e.slice(0, i), call.serverName) && glob(e.slice(i + 1), call.tool);
    });
    return hit ? "allow" : "ask"; // matched case-insensitively; everything else prompts
  },
};
