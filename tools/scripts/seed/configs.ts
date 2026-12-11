// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 The agent-permission-packs Authors

// Install share from a sample of public MCP config files. Each file is parsed in memory, reduced to
// the identifiers of the servers it uses (package, image or URL), and discarded. Only per-server
// counts of distinct repositories are kept, so tokens or other values in those files never persist.
import { parse as parseJsonc } from "jsonc-parser";
import {
  type ServerDef,
  imageName,
  npmToken,
  pypiToken,
  readServers,
  urlKey,
} from "../../../src/cli/scan/match.js";
import { type Fetcher, type KeyRules, type SeedConfig, pool } from "./http.js";

const RUNNERS_NPM = new Set(["npx", "bunx", "pnpx"]);
const RUNNERS_PYPI = new Set(["uvx", "pipx"]);

const base = (cmd: string) =>
  (cmd.split(/[\\/]/).pop() ?? cmd).replace(/\.(exe|cmd)$/i, "").toLowerCase();

/** True for hosts that only resolve on the user's machine or private network. */
export const isPrivateHost = (host: string, rules: KeyRules): boolean => {
  const h = host.toLowerCase().replace(/^\[|\]$/g, "");
  if (rules.private_hosts.includes(h) || rules.private_suffixes.some((s) => h.endsWith(s)))
    return true;
  if (h === "::1" || /^(fc|fd)[0-9a-f]{2}:/.test(h)) return true;
  const ip = /^(\d+)\.(\d+)\.\d+\.\d+$/.exec(h);
  if (!ip) return false;
  const [a, b] = [Number(ip[1]), Number(ip[2])];
  return (
    a === 127 ||
    a === 10 ||
    a === 0 ||
    (a === 192 && b === 168) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 169 && b === 254)
  );
};

const remoteKey = (raw: string, rules?: KeyRules): string | undefined => {
  const u = urlKey(raw);
  if (!u) return undefined;
  if (rules && isPrivateHost(new URL(u).hostname, rules)) return undefined;
  const key = `url:${u.replace(/^http:/, "https:")}`;
  const last = key.slice(key.lastIndexOf("/") + 1);
  const to = rules?.transport_suffixes[last];
  return to ? `${key.slice(0, key.lastIndexOf("/") + 1)}${to}` : key;
};

/**
 * The identifier of a configured server: npm:pkg, pypi:pkg, oci:image or url:origin/path.
 * With rules: proxies count as the server they proxy, launchers and local URLs are skipped,
 * and aliases fold a hosted URL into the package it runs.
 */
