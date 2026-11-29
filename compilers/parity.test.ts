// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 The awesome-agent-permissions Authors

import { describe, expect, it } from "vitest";
import { loadTargets } from "../core/targets.js";
import type { TestCase } from "../core/tests-file.js";
import { claudeCode } from "./claude-code/index.js";
import { COMPILERS } from "./index.js";
import { formatParity, runParity } from "./parity.js";
import { opaAvailable } from "./rego/engine.js";
import { fixturePack } from "./testing.js";
import type { Compiler } from "./types.js";

const hand: TestCase[] = [
  { profile: "read-only", tool: "push_changes", expect: "deny" },
  { profile: "standard", tool: "create_item", expect: "ask" },
  { profile: "full", tool: "push_changes", args: { branch: "main" }, expect: "deny" },
  { profile: "full", tool: "push_changes", args: { branch: "feature/x" }, expect: "ask" },
  { profile: "read-only", tool: "get_item", expect: "allow", targets: ["claude-code"] },
];

describe("parity runner", () => {
  it("passes every real target on the fixture pack", async () => {
    const r = await runParity(fixturePack("fixture"), hand, COMPILERS);
    expect(formatParity(r)).toMatch(/PASS/);
    expect(r.ok).toBe(true);
    const rego = r.targets.find((t) => t.target === "rego");
    if (opaAvailable()) expect(rego?.status).toBe("pass");
  });

  it("skips constraint cases on targets that cannot inspect arguments", async () => {
    const r = await runParity(fixturePack("fixture"), hand, [claudeCode]);
    const skipped = r.targets[0]?.results.filter((x) => x.outcome === "skipped") ?? [];
    expect(skipped.map((x) => x.label)).toEqual([
      'full denys push_changes {"branch":"main"}',
      'full asks push_changes {"branch":"feature/x"}',
    ]);
  });

  it("runs constraint cases on Cedar and checks them exactly", async () => {
    const cedar = COMPILERS.filter((c) => c.id === "cedar");
    const r = await runParity(fixturePack("fixture"), hand, cedar);
    expect(r.targets[0]?.results.filter((x) => x.source === "hand").map((x) => x.outcome)).toEqual([
      "equal",
      "equal",
      "equal",
      "equal",
    ]);
  });

  it("accepts a difference only because the target documents it", async () => {
    const r = await runParity(fixturePack("fixture"), [], [claudeCode]);
    const unknown = r.targets[0]?.results.find(
      (x) => x.tool === "__unknown_tool__" && x.profile === "read-only",
    );
    expect(unknown).toMatchObject({
      want: "deny",
      got: "ask",
      outcome: "limit:unknown-tool-prompts",
    });

    const targets = loadTargets();
    const noLimits = {
      ...targets,
      "claude-code": { ...targets["claude-code"], limits: [] },
    } as typeof targets;
    const r2 = await runParity(fixturePack("fixture"), [], [claudeCode], noLimits);
    expect(r2.ok).toBe(false);
    expect(formatParity(r2)).toMatch(
      /FAIL read-only denys __unknown_tool__: expected deny, got ask/,
    );
  });

  it("catches a compiler that allows a destructive tool", async () => {
    const broken: Compiler = {
      ...claudeCode,
      async evaluate(file, call) {
        return call.tool === "delete_item" ? "allow" : claudeCode.evaluate(file, call);
      },
    };
    const r = await runParity(fixturePack("fixture"), [], [broken]);
    expect(r.ok).toBe(false);
    expect(
      r.targets[0]?.results
        .filter((x) => x.outcome === "fail")
        .map((x) => `${x.profile}:${x.tool}`),
    ).toEqual(["read-only:delete_item", "standard:delete_item", "full:delete_item"]);
  });

  it("lets agent targets be stricter but holds gateways to exact equality", async () => {
    const strictAgent: Compiler = {
      ...claudeCode,
      async evaluate() {
        return "deny";
      },
    };
    const r = await runParity(fixturePack("fixture"), [], [strictAgent]);
    expect(r.ok).toBe(true);
    expect(r.targets[0]?.results.some((x) => x.outcome === "stricter")).toBe(true);

    const cedar = COMPILERS.find((c) => c.id === "cedar") as Compiler;
    const strictGateway: Compiler = {
      ...cedar,
      async evaluate() {
        return "deny";
      },
    };
    expect((await runParity(fixturePack("fixture"), [], [strictGateway])).ok).toBe(false);
  });

  it("checks hand cases against their expected decision", async () => {
    const wrong: TestCase[] = [{ profile: "standard", tool: "create_item", expect: "allow" }];
    const r = await runParity(
      fixturePack("fixture"),
      wrong,
      COMPILERS.filter((c) => c.id === "cedar"),
    );
    expect(r.ok).toBe(false);
  });
});
