// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 The awesome-agent-permissions Authors
import { claudeCode } from "./claude-code/index.js";
import { codex } from "./codex/index.js";
import type { Compiler } from "./types.js";

/** Every registered target compiler, in priority order. */
export const COMPILERS: Compiler[] = [claudeCode, codex];

export const compilerFor = (id: string): Compiler => {
  const c = COMPILERS.find((x) => x.id === id);
  if (!c)
    throw new Error(
      `unknown target '${id}'; known targets: ${COMPILERS.map((x) => x.id).join(", ")}`,
    );
  return c;
};
