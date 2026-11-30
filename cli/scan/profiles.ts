// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 The awesome-agent-permissions Authors

import { COMPILERS } from "../../compilers/index.js";
import { PROFILES, type Pack } from "../../core/model.js";
import { type TargetSpec, loadTargets, requireTarget } from "../../core/targets.js";
import type { CompiledProfile } from "../merge/state.js";

/**
 * The compiled rules of every profile of a pack for one target and server name, or
 * undefined when that target has no compiler yet. scan compares a file's rules with these
 * to report "matches profile X"; tests pass hand-written rule sets instead.
 */
export type ProfileRulesProvider = (
  pack: Pack,
  target: string,
  serverName: string,
) => CompiledProfile[] | undefined;

/** Rules from the registered compilers (compilers/index.ts), pinned by targets.yaml. */
export const compilerProvider = (): ProfileRulesProvider => {
  let targets: Record<string, TargetSpec> = {};
  try {
    targets = loadTargets();
  } catch {
    /* no targets.yaml: no compiler can run, every target reports "unknown" */
  }
  return (pack, target, serverName) => {
    const compiler = COMPILERS.find((c) => c.id === target);
    if (!compiler || compiler.mode !== "per-profile") return undefined;
    try {
      const spec = requireTarget(target, targets);
      return PROFILES.map((profile) => ({
        profile,
        snippet: compiler.compile(pack, profile, { serverName }, spec).content,
      }));
    } catch {
      return undefined;
    }
  };
};
