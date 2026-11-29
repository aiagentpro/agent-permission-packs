// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 The awesome-agent-permissions Authors

import { parse } from "smol-toml";
import { describe, expect, it } from "vitest";
import { compileOne, expectGoldens } from "../testing.js";
import { codex } from "./index.js";

type Server = {
  enabled_tools: string[];
  disabled_tools: string[];
  default_tools_approval_mode: string;
  tools?: Record<string, { approval_mode: string }>;
};
const server = (content: string, name = "fixture") =>
  (parse(content) as { mcp_servers: Record<string, Server> }).mcp_servers[name] as Server;

describe("codex compiler", () => {
  it("matches golden files for every profile", () => expectGoldens(codex));

  it("uses an enabled_tools allowlist so new tools stay disabled", () => {
    const s = server(compileOne(codex, "fixture", "read-only").content);
    expect(s.enabled_tools).toEqual(["get_item", "search_items"]);
    expect(s.disabled_tools).toContain("delete_item");
    expect(s.tools?.get_item?.approval_mode).toBe("auto");
  });

  it("asks for write and egress tools in standard", () => {
    const s = server(compileOne(codex, "fixture", "standard").content);
    expect(s.tools?.create_item?.approval_mode).toBe("prompt");
    expect(s.tools?.send_message?.approval_mode).toBe("prompt");
    expect(s.default_tools_approval_mode).toBe("prompt");
  });

  it("round-trips as valid TOML and quotes unusual names", () => {
    const f = compileOne(codex, "fixture", "full", "my.server");
    expect(f.content).toContain('[mcp_servers."my.server"]');
    expect(server(f.content, "my.server").enabled_tools.length).toBeGreaterThan(0);
  });

  it("labels drafts in the header", () => {
    expect(compileOne(codex, "draft", "read-only").content.split("\n")[0]).toMatch(
      /^# DRAFT: not human-verified/,
    );
  });

  it("evaluates disabled after enabled and maps approval modes", async () => {
    const f = compileOne(codex, "fixture", "full");
    const call = (tool: string) =>
      codex.evaluate(f, { profile: "full", tool, serverName: "fixture" });
    expect(await call("create_item")).toBe("allow");
    expect(await call("delete_item")).toBe("ask");
    expect(await call("brand_new_tool")).toBe("deny");
  });
});
