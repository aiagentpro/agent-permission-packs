// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 The agent-permission-packs Authors

import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { entry, fixtureRepo, makePack, repoRoot, seedOf } from "./__fixtures__/packs.js";
import { coverage, loadSeed, matchSeed, sortCatalog } from "./catalog.js";
import { loadSiteConfig } from "./config.js";
import { replaceRegion } from "./markdown.js";
import { buildRootReadme } from "./readmes.js";
import { renderCoverage, renderPackTable } from "./root-readme.js";
import { abbreviateJson, addCommand } from "./snippet.js";

const cfg = loadSiteConfig(repoRoot);

describe("README regions", () => {
  it("rewrites only the text between the markers", () => {
    const doc = "intro\n<!-- packs:start -->\nold\n<!-- packs:end -->\noutro\n";
    const r = replaceRegion(doc, "packs", "new");
    expect(r.text).toBe("intro\n<!-- packs:start -->\nnew\n<!-- packs:end -->\noutro\n");
    expect(r.changed).toBe(true);
    expect(replaceRegion(r.text, "packs", "new").changed).toBe(false);
  });

  it("fails loudly when a region is missing", () => {
    expect(() => replaceRegion("no markers", "packs", "x")).toThrow(/packs:start/);
  });
});

describe("pack table", () => {
  it("lists verified packs first, then drafts by seed rank, then unranked drafts by name", () => {
    const seed = seedOf([
      { id: "zeta", rank: 1 },
      { id: "beta", rank: 2 },
      { id: "vee", rank: 9 },
    ]);
    const packs = [
      makePack("alpha", "draft"),
      makePack("beta", "draft"),
      makePack("gamma", "draft"),
      makePack("vee", "verified"),
      makePack("zeta", "draft"),
    ];
    const order = sortCatalog(packs.map((p) => entry(p, seed))).map((e) => e.pack.id);
    expect(order).toEqual(["vee", "zeta", "beta", "alpha", "gamma"]);
  });

  it("sorts drafts alphabetically when there is no seed list", () => {
    const order = sortCatalog(
      [makePack("b", "draft"), makePack("a", "draft"), makePack("c", "verified")].map((p) =>
        entry(p),
      ),
    ).map((e) => e.pack.id);
    expect(order).toEqual(["c", "a", "b"]);
  });

  it("labels a pack with drift tools as needs review and counts destructive and privilege tools", () => {
    const p = makePack("svc", "verified", {
      get: { class: "read" },
      drop: { class: "destructive" },
      wipe: { class: "destructive", source: "drift" },
      grant: { class: "privilege" },
    });
    const md = renderPackTable([entry(p)], cfg);
    expect(md).toContain(
      "| [Svc](./packs/mcp/svc/README.md) | needs review | 4 | 2 | 1 | [out/](./packs/mcp/svc/out/) |",
    );
  });

  it("shows every verified pack and caps drafts, pointing at the site for the rest", () => {
    const verified = Array.from({ length: 3 }, (_, i) => makePack(`v${i}`, "verified"));
    const drafts = Array.from({ length: 40 }, (_, i) =>
      makePack(`d${String(i).padStart(2, "0")}`, "draft"),
    );
    const small = { ...cfg, readme: { ...cfg.readme, max_drafts: 5 } };
    const md = renderPackTable(sortCatalog([...verified, ...drafts].map((p) => entry(p))), small);
    const rows = md.split("\n").filter((l) => l.startsWith("| ["));
    expect(rows).toHaveLength(8);
    expect(rows.filter((r) => r.includes("| verified |"))).toHaveLength(3);
    expect(md).toContain(`[See the site for all 43 packs](${cfg.site_url}/)`);
    expect(md).toContain("top 5 of 40 drafts");
  });

  it("has no site line when every pack fits", () => {
    const md = renderPackTable([entry(makePack("one", "draft"))], cfg);
    expect(md).not.toContain("See the site");
  });
});

