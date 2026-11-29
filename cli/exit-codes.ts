// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 The awesome-agent-permissions Authors

/** Documented exit codes. Shown in `--help` and relied on by CI and scripts. */
export const EXIT = {
  ok: 0,
  usage: 1,
  validation: 2,
  test: 3,
  declined: 4,
} as const;

export type ExitCode = (typeof EXIT)[keyof typeof EXIT];

export const EXIT_HELP = [
  "Exit codes:",
  "  0  ok",
  "  1  usage error (unknown command or option, missing argument, pack not found)",
  "  2  validation failure (invalid pack or tests.yaml; scan --strict found servers without a profile)",
  "  3  test failure",
  "  4  user declined the write",
].join("\n");

/** Raised for bad command lines. Turned into exit code 1 by the router. */
export class UsageError extends Error {}
