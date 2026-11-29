// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 The awesome-agent-permissions Authors

import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { slugify } from "../../core/draft/build.js";
import type { Distribution } from "../../core/model.js";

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
