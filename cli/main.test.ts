// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 The awesome-agent-permissions Authors
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { run } from "./__fixtures__/io.js";
import { COMMANDS } from "./commands/index.js";
import { EXIT } from "./exit-codes.js";

const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as {
  version: string;
};

describe("cli routing", () => {
  it("prints help with every command and the exit codes", async () => {
    const r = await run(["--help"]);
    expect(r.code).toBe(EXIT.ok);
    for (const c of ["add", "scan", "validate", "test", "draft"]) expect(r.stdout).toContain(c);
    expect(r.stdout).toMatch(/Exit codes:/);
    for (const code of ["0", "1", "2", "3", "4"])
      expect(r.stdout).toMatch(new RegExp(`\\n  ${code}  `));
  });

  it("prints help as JSON", async () => {
    const r = await run(["--help", "--json"]);
    const data = JSON.parse(r.stdout);
    expect(data.commands.map((c: { name: string }) => c.name)).toEqual(COMMANDS.map((c) => c.name));
    expect(data.exitCodes).toEqual({ ok: 0, usage: 1, validation: 2, test: 3, declined: 4 });
  });

  it("prints the package version, as text and JSON", async () => {
    expect((await run(["--version"])).stdout.trim()).toBe(pkg.version);
    expect((await run(["-v"])).stdout.trim()).toBe(pkg.version);
    expect(JSON.parse((await run(["--version", "--json"])).stdout)).toEqual({
      version: pkg.version,
    });
  });

  it("exits 1 with no command", async () => {
    const r = await run([]);
    expect(r.code).toBe(EXIT.usage);
    expect(r.stderr).toMatch(/missing command/);
  });

  it("exits 1 on an unknown command and names the known ones", async () => {
    const r = await run(["frobnicate"]);
    expect(r.code).toBe(EXIT.usage);
    expect(r.stderr).toMatch(/unknown command 'frobnicate'; commands: add, scan, validate/);
  });

  it("exits 1 on an unknown option", async () => {
    expect((await run(["--nope"])).code).toBe(EXIT.usage);
    expect((await run(["draft", "--nope"])).code).toBe(EXIT.usage);
  });

  it("reports usage errors as JSON with --json", async () => {
    const r = await run(["frobnicate", "--json"]);
    expect(r.code).toBe(EXIT.usage);
    expect(JSON.parse(r.stdout)).toMatchObject({ ok: false });
  });

  it("shows per-command help", async () => {
    const r = await run(["draft", "--help"]);
    expect(r.code).toBe(EXIT.ok);
    expect(r.stdout).toMatch(/Usage: npx awesome-agent-permissions draft/);
    expect(JSON.parse((await run(["draft", "--help", "--json"])).stdout).name).toBe("draft");
  });

  it("does not take the --packs-dir value for the command name", async () => {
    const r = await run(["--packs-dir", "somewhere", "draft"]);
    expect(r.stderr).toMatch(/draft: not available yet/);
  });

  it.each(["test"])("%s without a pack is a usage error", async (name) => {
    const r = await run([name]);
    expect(r.code).toBe(EXIT.usage);
    expect(r.stderr).toMatch(new RegExp(`${name} needs`));
  });

  it.each(["add", "draft"])("registers %s as a stub that exits 1", async (name) => {
    const r = await run([name]);
    expect(r.code).toBe(EXIT.usage);
    expect(r.stderr).toBe(`${name}: not available yet\n`);
    const j = await run([name, "--json"]);
    expect(JSON.parse(j.stdout)).toEqual({ ok: false, error: `${name}: not available yet` });
  });
});
