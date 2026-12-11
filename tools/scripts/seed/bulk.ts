// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 The agent-permission-packs Authors

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parse as parseYaml } from "yaml";
import { slugify } from "../../../src/core/draft/build.js";
import type { Distribution, Pack } from "../../../src/core/model.js";

export interface SeedServer {
  rank: number;
  name: string;
  title?: string;
  repo?: string;
  version?: string;
  distributions: { npm?: string; pypi?: string; docker?: string; remote?: string[] };
}

export interface IdWords {
  generic_name_words: string[];
  generic_domain_words: string[];
}

export const loadIdWords = (path = "config/seed.yaml"): IdWords =>
  (parseYaml(readFileSync(path, "utf8")) as { ids: IdWords }).ids;

/** slugify, except that nothing stays nothing (slugify turns an empty string into "server"). */
const slug = (s: string): string => (/[a-z0-9]/i.test(s) ? slugify(s) : "");

/** Name tokens with the generic ones removed: "server-sequential-thinking" -> "sequential-thinking". */
const core = (name: string, generic: Set<string>): string =>
  slug(
    name
      .split(/[-_.\s]+/)
      .filter((t) => t && !generic.has(t.toLowerCase()))
      .join("-"),
  );

/** The meaningful labels of a host, most significant first: learn.microsoft.com -> microsoft-learn. */
const hostLabels = (host: string, w: IdWords): string[] => {
  const generic = new Set([...w.generic_domain_words, ...w.generic_name_words]);
  const labels = host.toLowerCase().split(".").slice(0, -1).reverse();
  return labels
    .filter((l) => !generic.has(l))
    .map(slug)
    .filter(Boolean);
};

/** The owner and the name of a seed entry, before collisions are resolved. */
export const idParts = (seedName: string, w: IdWords): { owner: string; name: string } => {
  const names = new Set(w.generic_name_words);
  const [kind, ...restParts] = seedName.split(":");
  const rest = restParts.join(":");
  if (kind === "url") {
    let host: string;
    try {
      host = new URL(rest).hostname;
    } catch {
      return { owner: "", name: "" };
    }
    const labels = hostLabels(host, w);
    return { owner: labels[0] ?? "", name: labels.join("-") };
  }
  if (kind === "npm" || kind === "pypi" || kind === "oci") {
    const segs = rest.replace(/^@/, "").split("/");
    const last = segs[segs.length - 1] ?? "";
    const owner = segs.length > 1 ? slug(segs[segs.length - 2] ?? "") : "";
    return {
      owner,
      name: core(last, names) || (kind === "npm" && owner && segs.length > 1 ? owner : ""),
    };
  }
  // Registry names: reverse-DNS owner, a slash, then the server name (com.cloudflare.mcp/mcp).
  const [ns = "", last = ""] = seedName.split("/");
  const generic = new Set([...w.generic_domain_words, ...names]);
  const owner = slug(
    ns
      .split(".")
      .filter((l) => !generic.has(l.toLowerCase()))
      .join("-"),
  );
  return { owner, name: core(last, names) || owner };
};

/** Short, stable pack ids from the seed name, with the owner added (then a number) on collisions. */
export const assignIds = (
  servers: SeedServer[],
  taken: Set<string> = new Set(),
  words: IdWords = loadIdWords(),
): Map<string, string> => {
  const ids = new Map<string, string>();
  const used = new Set(taken);
  for (const s of [...servers].sort((a, b) => a.rank - b.rank)) {
    const p = idParts(s.name, words);
    const base = p.name || slugify(s.name.split(/[/:]/).pop() ?? s.name) || "server";
    let id = base;
    if (used.has(id) && p.owner && !base.startsWith(p.owner)) id = slugify(`${p.owner}-${base}`);
    for (let n = 2; used.has(id); n++) id = `${base}-${n}`;
    used.add(id);
    ids.set(s.name, id);
  }
  return ids;
};

/** The distribution to draft from, in order of what the sandbox can run reliably. */
export const pickDistribution = (
  s: SeedServer,
): { distribution: Distribution; version?: string } | undefined => {
  const v = s.version && /^\d+\.\d+\.\d+/.test(s.version) ? s.version : undefined;
  if (s.distributions.npm && v)
    return { distribution: { type: "npm", package: s.distributions.npm }, version: v };
  if (s.distributions.pypi && v)
    return { distribution: { type: "pypi", package: s.distributions.pypi }, version: v };
  if (s.distributions.docker) {
    const [image, tag] = s.distributions.docker.split(/:(?=[^/]+$)/);
    if (image && (tag ?? v)) return { distribution: { type: "docker", image }, version: tag ?? v };
  }
  const remote = s.distributions.remote?.[0];
  if (remote?.startsWith("https://")) return { distribution: { type: "remote", url: remote } };
  return undefined;
};

export interface DraftState {
  done: Record<string, { id: string; ok: boolean; reason?: string; message?: string }>;
}

/** Replace the user part of home-folder paths in a message (from the sandbox or a local machine). */
export const redactPaths = (m: string): string =>
  m.replace(/\/(Users|home)\/[A-Za-z0-9._-]+\//g, "/$1/<user>/");

/** Drop failures with these reasons from the state, so the next run drafts them again. Returns their names. */
export const forgetFailures = (state: DraftState, reasons: string[]): string[] => {
  const dropped = Object.entries(state.done)
    .filter(([, v]) => !v.ok && reasons.includes(v.reason ?? "error"))
    .map(([k]) => k);
  for (const k of dropped) delete state.done[k];
  return dropped;
};

/** Write a draft only into a folder that has no pack yet. Existing packs (verified or not) are never touched. */
export const writeDraftIfNew = (dir: string, d: { yaml: string; testsYaml: string }): boolean => {
  if (existsSync(join(dir, "pack.yaml"))) return false;
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "pack.yaml"), d.yaml);
  writeFileSync(join(dir, "tests.yaml"), d.testsYaml);
  return true;
};

/** Keys of a seed server's distributions, in the same format as the config sample. */
export const seedKeys = (s: SeedServer): string[] => {
  const keys: string[] = [];
  if (s.distributions.npm) keys.push(`npm:${s.distributions.npm.toLowerCase()}`);
  if (s.distributions.pypi)
    keys.push(`pypi:${s.distributions.pypi.toLowerCase().replace(/[-_.]+/g, "-")}`);
  if (s.distributions.docker)
    keys.push(`oci:${s.distributions.docker.toLowerCase().split(":")[0]}`);
  for (const r of s.distributions.remote ?? [])
    keys.push(`url:${r.toLowerCase().replace(/\/+$/, "").split("?")[0]}`);
  return keys;
};

/** The id of an existing pack that already covers this seed server, if any. */
export const existingPackFor = (s: SeedServer, packs: Pack[]): string | undefined => {
  const want = new Set(seedKeys(s));
  for (const p of packs) {
    for (const d of p.server.distributions) {
      const k =
        d.type === "npm" && d.package
          ? `npm:${d.package.toLowerCase()}`
          : d.type === "pypi" && d.package
            ? `pypi:${d.package.toLowerCase().replace(/[-_.]+/g, "-")}`
            : d.type === "docker" && d.image
              ? `oci:${d.image.toLowerCase()}`
              : d.type === "remote" && d.url
                ? `url:${d.url.toLowerCase().replace(/\/+$/, "").split("?")[0]}`
                : undefined;
      if (k && want.has(k)) return p.id;
    }
  }
  return undefined;
};
