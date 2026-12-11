// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 The agent-permission-packs Authors

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";

interface Step {
  run?: string;
  env?: Record<string, string>;
  with?: Record<string, unknown>;
}
interface Job {
  environment?: string;
  permissions?: Record<string, string>;
  steps: Step[];
}

const text = readFileSync(
  new URL("../../../.github/workflows/release.yml", import.meta.url),
  "utf8",
);
const publish = (parse(text) as { jobs: Record<string, Job> }).jobs.publish as Job;
const script = publish.steps.map((s) => s.run ?? "").join("\n");

describe("release workflow publishes with npm trusted publishing", () => {
  it("uses the GitHub OIDC token, not a stored npm token", () => {
    expect(text).not.toMatch(/NPM_TOKEN|NODE_AUTH_TOKEN/);
    expect(publish.permissions?.["id-token"]).toBe("write");
    expect(publish.environment).toBe("npm");
  });

  it("installs an npm that supports trusted publishing (11.5.1 or later)", () => {
    const m = /npm install -g npm@(\d+)\.(\d+)\.(\d+)/.exec(script);
    expect(m).not.toBeNull();
    const [maj, min, pat] = (m as RegExpExecArray).slice(1).map(Number) as [number, number, number];
    expect(maj > 11 || (maj === 11 && (min > 5 || (min === 5 && pat >= 1)))).toBe(true);
  });

  it("skips a version that is already on npm, so a first manual publish does not fail the tag", () => {
    expect(script).toMatch(/npm view "agent-permission-packs@\$v" version/);
    expect(script.indexOf("npm view")).toBeLessThan(script.lastIndexOf("npm publish --provenance"));
  });
});
