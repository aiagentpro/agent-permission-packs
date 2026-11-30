// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 The awesome-agent-permissions Authors

import { createTwoFilesPatch } from "diff";

const CONTEXT_LINES = 3;

/** A unified diff between two versions of a file; empty when they are equal. */
export const unifiedDiff = (label: string, before: string | undefined, after: string): string => {
  if (before === after) return "";
  return createTwoFilesPatch(
    before === undefined ? "/dev/null" : `a/${label}`,
    `b/${label}`,
    before ?? "",
    after,
    undefined,
    undefined,
    { context: CONTEXT_LINES },
  ).replace(/^=+\n/m, "");
};

const ANSI = { red: "\u001b[31m", green: "\u001b[32m", cyan: "\u001b[36m", bold: "\u001b[1m" };
const RESET = "\u001b[0m";

/** Colour a unified diff for a terminal. */
export const colorDiff = (diff: string): string =>
  diff
    .split("\n")
    .map((line) => {
      if (line.startsWith("+++") || line.startsWith("---")) return `${ANSI.bold}${line}${RESET}`;
      if (line.startsWith("+")) return `${ANSI.green}${line}${RESET}`;
      if (line.startsWith("-")) return `${ANSI.red}${line}${RESET}`;
      if (line.startsWith("@@")) return `${ANSI.cyan}${line}${RESET}`;
      return line;
    })
    .join("\n");
