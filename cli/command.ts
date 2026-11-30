// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 The awesome-agent-permissions Authors

import type { ParseArgsConfig } from "node:util";
import type { Io } from "./context.js";
import type { ExitCode } from "./exit-codes.js";

export type OptionSpec = NonNullable<ParseArgsConfig["options"]>;

/** What a command receives after the router has parsed the command line. */
export interface CommandContext {
  io: Io;
  values: Record<string, string | boolean | undefined>;
  positionals: string[];
  json: boolean;
  packsDir?: string;
}

export interface Command {
  name: string;
  summary: string;
  usage: string;
  /** Help lines for the command's own options. */
  optionHelp?: string[];
  options?: OptionSpec;
  run(ctx: CommandContext): Promise<ExitCode>;
}

/** Print a value as JSON (with --json) or as text lines. */
export const emit = (ctx: CommandContext, value: unknown, text: string): void => {
  if (ctx.json) ctx.io.stdout(`${JSON.stringify(value, null, 2)}\n`);
  else if (text) ctx.io.stdout(text.endsWith("\n") ? text : `${text}\n`);
};
