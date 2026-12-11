// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 The agent-permission-packs Authors

// The pack catalogue that the READMEs and the site are generated from.
import { existsSync, readFileSync } from "node:fs";
import { relative, sep } from "node:path";
import { parse as parseYaml } from "yaml";
import { type Pack, RISK_CLASSES, type RiskClass, actionsOf } from "../../../src/core/model.js";
import { listPackDirs, loadPackDir } from "../../../src/core/packs.js";
import { formatIssue } from "../../../src/core/validate.js";

/**
 * verified, checked and draft come from pack.yaml; needs-review means a tool came in through drift.
 * checked: every class checked against the server's source with AI assistance, not yet confirmed by a person.
 */
export type PackStatus = "verified" | "checked" | "draft" | "needs-review";

export const STATUS_LABEL: Record<PackStatus, string> = {
  verified: "verified",
  checked: "AI-checked",
  draft: "draft",
  "needs-review": "needs review",
};

/** One server in tools/seed/servers.yaml (tools/scripts/seed). Only the fields used here. */
export interface SeedServer {
  rank: number;
  name: string;
  title?: string;
  repo?: string;
  distributions?: { npm?: string; pypi?: string; docker?: string; remote?: string[] };
  signals?: { installs?: number };
}

export interface SeedList {
  generated?: string;
  servers: SeedServer[];
}

export interface CatalogEntry {
  pack: Pack;
  /** Pack folder relative to the repo root, with forward slashes (packs/mcp/<id>). */
  dir: string;
  status: PackStatus;
  name: string;
  tools: number;
  counts: Record<RiskClass, number>;
  /** Tools that arrived through drift and await review. */
  drift: string[];
  /** Rank in the seed list, when the pack matches a seed server. */
  rank?: number;
}

export const packStatus = (pack: Pack): PackStatus =>
  Object.values(actionsOf(pack)).some((a) => a.source === "drift") ? "needs-review" : pack.status;

export const classCounts = (pack: Pack): Record<RiskClass, number> => {
  const counts = Object.fromEntries(RISK_CLASSES.map((c) => [c, 0])) as Record<RiskClass, number>;
  for (const a of Object.values(actionsOf(pack))) counts[a.class]++;
  return counts;
};

/** True when the pack has any tool an agent should never run unsupervised. */
export const isRisky = (e: Pick<CatalogEntry, "counts">): boolean =>
  e.counts.destructive + e.counts.privilege > 0;

/** Read tools/seed/servers.yaml; undefined when the file does not exist or holds no servers. */
export const loadSeed = (path: string): SeedList | undefined => {
  if (!existsSync(path)) return undefined;
  const data = parseYaml(readFileSync(path, "utf8")) as Partial<SeedList> | null;
  if (!data || !Array.isArray(data.servers)) return undefined;
  return { generated: data.generated ? String(data.generated) : undefined, servers: data.servers };
};

