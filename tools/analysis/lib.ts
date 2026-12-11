// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 The agent-permission-packs Authors

import type { Pack, RiskClass } from "../../src/core/model.js";
import { actionsOf } from "../../src/core/model.js";

export interface ServerStats {
  id: string;
  rank: number;
  tools: number;
  classes: Record<RiskClass, number>;
  /** Tools whose class came from the server's own annotations. */
  annotated: number;
  readOnlyHinted: number;
  dangerous: boolean;
  privilegeTools: string[];
  /** Repositories in the install sample that configure this server. */
  installs: number;
  verified: boolean;
  /** Still an automatic draft: its sources show where each class came from. */
  draft: boolean;
}

const empty = (): Record<RiskClass, number> => ({
  read: 0,
  write: 0,
  destructive: 0,
  privilege: 0,
  egress: 0,
});

/**
 * One row per pack: several seed entries (a package and its hosted URL, say) can resolve to the
 * same pack. The pack keeps its best rank and the installs of all its entries.
 */
export const onePerPack = (rows: ServerStats[]): ServerStats[] => {
  const by = new Map<string, ServerStats>();
  for (const r of rows) {
    const seen = by.get(r.id);
    by.set(
      r.id,
      seen
        ? { ...seen, rank: Math.min(seen.rank, r.rank), installs: seen.installs + r.installs }
        : r,
    );
  }
  return [...by.values()];
};

export const statsFor = (pack: Pack, rank: number, installs = 0): ServerStats => {
  const classes = empty();
  let annotated = 0;
  let readOnly = 0;
  const privilegeTools: string[] = [];
  for (const [name, a] of Object.entries(actionsOf(pack))) {
    classes[a.class]++;
    if (a.source === "annotation" || a.source === "tools-json") annotated++;
    if (a.class === "read" && (a.source === "annotation" || a.source === "tools-json")) readOnly++;
    if (a.class === "privilege") privilegeTools.push(name);
  }
  return {
    id: pack.id,
    rank,
    tools: Object.keys(actionsOf(pack)).length,
    classes,
    annotated,
    readOnlyHinted: readOnly,
    dangerous: classes.destructive + classes.privilege > 0,
    privilegeTools,
    installs,
    verified: pack.status === "verified",
    draft: pack.status === "draft",
  };
};

export interface Finding {
  servers: number;
  dangerousShare: number;
  /** Dangerous, and no built-in read-only mode or opt-in flag found in the server's docs. */
  noSafeDefaultShare: number;
  safeDefaultServers: number;
  /** Share of installs in the config sample that verified packs cover. */
  verifiedInstallCoverage: number;
  privilegeShare: number;
  annotatedToolShare: number;
  readOnlyHintShare: number;
  tools: number;
  failedToStart: number;
  topPrivilegeTools: [string, number][];
}

const pct = (n: number, d: number) => (d ? Math.round((1000 * n) / d) / 10 : 0);

export const summarise = (
  s: ServerStats[],
  failedToStart: number,
  opts: { safeDefaults?: Set<string> } = {},
): Finding => {
  const safe = opts.safeDefaults ?? new Set<string>();
  const allInstalls = s.reduce((n, x) => n + x.installs, 0);
  const tools = s.reduce((n, x) => n + x.tools, 0);
  const drafts = s.filter((x) => x.draft);
  const draftTools = drafts.reduce((n, x) => n + x.tools, 0);
  const words = new Map<string, number>();
  for (const x of s) for (const t of x.privilegeTools) words.set(t, (words.get(t) ?? 0) + 1);
  return {
    servers: s.length,
    dangerousShare: pct(s.filter((x) => x.dangerous).length, s.length),
    noSafeDefaultShare: pct(s.filter((x) => x.dangerous && !safe.has(x.id)).length, s.length),
    safeDefaultServers: s.filter((x) => x.dangerous && safe.has(x.id)).length,
    verifiedInstallCoverage: pct(
      s.filter((x) => x.verified).reduce((n, x) => n + x.installs, 0),
      allInstalls,
    ),
    privilegeShare: pct(s.filter((x) => x.classes.privilege > 0).length, s.length),
    // Checked and verified packs replaced each tool's source, so only drafts still show which
    // classes came from the server's annotations.
    annotatedToolShare: pct(
      drafts.reduce((n, x) => n + x.annotated, 0),
      draftTools,
    ),
    readOnlyHintShare: pct(
      drafts.reduce((n, x) => n + x.readOnlyHinted, 0),
      draftTools,
    ),
    tools,
    failedToStart,
    topPrivilegeTools: [...words]
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .slice(0, 10),
  };
};

/** A reproducible sample: a seeded shuffle, so everyone rerunning the analysis checks the same servers. */
export const sample = <T>(items: T[], n: number, seed: number): T[] => {
  let x = seed >>> 0;
  const rnd = () => {
    x = (x * 1664525 + 1013904223) >>> 0;
    return x / 2 ** 32;
  };
  const a = [...items];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    [a[i], a[j]] = [a[j] as T, a[i] as T];
  }
  return a.slice(0, n);
};

export interface Review {
  id: string;
  tool: string;
  auto: RiskClass;
  human: RiskClass;
}

const SEV: Record<RiskClass, number> = {
  read: 0,
  write: 1,
  egress: 2,
  destructive: 3,
  privilege: 4,
};

/** Agreement between automatic and hand-checked classes, and the direction of the mistakes. */
/**
 * A pack's first automatic draft against the classes behaviour tests confirmed on the real server:
 * one row per tool that is source: tested now and was in the draft. The test result plays the part
 * of the person in the hand check.
 */
export const draftVsTested = (
  id: string,
  draft: Record<string, RiskClass>,
  verified: Pack,
): Review[] =>
  Object.entries(actionsOf(verified))
    .filter(([tool, a]) => a.source === "tested" && draft[tool])
    .map(([tool, a]) => ({ id, tool, auto: draft[tool] as RiskClass, human: a.class }));

export const agreement = (rows: Review[]) => {
  const agree = rows.filter((r) => r.auto === r.human).length;
  const tooStrict = rows.filter((r) => SEV[r.auto] > SEV[r.human]).length;
  const tooLoose = rows.filter((r) => SEV[r.auto] < SEV[r.human]).length;
  return { tools: rows.length, agreement: pct(agree, rows.length), tooStrict, tooLoose };
};

/** A plain horizontal bar chart as SVG, readable without a charting library. */
export const barChart = (title: string, bars: [string, number][], unit = "%"): string => {
  const w = 640;
  const rowH = 28;
  const h = 48 + bars.length * rowH;
  const max = Math.max(1, ...bars.map(([, v]) => v));
  const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;");
  const rows = bars
    .map(([label, v], i) => {
      const y = 40 + i * rowH;
      const bw = Math.round((v / max) * 360);
      return `<text x="8" y="${y + 17}" font-size="13">${esc(label)}</text><rect x="240" y="${y + 4}" width="${bw}" height="18" fill="#3b5bdb"/><text x="${248 + bw}" y="${y + 17}" font-size="13">${v}${unit}</text>`;
    })
    .join("");
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" font-family="system-ui, sans-serif"><rect width="100%" height="100%" fill="#fff"/><text x="8" y="24" font-size="16" font-weight="600">${esc(title)}</text>${rows}</svg>\n`;
};
