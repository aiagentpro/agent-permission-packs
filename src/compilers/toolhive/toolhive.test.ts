// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 The agent-permission-packs Authors

import { describe, expect, it } from "vitest";
import { parse as parseYaml } from "yaml";
import type { Pack } from "../../core/model.js";
import { loadTargets } from "../../core/targets.js";
import { checkCedar } from "../cedar/engine.js";
import { compileOne, expectGoldens, fixturePack } from "../testing.js";
import { toolhiveTarget } from "./index.js";

type Profile = "read-only" | "standard" | "full";
const call = (tool: string, profile: Profile, args?: Record<string, string>) => ({
  tool,
  profile,
  args,
  serverName: "fixture",
});
const configOf = (content: string) =>
  parseYaml(content) as {
    version: string;
    type: string;
    cedar: { policies: string[]; entities_json: string };
  };
const spec = () => loadTargets().toolhive as never;
/** The fixture with push_changes made a constrained, allowed tool in full. */
const constrainedAllow = (): Pack => {
  const p = fixturePack("fixture") as Pack & { kind: "mcp" };
  return { ...p, tools: { ...p.tools, push_changes: { class: "write" } } } as Pack;
};

describe("toolhive compiler", () => {
  it("matches golden files", () => expectGoldens(toolhiveTarget));

  it("writes a cedarv1 authz config per profile, one statement per policy", () => {
    for (const p of ["read-only", "standard", "full"] as const) {
      const f = compileOne(toolhiveTarget, "fixture", p);
      expect(f.filename).toBe(`toolhive.${p}.yaml`);
      const c = configOf(f.content);
      expect(c.version).toBe("1.0");
      expect(c.type).toBe("cedarv1");
      for (const policy of c.cedar.policies) {
        expect(checkCedar(policy)).toEqual([]);
        expect(policy.trim().split(";").filter(Boolean)).toHaveLength(1);
      }
      expect(JSON.parse(c.cedar.entities_json)).toEqual([
        { uid: { type: "MCP", id: "fixture" }, parents: [], attrs: {} },
      ]);
    }
  });

  it("allows, and denies what would ask, since ToolHive has no approval step", async () => {
    const f = (p: Profile) => compileOne(toolhiveTarget, "fixture", p);
    expect(await toolhiveTarget.evaluate(f("read-only"), call("get_item", "read-only"))).toBe(
      "allow",
    );
    expect(await toolhiveTarget.evaluate(f("standard"), call("create_item", "standard"))).toBe(
      "deny",
    );
    expect(await toolhiveTarget.evaluate(f("full"), call("new_tool", "full"))).toBe("deny");
    expect(
      toolhiveTarget.compile(fixturePack("fixture"), "standard", {}, spec()).warnings.join(" "),
    ).toMatch(/no approval step/);
  });

  it("allows a constrained tool only with good arguments, and keeps it listed", async () => {
    const f = toolhiveTarget.compile(constrainedAllow(), "full", {}, spec());
    const ev = (args?: Record<string, string>) =>
      toolhiveTarget.evaluate(f, call("push_changes", "full", args));
    expect(await ev({ branch: "feature/x" })).toBe("allow");
    expect(await ev({ branch: "main" })).toBe("deny");
    expect(await ev({ branch: "release/2" })).toBe("deny");
    expect(await ev({})).toBe("deny");
    expect(f.content).toContain('action == Action::"read_tool", resource == Tool::"push_changes"');
  });

  it("only matches tools of the named workload", async () => {
    const f = compileOne(toolhiveTarget, "fixture", "read-only", "work-tracker");
    expect(
      await toolhiveTarget.evaluate(f, {
        ...call("get_item", "read-only"),
        serverName: "work-tracker",
      }),
    ).toBe("allow");
    expect(await toolhiveTarget.evaluate(f, call("get_item", "read-only"))).toBe("deny");
  });
});
