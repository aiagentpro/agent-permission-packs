// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 The awesome-agent-permissions Authors

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { parse as parseYaml } from "yaml";
import type { Pack } from "../core/model.js";
import { validatePack } from "../core/validate.js";

/**
 * Compare output with a committed golden file. Set UPDATE_GOLDEN=1 (npm run golden:update)
 * to rewrite golden files after an intended change, then review the diff.
 */
export const matchGolden = (path: string, actual: string): { ok: boolean; expected?: string } => {
  if (process.env.UPDATE_GOLDEN === "1" || !existsSync(path)) {
    if (process.env.UPDATE_GOLDEN !== "1" && process.env.CI) {
      return { ok: false, expected: `(golden file ${path} is missing; run npm run golden:update)` };
    }
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, actual);
    return { ok: true };
  }
  const expected = readFileSync(path, "utf8");
  return { ok: expected === actual, expected };
};

/** Load a fixture pack, failing loudly if it is invalid. */
export const loadFixture = (path: string): Pack => {
  const r = validatePack(path, parseYaml(readFileSync(path, "utf8")));
  if (!r.pack) throw new Error(`invalid fixture ${path}: ${JSON.stringify(r.issues)}`);
  return r.pack;
};
