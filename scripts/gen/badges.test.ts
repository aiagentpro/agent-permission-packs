// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 The awesome-agent-permissions Authors

import { existsSync, mkdtempSync, readFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { entry, fixtureRepo, makePack, repoRoot } from "./__fixtures__/packs.js";
import { badgeFor, badgeMarkdown } from "./badges.js";
import { loadSiteConfig } from "./config.js";
import { buildSite } from "./site.js";

const cfg = loadSiteConfig(repoRoot);

/** The shields.io endpoint schema: https://shields.io/badges/endpoint-badge */
const isEndpointBadge = (b: unknown): boolean => {
  if (!b || typeof b !== "object") return false;
  const o = b as Record<string, unknown>;
  const allowed = ["schemaVersion", "label", "message", "color"];
  return (
    o.schemaVersion === 1 &&
    typeof o.label === "string" &&
    typeof o.message === "string" &&
    o.message.length > 0 &&
    typeof o.color === "string" &&
    /^([0-9a-f]{3}|[0-9a-f]{6}|[a-z]+)$/i.test(o.color) &&
    Object.keys(o).every((k) => allowed.includes(k))
  );
};

describe("badge status mapping", () => {
  const drift = { new_tool: { class: "destructive" as const, source: "drift" as const } };

  it("verified packs are least-privilege ready", () => {
    expect(badgeFor(entry(makePack("a", "verified")), cfg)).toEqual({
      schemaVersion: 1,
      label: cfg.badges.label,
      message: "least-privilege ready",
      color: cfg.badges.verified.color,
    });
  });

  it("verified packs with drift pending need review", () => {
    const b = badgeFor(entry(makePack("a", "verified", { get: { class: "read" }, ...drift })), cfg);
    expect(b?.message).toBe("needs review");
    expect(b?.color).toBe(cfg.badges.needs_review.color);
  });

  it("drafts get no badge, with or without drift", () => {
    expect(badgeFor(entry(makePack("a", "draft")), cfg)).toBeUndefined();
    expect(badgeFor(entry(makePack("a", "draft", drift)), cfg)).toBeUndefined();
  });

  it("every badge the config can produce is a valid shields.io endpoint", () => {
    for (const p of [makePack("a", "verified"), makePack("b", "verified", drift)])
      expect(isEndpointBadge(badgeFor(entry(p), cfg))).toBe(true);
    expect(isEndpointBadge({ schemaVersion: 1, label: "x", message: "y", color: "#fff" })).toBe(
      false,
    );
  });

  it("the Markdown points shields.io at the badge JSON and links the pack page", () => {
    expect(badgeMarkdown("github", cfg)).toBe(
      `[![least-privilege ready](https://img.shields.io/endpoint?url=${encodeURIComponent(`${cfg.site_url}/badges/github.json`)})](${cfg.site_url}/packs/github/)`,
    );
  });
});

describe("badge endpoint on the site", () => {
  it("publishes /badges/<id>.json for verified packs only", () => {
    const root = fixtureRepo();
    const out = mkdtempSync(join(tmpdir(), "aap-badges-"));
    buildSite(root, out);
    expect(readdirSync(join(out, "badges"))).toEqual(["fixture.json"]);
    const badge = JSON.parse(readFileSync(join(out, "badges", "fixture.json"), "utf8"));
    expect(isEndpointBadge(badge)).toBe(true);
    expect(badge.message).toBe("least-privilege ready");
    expect(existsSync(join(out, "badges", "draft.json"))).toBe(false);
    const page = readFileSync(join(out, "packs", "fixture", "index.html"), "utf8");
    expect(page).toContain('id="badge-md"');
    expect(readFileSync(join(out, "packs", "draft", "index.html"), "utf8")).not.toContain(
      'id="badge-md"',
    );
  });
});
