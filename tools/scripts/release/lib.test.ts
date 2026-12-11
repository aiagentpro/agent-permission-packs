// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 The agent-permission-packs Authors

import { describe, expect, it } from "vitest";
import type { Pack } from "../../../src/core/model.js";
import { checkRelease, isPrerelease, packChanges, releaseNotes } from "./lib.js";

const changelog = "# Changelog\n\n## [1.0.0] - 2027-01-12\n";

describe("release gate", () => {
  it("passes a matching version with a changelog section", () => {
    expect(
      checkRelease({ tag: "v1.0.0", packageVersion: "1.0.0", changelog, driftReports: [] }),
    ).toEqual([]);
  });
  it("fails when the version does not match the tag", () => {
    expect(
      checkRelease({ tag: "v1.0.1", packageVersion: "1.0.0", changelog, driftReports: [] }).join(),
    ).toMatch(/does not match/);
  });
  it("fails without a changelog section, and on open drift", () => {
    const p = checkRelease({
      tag: "v1.0.0",
      packageVersion: "1.0.0",
      changelog: "# Changelog\n",
      driftReports: ["github.json"],
    });
    expect(p).toHaveLength(2);
  });
  it("treats pre-release tags as dry runs that accept the base version", () => {
    expect(isPrerelease("v1.0.0-rc.1")).toBe(true);
    expect(isPrerelease("v1.0.0")).toBe(false);
    expect(
      checkRelease({
        tag: "v1.0.0-rc.1",
        packageVersion: "1.0.0",
        changelog: "",
        driftReports: [],
      }),
    ).toEqual([]);
  });
  it("rejects malformed tags", () => {
    expect(
      checkRelease({
        tag: "release-1",
        packageVersion: "1.0.0",
        changelog,
        driftReports: [],
      }).join(),
    ).toMatch(/not vX\.Y\.Z/);
  });
});

describe("release notes", () => {
  const pack = (
    id: string,
    status: "draft" | "verified",
    cls: "read" | "write" = "read",
  ): Pack => ({
    id,
    kind: "mcp",
    server: { distributions: [{ type: "remote", url: "https://x.example/mcp" }] },
    status,
    tools: { t: { class: cls } },
  });
  it("lists newly verified, new and changed packs", () => {
    const before = new Map([
      ["a", pack("a", "draft")],
      ["b", pack("b", "verified")],
    ]);
    const after = new Map([
      ["a", pack("a", "verified")],
      ["b", pack("b", "verified", "write")],
      ["c", pack("c", "draft")],
    ]);
    const c = packChanges(before, after);
    expect(c).toEqual({ added: ["c"], verified: ["a"], changed: ["b"] });
    const notes = releaseNotes("v1.1.0", c, 2, 3);
    expect(notes).toMatch(/### Newly verified\n\n- `a`/);
    expect(notes).toMatch(/2 verified packs, 3 packs in total/);
  });
});
