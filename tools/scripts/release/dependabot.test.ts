// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 The agent-permission-packs Authors

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";

interface Update {
  "package-ecosystem": string;
  "target-branch"?: string;
  ignore?: { "dependency-name": string; "update-types"?: string[]; versions?: string[] }[];
}

const config = parse(
  readFileSync(new URL("../../../.github/dependabot.yml", import.meta.url), "utf8"),
) as { updates: Update[] };

describe("dependabot", () => {
  it("sends every update to dev, never straight to main", () => {
    expect(config.updates.length).toBeGreaterThan(0);
    for (const u of config.updates) expect(u["target-branch"]).toBe("dev");
  });

  it("keeps @types/node on the lowest supported Node major", () => {
    const npm = config.updates.find((u) => u["package-ecosystem"] === "npm");
    const rule = npm?.ignore?.find((i) => i["dependency-name"] === "@types/node");
    expect(rule?.["update-types"]).toContain("version-update:semver-major");
  });

  it("skips vitest releases that need a newer Node than package.json supports", () => {
    // vitest 5 needs Node 22.12 or later; package.json and CI support Node 20.
    const npm = config.updates.find((u) => u["package-ecosystem"] === "npm");
    const rule = npm?.ignore?.find((i) => i["dependency-name"] === "vitest");
    expect(rule?.versions).toContain(">=5");
  });
});
