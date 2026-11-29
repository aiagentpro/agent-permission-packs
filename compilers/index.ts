// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 The awesome-agent-permissions Authors
import type { Compiler } from "./types.js";

/** Every registered target compiler, in priority order. Compiler stories add themselves here. */
export const COMPILERS: Compiler[] = [];

export const compilerFor = (id: string): Compiler => {
  const c = COMPILERS.find((x) => x.id === id);
  if (!c)
    throw new Error(
      `unknown target '${id}'; known targets: ${COMPILERS.map((x) => x.id).join(", ")}`,
    );
  return c;
};
