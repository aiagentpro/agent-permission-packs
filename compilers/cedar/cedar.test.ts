// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 The awesome-agent-permissions Authors

import { describe, expect, it } from "vitest";
import type { Pack } from "../../core/model.js";
import { loadTargets } from "../../core/targets.js";
import { compileOne, expectGoldens, fixturePack } from "../testing.js";
import { checkCedar } from "./engine.js";
import { cedarTarget } from "./index.js";

const call = (
  tool: string,
  profile: "read-only" | "standard" | "full",
  args?: Record<string, string>,
) => ({
  tool,
  profile,
  args,
  serverName: "fixture",
});

describe("cedar compiler", () => {
  it("matches golden files", () => expectGoldens(cedarTarget));

  it("produces policies the official Cedar engine accepts", () => {
    for (const f of ["fixture", "draft"])
      expect(checkCedar(compileOne(cedarTarget, f, "read-only").content)).toEqual([]);
  });

  it("gives allow, ask and deny per profile", async () => {
    const f = compileOne(cedarTarget, "fixture", "read-only");
    expect(await cedarTarget.evaluate(f, call("get_item", "read-only"))).toBe("allow");
    expect(await cedarTarget.evaluate(f, call("create_item", "read-only"))).toBe("deny");
    expect(await cedarTarget.evaluate(f, call("create_item", "standard"))).toBe("ask");
    expect(await cedarTarget.evaluate(f, call("add_member", "full"))).toBe("ask");
  });

  it("treats unknown tools as destructive", async () => {
    const f = compileOne(cedarTarget, "fixture", "read-only");
    expect(await cedarTarget.evaluate(f, call("new_tool", "standard"))).toBe("deny");
    expect(await cedarTarget.evaluate(f, call("new_tool", "full"))).toBe("ask");
  });

  it("forbids push_changes to protected branches when arguments are passed", async () => {
    const f = compileOne(cedarTarget, "fixture", "full");
    expect(await cedarTarget.evaluate(f, call("push_changes", "full", { branch: "main" }))).toBe(
      "deny",
    );
    expect(
      await cedarTarget.evaluate(f, call("push_changes", "full", { branch: "release/2" })),
    ).toBe("deny");
    expect(
      await cedarTarget.evaluate(f, call("push_changes", "full", { branch: "feature/x" })),
    ).toBe("ask");
    expect(await cedarTarget.evaluate(f, call("push_changes", "full", {}))).toBe("deny");
    expect(await cedarTarget.evaluate(f, call("push_changes", "full"))).toBe("ask");
  });

  it("skips regular-expression constraints with a warning", () => {
    const pack: Pack = {
      ...fixturePack("fixture"),
      constraints: { update_item: { path: { matches: "^docs/" }, requires: "gateway-inspection" } },
    };
    const f = cedarTarget.compile(pack, "read-only", {}, loadTargets().cedar as never);
    expect(f.warnings.join(" ")).toMatch(/regular expression, which Cedar cannot express/);
    expect(f.content).toContain("// Skipped: update_item.path");
    expect(checkCedar(f.content)).toEqual([]);
  });

  it("scopes policies to the user's server name", async () => {
    const f = compileOne(cedarTarget, "fixture", "read-only", "work-tracker");
    expect(
      await cedarTarget.evaluate(f, {
        ...call("get_item", "read-only"),
        serverName: "work-tracker",
      }),
    ).toBe("allow");
    expect(await cedarTarget.evaluate(f, call("get_item", "read-only"))).toBe("deny");
  });
});
