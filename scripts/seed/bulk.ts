// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 The agent-permission-packs Authors

import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { slugify } from "../../core/draft/build.js";
import type { Distribution, Pack } from "../../core/model.js";

export interface SeedServer {
  rank: number;
  name: string;
  title?: string;
  repo?: string;
  version?: string;
  distributions: { npm?: string; pypi?: string; docker?: string; remote?: string[] };
}

/** Short, stable pack ids: the last part of the registry name, with the owner added on collisions. */
export const assignIds = (
  servers: SeedServer[],
  taken: Set<string> = new Set(),
): Map<string, string> => {
  const ids = new Map<string, string>();
  const used = new Set(taken);
  for (const s of [...servers].sort((a, b) => a.rank - b.rank)) {
    const parts = s.name.split("/");
    const last = slugify(parts[parts.length - 1] ?? s.name);
    const owner = slugify(
      (parts[0] ?? "")
        .split(".")
        .filter((p) => !["io", "com", "github", "ai", "dev", "app"].includes(p))
        .join("-"),
    );
    let id = last;
    if (used.has(id)) id = slugify(`${owner}-${last}`);
    for (let n = 2; used.has(id); n++) id = slugify(`${owner}-${last}-${n}`);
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