export const serverKey = (def: ServerDef, rules?: KeyRules): string | undefined => {
  const k = rawKey(def, rules);
  if (!k || !rules) return k;
  if (rules.not_servers.includes(k)) return undefined;
  if (rules.proxies.includes(k)) {
    const target = def.args.find((a) => /^https?:\/\//i.test(a));
    const r = target ? remoteKey(target, rules) : undefined;
    return r ? (rules.aliases[r] ?? r) : undefined;
  }
  return rules.aliases[k] ?? k;
};

/** The package uvx or pipx runs: the --from value, else the first argument that is not a flag or a flag's value. */
const pypiTarget = (cmd: string, raw: string[], rules: KeyRules): string | undefined => {
  const valueFlags = new Set(rules.pypi_runner_value_flags);
  const positional: string[] = [];
  for (let i = 0; i < raw.length; i++) {
    const a = raw[i] as string;
    const [flag, inline] = a.split(/=(.*)/s, 2) as [string, string | undefined];
    if (flag === "--from" || flag === "--spec") return inline ?? raw[i + 1];
    if (a.startsWith("-")) {
      if (valueFlags.has(flag) && inline === undefined) i++;
      continue;
    }
    positional.push(a);
  }
  return cmd === "pipx" ? positional[1] : positional[0];
};

const rawKey = (def: ServerDef, rules?: KeyRules): string | undefined => {
  if (def.url) return remoteKey(def.url, rules);
  if (!def.command) return undefined;
  const cmd = base(def.command);
  const args = def.args.filter((a) => !a.startsWith("-"));
  if (
    RUNNERS_NPM.has(cmd) ||
    ((cmd === "npm" || cmd === "pnpm") && ["exec", "dlx"].includes(args[0] ?? ""))
  ) {
    const t = RUNNERS_NPM.has(cmd) ? args[0] : args[1];
    const n = t ? npmToken(t) : undefined;
    return n ? `npm:${n.name.toLowerCase()}` : undefined;
  }
  if (RUNNERS_PYPI.has(cmd)) {
    const t = rules ? pypiTarget(cmd, def.args, rules) : cmd === "pipx" ? args[1] : args[0];
    const p = t ? pypiToken(t) : undefined;
    return p ? `pypi:${p}` : undefined;
  }
  if (cmd === "docker" || cmd === "podman") {
    // docker run [flags] IMAGE [args]: skip flags and their values, take the first image-like token.
    const a = def.args;
    const run = a.indexOf("run");
    if (run < 0) return undefined;
    const valueFlags = new Set([
      "-e",
      "--env",
      "-v",
      "--volume",
      "--name",
      "-p",
      "--network",
      "--env-file",
      "-w",
      "--entrypoint",
      "--user",
      "-u",
      "--mount",
    ]);
    for (let i = run + 1; i < a.length; i++) {
      const t = a[i] as string;
      if (valueFlags.has(t)) {
        i++;
        continue;
      }
      if (t.startsWith("-")) continue;
      return `oci:${imageName(t)}`;
    }
  }
  return undefined;
};

/** Server keys in one config file: Claude and Cursor (mcpServers), VS Code (servers or mcp.servers). */
export const keysInConfig = (text: string, rules?: KeyRules): string[] => {
  const errors: unknown[] = [];
  const doc = parseJsonc(text, errors as never, { allowTrailingComma: true });
  if (!doc || typeof doc !== "object") return [];
  const d = doc as Record<string, unknown>;
  const maps = [d.mcpServers, d.servers, (d.mcp as Record<string, unknown> | undefined)?.servers];
  const keys = new Set<string>();
  for (const m of maps)
    for (const { def } of readServers(m)) {
      const k = serverKey(def, rules);
      if (k) keys.add(k);
    }
  return [...keys];
};

interface SearchItem {
  sha: string;
  repository: { full_name: string };
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/**
 * Count, per server key, how many distinct public repositories configure it.
 * Uses GitHub code search to find config files and the blob API to read each one once.
 */
export const sampleConfigs = async (
  f: Fetcher,
  c: SeedConfig,
  wait: (ms: number) => Promise<void> = sleep,
): Promise<{ counts: Map<string, number>; files: number; repos: number }> => {
  const s = c.install_sample;
  const gap = Math.ceil(60_000 / c.install_scan_requests_per_minute);
  const items = new Map<string, SearchItem>();
  for (const q of s.queries) {
    for (let page = 1; page <= s.max_pages_per_query && items.size < s.max_files; page++) {
      const res = await f(
        `${c.sources.github_code_search}?per_page=100&page=${page}&q=${encodeURIComponent(q)}`,
      );
      await wait(gap);
      if (!res.ok) break;
      const body = (await res.json()) as { items?: SearchItem[] };
      const got = body.items ?? [];
      for (const it of got) items.set(`${it.repository.full_name}@${it.sha}`, it);
      if (got.length < 100) break;
    }
  }
  const byRepo = new Map<string, Set<string>>();
  const list = [...items.values()].slice(0, s.max_files);
  await pool(list, c.concurrency, async (it) => {
    try {
      const res = await f(
        `https://api.github.com/repos/${it.repository.full_name}/git/blobs/${it.sha}`,
      );
      if (!res.ok) return;
      const blob = (await res.json()) as { content?: string; encoding?: string };
      if (blob.encoding !== "base64" || !blob.content) return;
      const keys = keysInConfig(Buffer.from(blob.content, "base64").toString("utf8"), s.key_rules);
      const set = byRepo.get(it.repository.full_name) ?? new Set<string>();
      for (const k of keys) set.add(k);
      byRepo.set(it.repository.full_name, set);
    } catch {
      /* unreadable file: skip */
    }
  });
  const counts = new Map<string, number>();
  for (const keys of byRepo.values()) for (const k of keys) counts.set(k, (counts.get(k) ?? 0) + 1);
  return { counts, files: list.length, repos: byRepo.size };
};
