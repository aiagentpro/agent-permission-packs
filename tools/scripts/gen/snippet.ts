// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 The agent-permission-packs Authors

import { compilePack } from "../../../src/compilers/compile.js";
import { COMPILERS } from "../../../src/compilers/index.js";
import type { CompiledFile, Compiler } from "../../../src/compilers/types.js";
import type { Pack, ProfileName } from "../../../src/core/model.js";
import type { TargetSpec } from "../../../src/core/targets.js";

export interface Output {
  compiler: Compiler;
  file: CompiledFile;
  profile?: ProfileName;
}

/** Every compiled output of a pack, in memory. Identical to what `make compile` writes to out/. */
export const outputsOf = (
  pack: Pack,
  targets: Record<string, TargetSpec>,
  compilers: Compiler[] = COMPILERS,
): Output[] => compilePack(pack, compilers, targets);

/** The npx command that applies a profile, with --allow-draft for packs nobody has verified. */
export const addCommand = (
  pack: Pack,
  profile: string,
  target: string,
  pkg = "agent-permission-packs",
): string =>
  `npx ${pkg} add ${pack.id} --profile ${profile} --target ${target}${pack.status === "draft" ? " --allow-draft" : ""}`;

/**
 * A JSON snippet shortened for a first screen: arrays keep their first `keep` items and a
 * comment says how many more there are. The result is JSONC, for display only.
 */
export const abbreviateJson = (json: string, keep: number): { text: string; omitted: number } => {
  let omitted = 0;
  const marks: string[] = [];
  const walk = (v: unknown): unknown => {
    if (Array.isArray(v)) {
      const items = v.map(walk);
      if (items.length <= keep) return items;
      const more = items.length - keep;
      omitted += more;
      marks.push(`// ... ${more} more`);
      return [...items.slice(0, keep), `\u0000${marks.length - 1}`];
    }
    if (v && typeof v === "object")
      return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x)]));
    return v;
  };
  const text = JSON.stringify(walk(JSON.parse(json)), null, 2).replace(
    /"\\u0000(\d+)"/g,
    (_, i: string) => marks[Number(i)] ?? "",
  );
  return { text, omitted };
};
