// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 The agent-permission-packs Authors

import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Action, Pack } from "../../../../src/core/model.js";
import { type CatalogEntry, type SeedList, entryFor } from "../catalog.js";

export const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "..");

/** A small MCP pack with the given tools (default: one read tool). */
export const makePack = (
  id: string,
  status: Pack["status"],
  tools: Record<string, Action> = { get_thing: { class: "read" } },
  extra: Partial<Pack> = {},
): Pack => ({
  id,
  kind: "mcp",
  name: id[0]?.toUpperCase() + id.slice(1),
  server: { distributions: [{ type: "npm", package: `@example/${id}-mcp` }] },
  status,
  ...(status === "verified" ? { verified_by: ["octocat"] } : {}),
  tools,
  ...extra,
});

export const entry = (pack: Pack, seed?: SeedList): CatalogEntry =>
  entryFor(pack, `packs/mcp/${pack.id}`, seed);

export const seedOf = (
  servers: { id: string; rank: number; installs?: number }[],
  generated = "2026-12-01",
): SeedList => ({
  generated,
  servers: servers.map((s) => ({
    rank: s.rank,
    name: `io.example/${s.id}`,
    distributions: { npm: `@example/${s.id}-mcp` },
    signals: s.installs === undefined ? {} : { installs: s.installs },
  })),
});

/**
 * A throwaway repo root holding the real config/, targets.yaml and schema/, the compiler
 * fixture packs (one verified, one draft) and a README with the generated regions.
 */
export const fixtureRepo = (readme?: string): string => {
  const root = mkdtempSync(join(tmpdir(), "aap-gen-"));
  for (const p of [
    "config",
    "schema",
    "targets.yaml",
    "site/assets",
    ".github/contributors.json",
  ]) {
    if (existsSync(join(repoRoot, p)))
      cpSync(join(repoRoot, p), join(root, p), { recursive: true });
  }
  const site = join(root, "config", "site.yaml");
  writeFileSync(site, readFileSync(site, "utf8").replace("pack: github", "pack: fixture"));
  for (const id of ["fixture", "draft"]) {
    const dir = join(root, "packs", "mcp", id);
    mkdirSync(dir, { recursive: true });
    cpSync(
      join(repoRoot, "src", "compilers", "__fixtures__", id, "pack.yaml"),
      join(dir, "pack.yaml"),
    );
    writeFileSync(join(dir, "tests.yaml"), "cases: []\n");
  }
  writeFileSync(
    join(root, "README.md"),
    readme ??
      "# Title\n\nHand-written intro.\n\n<!-- quickstart:start -->\n<!-- quickstart:end -->\n\n<!-- coverage:start -->\n<!-- coverage:end -->\n\n## Packs\n\n<!-- packs:start -->\nold table\n<!-- packs:end -->\n\nHand-written footer.\n",
  );
  return root;
};
