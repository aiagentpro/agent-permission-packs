// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 The awesome-agent-permissions Authors

import { type Fetcher, type SeedConfig, pool } from "./http.js";

export interface Candidate {
  name: string;
  title?: string;
  version?: string;
  repo?: string;
  npm?: string;
  pypi?: string;
  oci?: string;
  remotes: string[];
}

interface RegistryEntry {
  server: {
    name: string;
    title?: string;
    version?: string;
    repository?: { url?: string };
    packages?: { registryType?: string; identifier?: string }[];
    remotes?: { url?: string }[];
  };
  _meta?: Record<string, { isLatest?: boolean; status?: string }>;
}

/** Normalise a repository URL to https://github.com/owner/repo (lower case), or undefined. */
export const normRepo = (raw?: string): string | undefined => {
  if (!raw) return undefined;
  const m = /github\.com[/:]([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?(?:[/#?].*)?$/.exec(
    raw.trim(),
  );
  return m ? `https://github.com/${m[1]}/${m[2]}`.toLowerCase() : undefined;
};

/** Every latest, active server in the official MCP Registry. */
export const fetchRegistry = async (f: Fetcher, c: SeedConfig): Promise<Candidate[]> => {
  const out: Candidate[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < c.registry_max_pages; page++) {
    const url = `${c.sources.registry}?limit=${c.registry_page_size}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`;
    const res = await f(url);
    if (!res.ok) throw new Error(`registry: HTTP ${res.status}`);
    const body = (await res.json()) as {
      servers: RegistryEntry[];
      metadata?: { nextCursor?: string };
    };
    for (const e of body.servers) {
      const meta = e._meta?.["io.modelcontextprotocol.registry/official"];
      if (meta && (meta.isLatest === false || (meta.status && meta.status !== "active"))) continue;
      const s = e.server;
      const pkg = (t: string) => s.packages?.find((p) => p.registryType === t)?.identifier;
      out.push({
        name: s.name,
        title: s.title,
        version: s.version,
        repo: normRepo(s.repository?.url),
        npm: pkg("npm"),
        pypi: pkg("pypi"),
        oci: pkg("oci"),
        remotes: (s.remotes ?? []).map((r) => r.url).filter((u): u is string => !!u),
      });
    }
    cursor = body.metadata?.nextCursor;
    if (!cursor) break;
  }
  return out;
};

/** Last-month npm downloads per package. Missing packages count as 0. */
export const npmDownloads = async (
  f: Fetcher,
  c: SeedConfig,
  pkgs: string[],
): Promise<Map<string, number>> => {
  const unique = [...new Set(pkgs)];
  const counts = await pool(unique, c.concurrency, async (p) => {
    try {
      const res = await f(`${c.sources.npm_downloads}/${p}`);
      if (!res.ok) return 0;
      return ((await res.json()) as { downloads?: number }).downloads ?? 0;
    } catch {
      return 0;
    }
  });
  return new Map(unique.map((p, i) => [p, counts[i] ?? 0]));
};

/** Star counts for GitHub repositories, 50 per GraphQL query. Needs a token. */
export const githubStars = async (
  f: Fetcher,
  c: SeedConfig,
  repos: string[],
): Promise<Map<string, number>> => {
  const unique = [...new Set(repos)];
  const out = new Map<string, number>();
  for (let i = 0; i < unique.length; i += 50) {
    const batch = unique.slice(i, i + 50);
    const fields = batch
      .map((r, k) => {
        const [, , , owner, name] = r.split("/");
        return `r${k}: repository(owner: ${JSON.stringify(owner)}, name: ${JSON.stringify(name)}) { stargazerCount }`;
      })
      .join("\n");
    const res = await f(c.sources.github_graphql, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ query: `query {\n${fields}\n}` }),
    });
    if (!res.ok) throw new Error(`github graphql: HTTP ${res.status}`);
    const data =
      ((await res.json()) as { data?: Record<string, { stargazerCount: number } | null> }).data ??
      {};
    batch.forEach((r, k) => out.set(r, data[`r${k}`]?.stargazerCount ?? 0));
  }
  return out;
};

/** Repositories linked from the public awesome-mcp-servers directory. */
export const directoryRepos = async (f: Fetcher, c: SeedConfig): Promise<Set<string>> => {
  const res = await f(c.sources.directory_readme);
  if (!res.ok) throw new Error(`directory: HTTP ${res.status}`);
  const text = await res.text();
  const repos = new Set<string>();
  for (const m of text.matchAll(/https:\/\/github\.com\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+/g)) {
    const r = normRepo(m[0]);
    if (r) repos.add(r);
  }
  return repos;
};

/** The term that identifies a server inside someone's MCP config file. */
export const configTerm = (c: Candidate): string | undefined => {
  if (c.npm) return c.npm;
  if (c.pypi) return c.pypi;
  if (c.oci) return c.oci.split(":")[0];
  const r = c.remotes[0];
  return r ? new URL(r).host : undefined;
};

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/**
 * Count public MCP config files that mention each candidate, using GitHub code search.
 * Only the total counts are kept; file contents are never fetched or stored.
 */
export const installCounts = async (
  f: Fetcher,
  c: SeedConfig,
  candidates: Candidate[],
  wait: (ms: number) => Promise<void> = sleep,
): Promise<Map<string, number>> => {
  const out = new Map<string, number>();
  const gap = Math.ceil(60_000 / c.install_scan_requests_per_minute);
  for (const cand of candidates) {
    const term = configTerm(cand);
    if (!term) continue;
    let total = 0;
    for (const file of c.install_scan_files) {
      const q = `${JSON.stringify(term)} filename:${file}`;
      const res = await f(`${c.sources.github_code_search}?per_page=1&q=${encodeURIComponent(q)}`);
      if (res.ok) total += ((await res.json()) as { total_count?: number }).total_count ?? 0;
      await wait(gap);
    }
    out.set(cand.name, total);
  }
  return out;
};
