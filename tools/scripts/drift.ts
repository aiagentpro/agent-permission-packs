// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 The agent-permission-packs Authors

// Install the newest server version in each pack's range, list its tools and record drift.
// Usage: tsx tools/scripts/drift.ts [--pack <id>] [--all] [--out drift-results.json]
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import semver from "semver";
import { parse as parseYaml } from "yaml";
import { loadDraftConfig } from "../../src/core/draft/build.js";
import { listToolsHttp } from "../../src/core/draft/mcp-client.js";
import { clientOptions, listInSandbox } from "../../src/core/draft/run.js";
import { type DriftResult, applyDrift, diffTools, newestInRange } from "../../src/core/drift.js";
import type { Distribution } from "../../src/core/model.js";
import { listPackDirs, loadPackDir } from "../../src/core/packs.js";

interface DriftConfig {
  drafts_weekday: number;
  allowed_hosts: string[];
  user_agent: string;
  request_timeout_seconds: number;
}
const cfg = parseYaml(readFileSync("config/drift.yaml", "utf8")) as DriftConfig;
const draftCfg = loadDraftConfig();
const { values } = parseArgs({
  options: {
    pack: { type: "string" },
    all: { type: "boolean", default: false },
    out: { type: "string" },
  },
});

const get = async (url: string, headers: Record<string, string> = {}) => {
  const u = new URL(url);
  if (u.protocol !== "https:" || !cfg.allowed_hosts.includes(u.hostname))
    throw new Error(`refusing ${url}`);
  const res = await fetch(u, {
    headers: { "user-agent": cfg.user_agent, ...headers },
    redirect: "error",
    signal: AbortSignal.timeout(cfg.request_timeout_seconds * 1000),
  });
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
  return res.json() as Promise<Record<string, unknown>>;
};

const newest = newestInRange;

/** The newest published version inside the distribution's range. */
export const resolveVersion = async (d: Distribution): Promise<string | undefined> => {
  const range = d.versions ?? "*";
  if (d.type === "npm")
    return newest(
      Object.keys(
        ((await get(`https://registry.npmjs.org/${d.package}`)).versions ?? {}) as object,
      ),
      range,
    );
  if (d.type === "pypi") {
    // PEP 440 ranges are compared after coercing to semver, which covers the usual X.Y.Z releases.
    const r = range.replace(/,/g, " ").replace(/~=/g, "~").replace(/==/g, "=");
    return newest(
      Object.keys(
        ((await get(`https://pypi.org/pypi/${d.package}/json`)).releases ?? {}) as object,
      ),
      r,
    );
  }
  if (d.type === "docker" && d.image?.startsWith("ghcr.io/")) {
    const repo = d.image.slice("ghcr.io/".length);
    const tok = (await get(`https://ghcr.io/token?scope=repository:${repo}:pull`)).token as string;
    // ghcr returns at most 1000 tags per page; continue from the last tag seen.
    const tags: string[] = [];
    let last = "";
    for (let page = 0; page < 50; page++) {
      const q = `n=1000${last ? `&last=${encodeURIComponent(last)}` : ""}`;
      const batch = ((
        await get(`https://ghcr.io/v2/${repo}/tags/list?${q}`, { authorization: `Bearer ${tok}` })
      ).tags ?? []) as string[];
      tags.push(...batch);
      if (batch.length < 1000) break;
      last = batch[batch.length - 1] as string;
    }
    return newest(tags, range);
  }
  return undefined;
};

const results: (DriftResult & { error?: string })[] = [];
const weekday = new Date().getUTCDay();
mkdirSync("tools/drift", { recursive: true });
for (const dir of listPackDirs(".")) {
  const loaded = loadPackDir(dir);
  const pack = loaded.pack;
  if (!pack || pack.kind !== "mcp") continue;
  if (values.pack && pack.id !== values.pack) continue;
  if (!values.all && !values.pack && pack.status === "draft" && weekday !== cfg.drafts_weekday)
    continue;

  let listed: { tools: { name: string }[] } | undefined;
  let version = "";
  const errors: string[] = [];
  for (const d of [...pack.server.distributions].sort(
    (a, b) => (a.type === "remote" ? 1 : 0) - (b.type === "remote" ? 1 : 0),
  )) {
    try {
      if (d.type === "remote") {
        listed = await listToolsHttp(
          d.url ?? "",
          {},
          clientOptions(draftCfg, draftCfg.sandbox.start_timeout_seconds),
        );
        version = "remote";
      } else {
        const v = await resolveVersion(d);
        if (!v) continue;
        listed = await listInSandbox(d, v, draftCfg);
        version = v;
      }
      break;
    } catch (e) {
      errors.push(`${d.type}: ${(e as Error).message}`);
    }
  }
  if (!listed) {
    results.push({
      pack: pack.id,
      version,
      added: [],
      removed: [],
      error: errors.join("; ") || "no distribution could be listed",
    });
    continue;
  }
  const r = diffTools(
    pack,
    version,
    listed.tools.map((t) => t.name),
  );
  results.push(r);
  applyDrift(join(dir, "pack.yaml"), r);
  const report = join("tools", "drift", `${pack.id}.json`);
  if (r.removed.length) writeFileSync(report, `${JSON.stringify(r, null, 2)}\n`);
  else rmSync(report, { force: true });
}
const summary = JSON.stringify(results, null, 2);
if (values.out) writeFileSync(values.out, `${summary}\n`);
console.log(summary);
