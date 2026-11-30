// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 The agent-permission-packs Authors

import { readFileSync } from "node:fs";
import { parse as parseYaml } from "yaml";

/** How a configured server becomes a key (config/seed.yaml install_sample.key_rules). */
export interface KeyRules {
  proxies: string[];
  not_servers: string[];
  pypi_runner_value_flags: string[];
  transport_suffixes: Record<string, string>;
  private_hosts: string[];
  private_suffixes: string[];
  aliases: Record<string, string>;
}

export interface SeedConfig {
  user_agent: string;
  allowed_hosts: string[];
  sources: Record<
    | "registry"
    | "npm_downloads"
    | "npm_registry"
    | "pypi_json"
    | "github_graphql"
    | "github_code_search"
    | "directory_readme",
    string
  >;
  registry_page_size: number;
  registry_max_pages: number;
  concurrency: number;
  request_timeout_seconds: number;
  weights: { npm_downloads: number; github_stars: number; installs: number; in_directory: number };
  top_n: number;
  npm_status_window: number;
  install_scan_requests_per_minute: number;
  install_sample: {
    max_pages_per_query: number;
    max_files: number;
    queries: string[];
    key_rules: KeyRules;
  };
  shortlist: {
    owner_verified: number;
    author_verified: number;
    skip_deprecated: boolean;
    /** Seed name: why it cannot be verified now. */
    exclude?: Record<string, string>;
    /** Draft failure reasons that move a server from the owner tier to the author tier. */
    owner_skips_draft_failures?: string[];
  };
}

export const loadSeedConfig = (path = "config/seed.yaml"): SeedConfig =>
  parseYaml(readFileSync(path, "utf8")) as SeedConfig;

export type Fetcher = (url: string, init?: RequestInit) => Promise<Response>;

/** Refuse any URL that is not https on an allowed host (SSRF guard). */
export const checkUrl = (raw: string, allowed: string[]): URL => {
  const u = new URL(raw);
  if (u.protocol !== "https:") throw new Error(`refusing ${raw}: not https`);
  if (!allowed.includes(u.hostname))
    throw new Error(`refusing ${raw}: host ${u.hostname} is not in allowed_hosts`);
  return u;
};

/** A fetch that only reaches allowed hosts, sends a generic user agent and never follows redirects off-list. */
export const guardedFetch =
  (config: SeedConfig, base: Fetcher = fetch, token?: string): Fetcher =>
  async (url, init = {}) => {
    checkUrl(url, config.allowed_hosts);
    const host = new URL(url).hostname;
    const headers: Record<string, string> = {
      "user-agent": config.user_agent,
      ...((init.headers as Record<string, string>) ?? {}),
    };
    if (token && host === "api.github.com") headers.authorization = `bearer ${token}`;
    const res = await base(url, {
      ...init,
      headers,
      redirect: "manual",
      signal: AbortSignal.timeout(config.request_timeout_seconds * 1000),
    });
    if (res.status >= 300 && res.status < 400) {
      const loc = res.headers.get("location") ?? "";
      checkUrl(new URL(loc, url).toString(), config.allowed_hosts);
      return guardedFetch(config, base, token)(new URL(loc, url).toString(), init);
    }
    return res;
  };

/** Run tasks with a fixed number in flight. */
export const pool = async <T, R>(items: T[], n: number, fn: (t: T) => Promise<R>): Promise<R[]> => {
  const out: R[] = new Array(items.length);
  let i = 0;
  await Promise.all(
    Array.from({ length: Math.max(1, n) }, async () => {
      while (i < items.length) {
        const k = i++;
        out[k] = await fn(items[k] as T);
      }
    }),
  );
  return out;
};
