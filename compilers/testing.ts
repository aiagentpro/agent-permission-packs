// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 The awesome-agent-permissions Authors

import { fileURLToPath } from "node:url";
import { expect } from "vitest";
import type { PROFILES } from "../core/model.js";
import { loadTargets } from "../core/targets.js";
import { compilePack } from "./compile.js";
import { loadFixture, matchGolden } from "./golden.js";
import type { Compiler } from "./types.js";

export const fixturePack = (name: string) =>
  loadFixture(fileURLToPath(new URL(`./__fixtures__/${name}/pack.yaml`, import.meta.url)));

/** Compile the shared fixtures with one compiler and compare every file with its golden copy. */
export const expectGoldens = (compiler: Compiler, fixtures = ["fixture", "draft"]) => {
  const targets = loadTargets();
  for (const name of fixtures) {
    for (const r of compilePack(fixturePack(name), [compiler], targets)) {
      const path = fileURLToPath(
        new URL(`./${compiler.id}/__golden__/${name}.${r.file.filename}`, import.meta.url),
      );
      const g = matchGolden(path, r.file.content);
      expect(r.file.content, `golden ${path}`).toBe(g.expected ?? r.file.content);
    }
  }
};

export const compileOne = (
  compiler: Compiler,
  fixture: string,
  profile: (typeof PROFILES)[number],
  serverName?: string,
) => {
  const results = compilePack(
    fixturePack(fixture),
    [compiler],
    loadTargets(),
    serverName ? { serverName } : {},
  );
  const r = results.find((x) => x.profile === profile) ?? results[0];
  if (!r) throw new Error("no output");
  return r.file;
};
