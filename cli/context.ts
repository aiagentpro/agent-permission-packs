// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 The awesome-agent-permissions Authors

import { join } from "node:path";
import { packageRoot } from "./package.js";
import type { PathContext } from "./paths.js";
import { resolvePath } from "./paths.js";

/** Everything a command touches outside its arguments. Tests pass a fake one. */
export interface Io extends PathContext {
  stdout: (text: string) => void;
  stderr: (text: string) => void;
  cwd: string;
  /** Ask a yes or no question. Absent when stdin is not a terminal, so writes need --yes. */
  confirm?: (question: string) => Promise<boolean>;
}

/** Environment variable that points the CLI at a different packs folder (for development). */
export const PACKS_DIR_ENV = "AWESOME_AGENT_PERMISSIONS_PACKS_DIR";

export const defaultIo = (): Io => ({
  stdout: (t) => process.stdout.write(t),
  stderr: (t) => process.stderr.write(t),
  cwd: process.cwd(),
  env: process.env,
  platform: process.platform,
  confirm: process.stdin.isTTY && process.stdout.isTTY ? askYesNo : undefined,
});

const askYesNo = async (question: string): Promise<boolean> => {
  const { createInterface } = await import("node:readline/promises");
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    return /^y(es)?$/i.test((await rl.question(`${question} [y/N] `)).trim());
  } finally {
    rl.close();
  }
};

/**
 * The packs folder: --packs-dir, else the env variable, else the packs bundled in the package.
 * Never the current directory, so running the CLI inside a clone cannot pick up stray packs.
 */
export const resolvePacksDir = (io: Io, flag?: string): string => {
  const override = flag ?? io.env[PACKS_DIR_ENV];
  if (override) return resolvePath(override, io.cwd, io);
  return join(packageRoot(), "packs");
};
