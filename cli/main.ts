// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 The awesome-agent-permissions Authors

import { parseArgs } from "node:util";
import type { Command, OptionSpec } from "./command.js";
import { COMMANDS } from "./commands/index.js";
import { type Io, PACKS_DIR_ENV, defaultIo } from "./context.js";
import { EXIT, EXIT_HELP, type ExitCode, UsageError } from "./exit-codes.js";
import { PACKAGE_NAME, packageVersion } from "./package.js";

/** Options every command accepts. */
export const GLOBAL_OPTIONS = {
  help: { type: "boolean", short: "h" },
  version: { type: "boolean", short: "v" },
  json: { type: "boolean" },
  "packs-dir": { type: "string" },
} satisfies OptionSpec;

const GLOBAL_HELP = [
  "Global options:",
  "  -h, --help          show help",
  "  -v, --version       show the version",
  "      --json          machine-readable output",
  `      --packs-dir <d> use the packs in this folder instead of the bundled ones (or set ${PACKS_DIR_ENV})`,
];

/** Find the command name: the first argument that is not an option or an option's value. */
const splitCommand = (argv: string[]): { name?: string; rest: string[] } => {
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i] as string;
    if (a === "--") break;
    if (a === "--packs-dir") {
      i++;
      continue;
    }
    if (a.startsWith("-")) continue;
    return { name: a, rest: [...argv.slice(0, i), ...argv.slice(i + 1)] };
  }
  return { rest: argv };
};

const mainHelp = (): string =>
  [
    `Usage: npx ${PACKAGE_NAME} <command> [options]`,
    "",
    "Least-privilege permission packs for AI agents.",
    "",
    "Commands:",
    ...COMMANDS.map((c) => `  ${c.name.padEnd(10)} ${c.summary}`),
    "",
    ...GLOBAL_HELP,
    "",
    EXIT_HELP,
    "",
    `Run 'npx ${PACKAGE_NAME} <command> --help' for a command's options.`,
  ].join("\n");

const commandHelp = (c: Command): string =>
  [
    `Usage: npx ${PACKAGE_NAME} ${c.usage}`,
    "",
    c.summary,
    ...(c.optionHelp?.length ? ["", "Options:", ...c.optionHelp] : []),
    "",
    ...GLOBAL_HELP,
    "",
    EXIT_HELP,
  ].join("\n");

const isParseError = (err: unknown): boolean =>
  typeof (err as { code?: unknown })?.code === "string" &&
  (err as { code: string }).code.startsWith("ERR_PARSE_ARGS");

const out = (io: Io, json: boolean, value: unknown, text: string): void =>
  io.stdout(json ? `${JSON.stringify(value, null, 2)}\n` : `${text}\n`);

const fail = (io: Io, json: boolean, message: string, hint?: string): void => {
  if (json) io.stdout(`${JSON.stringify({ ok: false, error: message }, null, 2)}\n`);
  else io.stderr(`error: ${message}\n${hint ? `${hint}\n` : ""}`);
};

/** Run the CLI. Returns the exit code instead of exiting, so tests can call it in-process. */
export const main = async (argv: string[], io: Io = defaultIo()): Promise<ExitCode> => {
  const json = argv.includes("--json");
  try {
    const { name, rest } = splitCommand(argv);
    if (!name) {
      const { values } = parseArgs({ args: rest, options: GLOBAL_OPTIONS, strict: true });
      if (values.version) {
        out(io, json, { version: packageVersion() }, packageVersion());
        return EXIT.ok;
      }
      if (values.help) {
        out(
          io,
          json,
          {
            name: PACKAGE_NAME,
            version: packageVersion(),
            commands: COMMANDS.map(({ name, summary }) => ({ name, summary })),
            exitCodes: EXIT,
          },
          mainHelp(),
        );
        return EXIT.ok;
      }
      throw new UsageError("missing command");
    }
    const entry = COMMANDS.find((c) => c.name === name);
    if (!entry)
      throw new UsageError(
        `unknown command '${name}'; commands: ${COMMANDS.map((c) => c.name).join(", ")}`,
      );
    const command = await entry.load();
    const { values, positionals } = parseArgs({
      args: rest,
      options: { ...GLOBAL_OPTIONS, ...command.options },
      strict: true,
      allowPositionals: true,
    });
    if (values.help) {
      out(
        io,
        json,
        { name: command.name, summary: command.summary, usage: command.usage, exitCodes: EXIT },
        commandHelp(command),
      );
      return EXIT.ok;
    }
    if (values.version) {
      out(io, json, { version: packageVersion() }, packageVersion());
      return EXIT.ok;
    }
    return await command.run({
      io,
      values: values as Record<string, string | boolean | undefined>,
      positionals,
      json,
      packsDir: values["packs-dir"] as string | undefined,
    });
  } catch (err) {
    if (err instanceof UsageError || isParseError(err)) {
      fail(io, json, (err as Error).message, `Run 'npx ${PACKAGE_NAME} --help' for usage.`);
      return EXIT.usage;
    }
    fail(io, json, (err as Error).message ?? String(err));
    return EXIT.usage;
  }
};

export const runFromProcess = async (): Promise<void> => {
  process.exitCode = await main(process.argv.slice(2), defaultIo());
};

export { defaultIo };
