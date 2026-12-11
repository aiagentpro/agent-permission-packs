// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 The agent-permission-packs Authors

import { cedarTarget } from "./cedar/index.js";
import { claudeCode } from "./claude-code/index.js";
import { codex } from "./codex/index.js";
import { cursorCli } from "./cursor-cli/index.js";
import { cursorIde } from "./cursor-ide/index.js";
import { dockerTarget } from "./docker/index.js";
import { regoTarget } from "./rego/index.js";
import { toolhiveTarget } from "./toolhive/index.js";
import type { Compiler } from "./types.js";

/** Every registered target compiler, in priority order. */
export const COMPILERS: Compiler[] = [
  claudeCode,
  codex,
  cursorCli,
  cursorIde,
  cedarTarget,
  regoTarget,
  dockerTarget,
  toolhiveTarget,
];

export const compilerFor = (id: string): Compiler => {
  const c = COMPILERS.find((x) => x.id === id);
  if (!c)
    throw new Error(
      `unknown target '${id}'; known targets: ${COMPILERS.map((x) => x.id).join(", ")}`,
    );
  return c;
};
