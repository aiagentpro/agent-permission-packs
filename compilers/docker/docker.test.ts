// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 The agent-permission-packs Authors

import { describe, expect, it } from "vitest";
import type { Pack } from "../../core/model.js";
import { loadTargets } from "../../core/targets.js";
import { checkCedar } from "../cedar/engine.js";
import { compileOne, expectGoldens, fixturePack } from "../testing.js";
import { dockerTarget } from "./index.js";

type Profile = "read-only" | "standard" | "full";
const call = (tool: string, profile: Profile, args?: Record<string, string>) => ({
  tool,
  profile,
  args,
  serverName: "fixture",
});
const decide = (profile: Profile, tool: string, args?: Record<string, string>) =>
  dockerTarget.evaluate(compileOne(dockerTarget, "fixture", profile), call(tool, profile, args));

describe("docker compiler", () => {
  it("matches golden files", () => expectGoldens(dockerTarget));

  it("writes one policy per profile in Docker's MCP namespace", () => {
    for (const p of ["read-only", "standard", "full"] as const) {
      const f = compileOne(dockerTarget, "fixture", p);
      expect(f.filename).toBe(`docker.${p}.cedar`);
      expect(f.content).toContain('action == MCP::Action::"invokeTool"');
      expect(f.content).toContain('resource in MCP::Server::"fixture"');
      expect(checkCedar(f.content)).toEqual([]);
    }
    expect(checkCedar(compileOne(dockerTarget, "draft", "full").content)).toEqual([]);
  });

  it("gives allow, ask (@requireApproval) and deny per profile", async () => {
    expect(await decide("read-only", "get_item")).toBe("allow");
    expect(await decide("read-only", "create_item")).toBe("deny");
    expect(await decide("standard", "create_item")).toBe("ask");
    expect(await decide("full", "add_member")).toBe("ask");
    expect(compileOne(dockerTarget, "fixture", "standard").content).toMatch(
      /^@requireApproval\("[^"]+"\)$/m,
    );
  });

  it("treats unknown tools as destructive", async () => {
    expect(await decide("standard", "new_tool")).toBe("deny");
    expect(await decide("full", "new_tool")).toBe("ask");
  });

  it("forbids push_changes to protected or missing branches", async () => {
    expect(await decide("full", "push_changes", { branch: "main" })).toBe("deny");
    expect(await decide("full", "push_changes", { branch: "release/2" })).toBe("deny");
    expect(await decide("full", "push_changes", {})).toBe("deny");
    expect(await decide("full", "push_changes", { branch: "feature/x" })).toBe("ask");
  });

  it("only matches tools of the named server", async () => {
    const f = compileOne(dockerTarget, "fixture", "read-only", "work-tracker");
    expect(
      await dockerTarget.evaluate(f, {
        ...call("get_item", "read-only"),
        serverName: "work-tracker",
      }),
    ).toBe("allow");
    expect(await dockerTarget.evaluate(f, call("get_item", "read-only"))).toBe("deny");
  });

  it("skips regular-expression constraints with a warning", () => {
    const pack: Pack = {
      ...fixturePack("fixture"),
      constraints: { update_item: { path: { matches: "^docs/" }, requires: "gateway-inspection" } },
    };
    const f = dockerTarget.compile(pack, "full", {}, loadTargets().docker as never);
    expect(f.warnings.join(" ")).toMatch(/regular expression/);
    expect(checkCedar(f.content)).toEqual([]);
  });
});
