// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 The agent-permission-packs Authors

import { describe, expect, it } from "vitest";
import { applyDecision } from "./lib.js";

const pack = `# Demo pack.
# Classes were checked with AI assistance (source: assisted); a person must confirm each one (source: human) before this pack is verified.
id: demo
status: checked
checked_against: "demo 1.0.0"
tools:
  get_x: { class: read, source: assisted }
  make_x: { class: write, notes: "Makes an x.", source: assisted }
  drop_x: { class: destructive, notes: "Drops an x.", source: assisted }
`;

describe("applying a person's review answers", () => {
  it("marks answered tools human, changes classes and adds the reviewer", () => {
    const r = applyDecision(pack, { get_x: "ok", make_x: "destructive" }, "alice");
    expect(r.text).toContain("  get_x: { class: read, source: human }");
    expect(r.text).toContain(
      '  make_x: { class: destructive, notes: "Makes an x.", source: human }',
    );
    expect(r.text).toContain(
      '  drop_x: { class: destructive, notes: "Drops an x.", source: assisted }',
    );
    expect(r.text).toMatch(/^verified_by: \[alice\]$/m);
    expect(r).toMatchObject({ confirmed: 2, changed: ["make_x: write to destructive"], left: 1 });
    expect(r.text).toMatch(/^status: checked$/m);
  });

  it("verifies the pack once every tool is confirmed by a person or a test", () => {
    const tested = pack.replace(
      'drop_x: { class: destructive, notes: "Drops an x.", source: assisted }',
      "drop_x: { class: destructive, source: tested }",
    );
    const r = applyDecision(tested, { get_x: "ok", make_x: "ok" }, "alice");
    expect(r.verified).toBe(true);
    expect(r.text).toMatch(/^status: verified$/m);
    expect(r.text).not.toMatch(/a person must confirm each one/);
    expect(r.text).toMatch(/^status: verified\nverified_by: \[alice\]\nverified_by_tests: true$/m);
  });

  it("does not mark a pack verified by tests when a person confirmed every tool", () => {
    const r = applyDecision(pack, { get_x: "ok", make_x: "ok", drop_x: "ok" }, "alice");
    expect(r.verified).toBe(true);
    expect(r.text).not.toMatch(/verified_by_tests/);
  });

  it("does not repeat verified_by_tests when the pack already has it", () => {
    const tested = pack
      .replace("status: checked", "status: checked\nverified_by_tests: true")
      .replace(
        'drop_x: { class: destructive, notes: "Drops an x.", source: assisted }',
        "drop_x: { class: destructive, source: tested }",
      );
    const r = applyDecision(tested, { get_x: "ok", make_x: "ok" }, "alice");
    expect(r.text.match(/verified_by_tests/g)).toHaveLength(1);
  });

  it("adds a second reviewer without repeating the first, and skips unknown tools and bad classes", () => {
    const once = applyDecision(pack, { get_x: "ok" }, "alice").text;
    const r = applyDecision(once, { make_x: "ok", nope: "ok" }, "bob");
    expect(r.text).toMatch(/^verified_by: \[alice, bob\]$/m);
    expect(r.unknown).toEqual(["nope"]);
    expect(() => applyDecision(pack, { get_x: "admin" }, "alice")).toThrow(/class/);
  });
});
