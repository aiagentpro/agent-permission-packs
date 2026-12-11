// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 The agent-permission-packs Authors

import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { buildAll } from "../../../src/compilers/compile.js";
import { COMPILERS } from "../../../src/compilers/index.js";
import type { Pack } from "../../../src/core/model.js";
import { loadTargets } from "../../../src/core/targets.js";
import { loadPackFile } from "../../../src/core/validate.js";
import { entry, fixtureRepo, makePack, repoRoot } from "./__fixtures__/packs.js";
import { loadSiteConfig } from "./config.js";
import { renderPackReadme, sourceNote } from "./pack-readme.js";
import { buildPackReadmes } from "./readmes.js";
import { buildPackView } from "./view.js";

const cfg = loadSiteConfig(repoRoot);
const targets = loadTargets(join(repoRoot, "targets.yaml"));
const fixture = (id: string): Pack =>
  loadPackFile(join(repoRoot, "src", "compilers", "__fixtures__", id, "pack.yaml")).pack as Pack;
const render = (p: Pack) => renderPackReadme(buildPackView(entry(p), targets), cfg);

describe("pack README", () => {
  const verified = render(fixture("fixture"));
  const draft = render(fixture("draft"));

  it("matches the snapshot for a verified pack", () => {
    expect(verified).toMatchSnapshot();
  });

  it("matches the snapshot for a draft pack", () => {
    expect(draft).toMatchSnapshot();
  });

  it("opens a draft with a warning banner, and a verified pack without one", () => {
    expect(draft.split("\n").slice(0, 6).join("\n")).toContain("> [!WARNING]");
    expect(draft).toContain("**Draft: not verified by a person.**");
    expect(verified).not.toContain("[!WARNING]");
  });

  it("flags tools that came in through drift on a verified pack", () => {
    const p = makePack("svc", "verified", {
      get: { class: "read", source: "human" },
      new_tool: { class: "destructive", source: "drift" },
    });
    const md = render(p);
    expect(md).toContain("> **Needs review.** The server added a tool since");
    expect(md).toContain("`new_tool`");
  });

  it("collapses every agent target and holds the add command and raw snippet per profile", () => {
    const view = buildPackView(entry(fixture("fixture")), targets);
    for (const t of view.targets.filter((x) => x.kind === "agent")) {
      expect(verified).toContain(`<summary><b>${t.name}</b>`);
      for (const p of t.profiles) {
        expect(verified).toContain(`#### ${t.name}, ${p.profile}`);
        expect(verified).toContain(
          `npx agent-permission-packs add fixture --profile ${p.profile} --target ${t.id}\n`,
        );
        expect(verified).toContain(p.content.trimEnd());
      }
    }
    expect((verified.match(/<details>/g) ?? []).length).toBe(view.targets.length);
  });

  it("asks for --allow-draft in every add command of a draft", () => {
    const commands = draft.split("\n").filter((l) => l.startsWith("npx "));
    expect(commands.length).toBeGreaterThan(0);
    for (const c of commands) expect(c).toMatch(/--allow-draft$/);
  });

  it("links Cedar and Rego files and says how to query them", () => {
    expect(verified).toContain("[`out/fixture.cedar`](./out/fixture.cedar)");
    expect(verified).toContain('resource `McpServer::"fixture"`');
    expect(verified).toContain("[`out/fixture.rego`](./out/fixture.rego)");
    expect(verified).toContain("Query `data.agent_permissions.fixture.decision`");
    expect(verified).toContain('Input: `{"profile":');
  });

  it("has a tool table with class and per-profile decisions, and labels constraints", () => {
    expect(verified).toContain("| `delete_item` | destructive | deny | deny | ask |  |");
    expect(verified).toContain(
      "| `push_changes` | `branch` | not in main, master, release/* | needs a gateway | Cedar, OPA / Rego, Docker AI Governance, ToolHive |",
    );
    expect(draft).toContain("_Classed from the server's tool annotations; not yet reviewed._");
  });

  it("says a tool was confirmed by a behaviour test, not that it waits for review", () => {
    expect(sourceNote("tested")).toBe(
      "_Confirmed by a behaviour test on the real server (see behaviour.yaml)._",
    );
    expect(sourceNote("human")).toBe("");
  });

  it("lists each target's known limits from targets.yaml", () => {
    for (const spec of Object.values(targets)) {
      for (const l of spec.limits ?? []) expect(verified).toContain(`- ${l.note}`);
      for (const n of (spec.notes as string[] | undefined) ?? [])
        expect(verified).toContain(`- ${n}`);
    }
  });

  it("states the CC0 licence, shows the badge only when verified, and ends with KeyValet", () => {
    for (const md of [verified, draft]) {
      expect(md).toContain("[CC0 1.0](../../LICENSE)");
      const last = md.trimEnd().split("\n").slice(-3).join("\n");
      expect(last).toContain("## Central enforcement");
      expect(last).toContain("KeyValet (coming soon)");
      expect(md).not.toMatch(/keyvalet\.[a-z]/i);
    }
    expect(verified).toContain("## Badge for server authors");
    expect(verified).toContain(
      `(https://img.shields.io/endpoint?url=${encodeURIComponent(`${cfg.site_url}/badges/fixture.json`)})`,
    );
    expect(draft).not.toContain("Badge for server authors");
  });
});

describe("pack README build", () => {
  it("writes README.md next to pack.yaml, and check mode reports it stale after a pack change", () => {
    const root = fixtureRepo();
    buildAll(root, COMPILERS);
    const written = buildPackReadmes(root).written;
    expect(written).toEqual([
      join(root, "packs/mcp/fixture/README.md"),
      join(root, "packs/mcp/draft/README.md"),
    ]);
    expect(buildPackReadmes(root, true).stale).toEqual([]);
    // READMEs live outside out/, so the compile check does not flag them.
    expect(buildAll(root, COMPILERS, true).stale).toEqual([]);

    const packFile = join(root, "packs/mcp/draft/pack.yaml");
    writeFileSync(
      packFile,
      readFileSync(packFile, "utf8").replace(
        "make_thing: { class: write",
        "make_thing: { class: destructive",
      ),
    );
    expect(buildPackReadmes(root, true).stale).toEqual([join(root, "packs/mcp/draft/README.md")]);
  });

  it("the committed pack READMEs are up to date", () => {
    expect(buildPackReadmes(repoRoot, true).stale).toEqual([]);
  });
});
