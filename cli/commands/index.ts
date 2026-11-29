// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 The awesome-agent-permissions Authors
import type { Command } from "../command.js";

/** A command in the router. Implementations load on first use, so `--version` stays fast. */
export interface CommandEntry {
  name: string;
  summary: string;
  load: () => Promise<Command>;
}

const stub =
  (name: string, summary: string, usage: string): CommandEntry["load"] =>
  async () =>
    (await import("./stub.js")).stubCommand(name, summary, usage);

const entry = (name: string, summary: string, usage: string): CommandEntry => ({
  name,
  summary,
  load: stub(name, summary, usage),
});

export const COMMANDS: CommandEntry[] = [
  {
    name: "add",
    summary: "Apply a pack's profile to an agent settings file, showing a diff first",
    load: async () => (await import("./add.js")).addCommand,
  },
  {
    name: "scan",
    summary: "List configured MCP servers, their pack and the profile applied",
    load: async () => (await import("./scan.js")).scanCommand,
  },
  {
    name: "validate",
    summary: "Check a pack's schema, lints, version ranges and tests.yaml",
    load: async () => (await import("./validate.js")).validateCommand,
  },
  {
    name: "test",
    summary: "Run a pack's tests.yaml against every compiled output",
    load: async () => (await import("./test.js")).testCommand,
  },
  entry(
    "draft",
    "Draft a pack from a server's tool list",
    "draft <server> [--from-tools-json <file>]",
  ),
];
