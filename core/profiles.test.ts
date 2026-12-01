// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 The agent-permission-packs Authors

import { describe, expect, it } from "vitest";
import type { Pack, RiskClass } from "./model.js";
import { profileAdvice, profileSummary } from "./profiles.js";

const packOf = (classes: RiskClass[]): Pack => ({
  id: "demo",
  kind: "mcp",
  server: { distributions: [{ type: "remote", url: "https://mcp.demo.example/mcp" }] },
  status: "verified",
  tools: Object.fromEntries(classes.map((c, i) => [`t${i}`, { class: c }])),
});

describe("profile summary", () => {
  it("counts the tools each profile allows, asks about and denies", () => {
    const p = packOf(["read", "read", "write", "egress", "destructive", "privilege"]);
    expect(profileSummary(p, "read-only")).toEqual({ allow: 2, ask: 0, deny: 4, total: 6 });
    expect(profileSummary(p, "standard")).toEqual({ allow: 2, ask: 2, deny: 2, total: 6 });
    expect(profileSummary(p, "full")).toEqual({ allow: 3, ask: 3, deny: 0, total: 6 });
  });
});

describe("profile advice", () => {
  it("points to full when standard blocks most of the server", () => {
    const browser = packOf(["read", "write", "destructive", "destructive", "destructive"]);
    expect(profileAdvice(browser, "standard")).toMatch(/denies 3 of 5 tools.*--profile full/);
  });

  it("says nothing when standard leaves most of the server usable", () => {
    const p = packOf(["read", "read", "write", "destructive"]);
    expect(profileAdvice(p, "standard")).toBeUndefined();
  });

  it("says nothing for read-only or full, which the user picked on purpose", () => {
    const browser = packOf(["read", "destructive", "destructive"]);
    expect(profileAdvice(browser, "read-only")).toBeUndefined();
    expect(profileAdvice(browser, "full")).toBeUndefined();
  });
});