describe("coverage line", () => {
  const packs = [makePack("a", "verified"), makePack("b", "draft"), makePack("c", "verified")];

  it("is the install share of servers with a verified pack, with the scan date", () => {
    const seed = seedOf([
      { id: "a", rank: 1, installs: 50 },
      { id: "b", rank: 2, installs: 30 },
      { id: "c", rank: 3, installs: 10 },
      { id: "nopack", rank: 4, installs: 10 },
    ]);
    const cov = coverage(
      packs.map((p) => entry(p, seed)),
      seed,
    );
    expect(cov).toEqual({ percent: 60, checkedPercent: 60, date: "2026-12-01" });
    expect(renderCoverage(cov)).toContain(
      "**Verified packs cover 60% of servers in public MCP configs** (install scan of 2026-12-01).",
    );
  });

  it("also counts AI-checked packs, and says how much of that a person verified", () => {
    const seed = seedOf([
      { id: "v", rank: 1, installs: 20 },
      { id: "c", rank: 2, installs: 60 },
      { id: "d", rank: 3, installs: 20 },
    ]);
    const cov = coverage(
      [
        makePack("v", "verified"),
        makePack("c", "checked", undefined, { checked_against: "c 1.0.0 source" }),
        makePack("d", "draft"),
      ].map((p) => entry(p, seed)),
      seed,
    );
    expect(cov).toEqual({ percent: 20, checkedPercent: 80, date: "2026-12-01" });
    expect(renderCoverage(cov)).toContain(
      "**Packs checked against the server's source cover 80% of servers in public MCP configs** (install scan of 2026-12-01); 20% are also verified by a person.",
    );
  });

  it("sorts verified, then AI-checked, then drafts, and counts each in the pack table", () => {
    const entries = sortCatalog(
      [
        makePack("d", "draft"),
        makePack("c", "checked", undefined, { checked_against: "c 1.0.0 source" }),
        makePack("v", "verified"),
      ].map((p) => entry(p)),
    );
    expect(entries.map((e) => e.pack.id)).toEqual(["v", "c", "d"]);
    const t = renderPackTable(entries, loadSiteConfig(repoRoot));
    expect(t).toContain("3 packs: 1 verified, 1 AI-checked, 1 draft.");
    expect(t).toContain("| AI-checked |");
    expect(addCommand(entries[1]?.pack as never, "read-only", "claude-code")).not.toContain(
      "--allow-draft",
    );
  });

  it("is omitted without a seed list or without install data", () => {
    expect(coverage(packs.map((p) => entry(p)))).toBeUndefined();
    const noInstalls = seedOf([{ id: "a", rank: 1 }]);
    expect(coverage([entry(packs[0] as never, noInstalls)], noInstalls)).toBeUndefined();
    expect(renderCoverage(undefined)).not.toContain("cover");
    expect(loadSeed(join(repoRoot, "does-not-exist.yaml"))).toBeUndefined();
  });

  it("matches a seed server by package, by repository, or by id", () => {
    const seed = {
      servers: [
        { rank: 1, name: "io.github.acme/thing", repo: "https://github.com/acme/thing" },
        { rank: 2, name: "io.example/pkg", distributions: { npm: "@example/pkg-mcp" } },
        { rank: 3, name: "io.example/plain" },
      ],
    };
    const byRepo = makePack("x", "draft", undefined, {
      homepage: "https://github.com/Acme/thing.git",
    });
    expect(matchSeed(byRepo, seed)?.rank).toBe(1);
    expect(matchSeed(makePack("pkg", "draft"), seed)?.rank).toBe(2);
    expect(matchSeed(makePack("plain", "draft"), seed)?.rank).toBe(3);
    expect(matchSeed(makePack("other", "draft"), seed)).toBeUndefined();
  });
});

describe("snippets", () => {
  it("shortens long arrays and says how many items were left out", () => {
    const r = abbreviateJson(JSON.stringify({ a: { allow: ["1", "2", "3", "4"], deny: [] } }), 2);
    expect(r.omitted).toBe(2);
    expect(r.text).toContain('"1",\n      "2",\n      // ... 2 more\n');
  });

  it("adds --allow-draft only for packs nobody has verified", () => {
    expect(addCommand(makePack("v", "verified"), "standard", "codex")).toBe(
      "npx agent-permission-packs add v --profile standard --target codex",
    );
    expect(addCommand(makePack("d", "draft"), "full", "claude-code")).toMatch(/--allow-draft$/);
  });
});

describe("root README generator", () => {
  it("fills every region and keeps the hand-written text (snapshot)", () => {
    const root = fixtureRepo();
    expect(buildRootReadme(root).written).toHaveLength(1);
    const text = readFileSync(join(root, "README.md"), "utf8");
    expect(text.startsWith("# Title\n\nHand-written intro.\n")).toBe(true);
    expect(text.endsWith("\nHand-written footer.\n")).toBe(true);
    expect(text).not.toContain("old table");
    expect(text).toMatchSnapshot();
  });

  it("adds the coverage line once seed/servers.yaml has install data", () => {
    const root = fixtureRepo();
    writeFileSync(
      join(root, "seed-servers.yaml"),
      "generated: 2026-12-02\nservers:\n  - { rank: 1, name: io.example/fixture, distributions: { npm: '@example/fixture-mcp' }, signals: { installs: 3 } }\n  - { rank: 2, name: io.example/other, signals: { installs: 1 } }\n",
    );
    const site = join(root, "config", "site.yaml");
    writeFileSync(
      site,
      readFileSync(site, "utf8").replace(
        "seed_file: seed/servers.yaml",
        "seed_file: seed-servers.yaml",
      ),
    );
    buildRootReadme(root);
    expect(readFileSync(join(root, "README.md"), "utf8")).toContain(
      "Verified packs cover 75% of servers in public MCP configs** (install scan of 2026-12-02)",
    );
  });

  it("reports a stale README in check mode without writing", () => {
    const root = fixtureRepo();
    const before = readFileSync(join(root, "README.md"), "utf8");
    const r = buildRootReadme(root, true);
    expect(r.stale).toEqual([join(root, "README.md")]);
    expect(readFileSync(join(root, "README.md"), "utf8")).toBe(before);
    buildRootReadme(root);
    expect(buildRootReadme(root, true).stale).toEqual([]);
  });

  it("the committed README is up to date", () => {
    expect(buildRootReadme(repoRoot, true).stale).toEqual([]);
  });
});
