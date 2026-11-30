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
} from "../../cli/scan/match.js";
import { type Fetcher, type SeedConfig, pool } from "./http.js";

const RUNNERS_NPM = new Set(["npx", "bunx", "pnpx"]);
const RUNNERS_PYPI = new Set(["uvx", "pipx"]);

const base = (cmd: string) =>
  (cmd.split(/[\\/]/).pop() ?? cmd).replace(/\.(exe|cmd)$/i, "").toLowerCase();

/** The identifier of a configured server: npm:pkg, pypi:pkg, oci:image or url:origin/path. */
export const serverKey = (def: ServerDef): string | undefined => {
  if (def.url) {
    const u = urlKey(def.url);
    return u ? `url:${u.replace(/^http:/, "https:")}` : undefined;
  }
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
    const t = cmd === "pipx" ? args[1] : args[0];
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
export const keysInConfig = (text: string): string[] => {
  const errors: unknown[] = [];
  const doc = parseJsonc(text, errors as never, { allowTrailingComma: true });
  if (!doc || typeof doc !== "object") return [];
  const d = doc as Record<string, unknown>;
  const maps = [d.mcpServers, d.servers, (d.mcp as Record<string, unknown> | undefined)?.servers];
  const keys = new Set<string>();
  for (const m of maps)
    for (const { def } of readServers(m)) {
      const k = serverKey(def);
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
      const keys = keysInConfig(Buffer.from(blob.content, "base64").toString("utf8"));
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
