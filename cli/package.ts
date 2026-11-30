// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 The awesome-agent-permissions Authors

import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parse as parseYaml } from "yaml";

export const PACKAGE_NAME = "awesome-agent-permissions";

const here = dirname(fileURLToPath(import.meta.url));

/**
 * The root of the installed package (or the repo, when run from source).
 * Found by walking up from this module, so it works from cli/ and from dist/cli/.
 */
export const packageRoot = (start: string = here): string => {
  let dir = start;
  for (;;) {
    const manifest = join(dir, "package.json");
    if (existsSync(manifest)) {
      try {
        if ((JSON.parse(readFileSync(manifest, "utf8")) as { name?: string }).name === PACKAGE_NAME)
          return dir;
      } catch {
        /* not ours, keep walking */
      }
    }
    const up = dirname(dir);
    if (up === dir) throw new Error(`cannot find the ${PACKAGE_NAME} package root from ${start}`);
    dir = up;
  }
};

export const packageVersion = (root: string = packageRoot()): string =>
  (JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as { version: string }).version;

/** Path of a file in the package's config/ folder. */
export const configPath = (name: string, root: string = packageRoot()): string =>
  join(root, "config", name);

/** Parse a YAML file from config/. Callers check the shape they need. */
export const loadConfig = (name: string, root: string = packageRoot()): Record<string, unknown> => {
  const data = parseYaml(readFileSync(configPath(name, root), "utf8")) as unknown;
  if (!data || typeof data !== "object" || Array.isArray(data))
    throw new Error(`config/${name} must be a YAML mapping`);
  return data as Record<string, unknown>;
};