const normRepo = (s: string): string =>
  s
    .toLowerCase()
    .replace(/^https?:\/\/(www\.)?github\.com\//, "")
    .replace(/\.git$/, "")
    .replace(/\/+$/, "");

const slug = (s: string): string =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");

/** The seed server a pack was drafted from: same package, image, remote URL or repo, else same id. */
export const matchSeed = (pack: Pack, seed: SeedList): SeedServer | undefined => {
  const repos = new Set<string>();
  if (pack.homepage) repos.add(normRepo(pack.homepage));
  for (const d of pack.server.distributions) if (d.repo) repos.add(normRepo(d.repo));
  const byDist = seed.servers.find((s) => {
    const sd = s.distributions ?? {};
    return pack.server.distributions.some(
      (d) =>
        (d.type === "npm" && d.package !== undefined && d.package === sd.npm) ||
        (d.type === "pypi" && d.package !== undefined && d.package === sd.pypi) ||
        (d.type === "docker" && d.image !== undefined && d.image === sd.docker) ||
        (d.type === "remote" && d.url !== undefined && (sd.remote ?? []).includes(d.url)),
    );
  });
  if (byDist) return byDist;
  const byRepo = seed.servers.find((s) => s.repo && repos.has(normRepo(s.repo)));
  if (byRepo) return byRepo;
  return seed.servers.find((s) => slug(s.name.split("/").pop() ?? s.name) === pack.id);
};

const byName = (a: CatalogEntry, b: CatalogEntry) =>
  a.name.localeCompare(b.name, "en") || a.pack.id.localeCompare(b.pack.id);

const GROUP: Record<CatalogEntry["pack"]["status"], number> = { verified: 0, checked: 1, draft: 2 };

/** Verified packs first, then AI-checked, then drafts; each group by seed rank, unranked after, by name. */
export const sortCatalog = (entries: CatalogEntry[]): CatalogEntry[] =>
  [...entries].sort((a, b) => {
    const ga = GROUP[a.pack.status];
    const gb = GROUP[b.pack.status];
    if (ga !== gb) return ga - gb;
    const ra = a.rank ?? Number.POSITIVE_INFINITY;
    const rb = b.rank ?? Number.POSITIVE_INFINITY;
    if (ra !== rb) return ra - rb;
    return byName(a, b);
  });

export const entryFor = (pack: Pack, dir: string, seed?: SeedList): CatalogEntry => {
  const actions = actionsOf(pack);
  return {
    pack,
    dir,
    status: packStatus(pack),
    name: pack.name ?? pack.id,
    tools: Object.keys(actions).length,
    counts: classCounts(pack),
    drift: Object.entries(actions)
      .filter(([, a]) => a.source === "drift")
      .map(([n]) => n)
      .sort(),
    rank: seed ? matchSeed(pack, seed)?.rank : undefined,
  };
};

/** Load every MCP pack under root/packs. Invalid packs are errors: the READMEs must not skip them. */
export const loadCatalog = (root: string, seed?: SeedList): CatalogEntry[] => {
  const entries: CatalogEntry[] = [];
  const errors: string[] = [];
  for (const dir of listPackDirs(root)) {
    const loaded = loadPackDir(dir);
    if (!loaded.pack) {
      errors.push(...loaded.issues.map(formatIssue));
      continue;
    }
    if (loaded.pack.kind !== "mcp") continue;
    entries.push(entryFor(loaded.pack, relative(root, dir).split(sep).join("/"), seed));
  }
  if (errors.length) throw new Error(`invalid packs:\n${errors.join("\n")}`);
  return sortCatalog(entries);
};

export interface Coverage {
  /** Share of installs covered by packs a person verified. */
  percent: number;
  /** Share covered by packs that are verified or AI-checked. */
  checkedPercent: number;
  date?: string;
}

/**
 * Share of installs in public MCP configs (seed signals.installs) that belong to servers
 * with a verified pack. Undefined when the seed list has no install data.
 */
export const coverage = (entries: CatalogEntry[], seed?: SeedList): Coverage | undefined => {
  if (!seed) return undefined;
  const withInstalls = seed.servers.filter(
    (s) => typeof s.signals?.installs === "number" && s.signals.installs >= 0,
  );
  const total = withInstalls.reduce((n, s) => n + (s.signals?.installs ?? 0), 0);
  if (total <= 0) return undefined;
  const share = (statuses: string[]) => {
    const names = new Set<string>();
    for (const e of entries) {
      if (!statuses.includes(e.pack.status)) continue;
      const s = matchSeed(e.pack, seed);
      if (s) names.add(s.name);
    }
    const covered = withInstalls
      .filter((s) => names.has(s.name))
      .reduce((n, s) => n + (s.signals?.installs ?? 0), 0);
    return Math.round((covered / total) * 100);
  };
  return {
    percent: share(["verified"]),
    checkedPercent: share(["verified", "checked"]),
    date: seed.generated,
  };
};
