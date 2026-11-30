// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 The agent-permission-packs Authors

import type { ArgSupport } from "../core/decide.js";
import type { Decision, Pack, ProfileName } from "../core/model.js";
import type { TargetSpec } from "../core/targets.js";

export interface CompileOptions {
  /** The name the user gave the server in their agent config (the --as alias). Defaults to the pack id. */
  serverName?: string;
  scope?: "project" | "user";
}

export interface CompiledFile {
  /** File name inside the pack's out/ folder. */
  filename: string;
  content: string;
  warnings: string[];
}

export interface Call {
  profile: ProfileName;
  tool: string;
  args?: Record<string, string>;
  serverName: string;
}

export interface Compiler {
  id: string;
  /** agent: a settings file the CLI can merge into. gateway: a policy the user loads into a gateway. */
  kind: "agent" | "gateway";
  /** per-profile: one file per profile. all-profiles: one file holding every profile. */
  mode: "per-profile" | "all-profiles";
  argSupport: ArgSupport;
  /** Compile one profile (per-profile) or every profile (all-profiles, profile ignored). */
  compile(pack: Pack, profile: ProfileName, opts: CompileOptions, spec: TargetSpec): CompiledFile;
  /** Decide a call the way the target does, reading only the compiled file. Used by the parity runner. */
  evaluate(file: CompiledFile, call: Call): Promise<Decision>;
}
