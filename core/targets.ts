// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 The awesome-agent-permissions Authors

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parse as parseYaml } from "yaml";

/** One pinned target from targets.yaml. */
export interface TargetSpec {
  name: string;
  priority: "P0" | "P1" | "P2";
  format_version: string;
  docs: string;
  checked: string;
  files: { project?: string; user?: string; out: string };
  header: "none" | "#" | "//";
  /** Documented ways this target may differ from the reference decision. */
  limits?: { id: string; from: string; to: string; when: string; note: string }[];
  [key: string]: unknown;
}

const here = dirname(fileURLToPath(import.meta.url));

export const targetsPath = (): string => {
  for (const p of [join(here, "..", "targets.yaml"), join(here, "..", "..", "targets.yaml")]) {
    try {
      readFileSync(p);
      return p;
    } catch {
      /* try next */
    }
  }
  throw new Error("targets.yaml not found");
};

export const loadTargets = (path = targetsPath()): Record<string, TargetSpec> =>
  (parseYaml(readFileSync(path, "utf8")) as { targets: Record<string, TargetSpec> }).targets ?? {};

/** The pinned spec for a target, or an error naming the fix. Compilers call this before compiling. */
export const requireTarget = (id: string, targets = loadTargets()): TargetSpec => {
  const spec = targets[id];
  if (!spec?.format_version) {
    throw new Error(
      `target '${id}' has no pinned format_version in targets.yaml; add it before compiling`,
    );
  }
  return spec;
};
