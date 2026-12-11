// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 The agent-permission-packs Authors

import { imageName, urlKey } from "../../../src/cli/scan/match.js";
import { type Fetcher, type KeyRules, type SeedConfig, pool } from "./http.js";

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

/**
 * npm status of each package's latest version: its deprecation notice (archived servers carry one),
 * and whether the package exists at all. Public configs name some packages that were never published.
 * Only a 404 counts as missing; other failures leave the package unknown.
 */
export const npmStatus = async (
  f: Fetcher,
  c: SeedConfig,
  pkgs: string[],
): Promise<{
  deprecated: Map<string, string>;
  missing: Set<string>;
  latest: Map<string, string>;
}> => {
  const unique = [...new Set(pkgs)];
  const results = await pool(unique, c.concurrency, async (p) => {
    try {
      const res = await f(`${c.sources.npm_registry}/${p.replace("/", "%2F")}`, {
        headers: { accept: "application/vnd.npm.install-v1+json" },
      });
      if (res.status === 404) return { missing: true };
      if (!res.ok) return {};
      const doc = (await res.json()) as {
        "dist-tags"?: { latest?: string };
        versions?: Record<string, { deprecated?: string }>;
      };
      const latest = doc["dist-tags"]?.latest;
      return {
        latest,
        deprecated: latest ? doc.versions?.[latest]?.deprecated || undefined : undefined,
      };
    } catch {
      return {};
    }
  });
  const deprecated = new Map<string, string>();
  const missing = new Set<string>();
  const latest = new Map<string, string>();
  unique.forEach((p, i) => {
    const r = results[i] as { deprecated?: string; missing?: boolean; latest?: string };
    if (r.deprecated) deprecated.set(p, r.deprecated);
    if (r.missing) missing.add(p);
    if (r.latest) latest.set(p, r.latest);
  });
  return { deprecated, missing, latest };
};

/** The latest release on PyPI, for servers known only by package name. */
export const pypiLatest = async (
  f: Fetcher,
  c: SeedConfig,
  pkgs: string[],
): Promise<Map<string, string>> => {
  const unique = [...new Set(pkgs)];
  const versions = await pool(unique, c.concurrency, async (p) => {
    try {
      const res = await f(`${c.sources.pypi_json}/${encodeURIComponent(p)}/json`);
      if (!res.ok) return undefined;
      return ((await res.json()) as { info?: { version?: string } }).info?.version;
    } catch {
      return undefined;
    }
  });
  const out = new Map<string, string>();
  unique.forEach((p, i) => {
    const v = versions[i];
    if (v) out.set(p, v);
  });
  return out;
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

/** The keys this registry entry is known by in config files (same format as configs.ts serverKey). */
export const candidateKeys = (c: Candidate, rules?: KeyRules): string[] => {
  const keys: string[] = [];
  if (c.npm) keys.push(`npm:${c.npm.toLowerCase()}`);
  if (c.pypi) keys.push(`pypi:${c.pypi.toLowerCase().replace(/[-_.]+/g, "-")}`);
  if (c.oci) keys.push(`oci:${imageName(c.oci)}`);
  for (const r of c.remotes) {
    const u = urlKey(r);
    if (!u) continue;
    const key = `url:${u.replace(/^http:/, "https:")}`;
    keys.push(key);
    const cut = key.lastIndexOf("/");
    const to = rules?.transport_suffixes[key.slice(cut + 1)];
    if (to) keys.push(`${key.slice(0, cut + 1)}${to}`);
  }
  return keys;
};

/** A candidate for a server seen in public configs but not listed in the registry. */
export const candidateFromKey = (key: string): Candidate => {
  const [kind, ...rest] = key.split(":");
  const id = rest.join(":");
  return {
    name: key,
    remotes: kind === "url" ? [id] : [],
    ...(kind === "npm" ? { npm: id } : {}),
    ...(kind === "pypi" ? { pypi: id } : {}),
    ...(kind === "oci" ? { oci: id } : {}),
  };
};
