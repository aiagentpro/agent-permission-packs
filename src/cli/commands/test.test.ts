// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 The agent-permission-packs Authors

import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { run, tempDir } from "../__fixtures__/io.js";
import { EXIT } from "../exit-codes.js";

const temps: string[] = [];
afterAll(() => {
  for (const t of temps) rmSync(t, { recursive: true, force: true });
});

/** A project folder, a fake home, and a packs folder holding a verified copy of the fixture pack. */
const setup = () => {
  const root = tempDir("aap-add-");
  temps.push(root);
  const project = join(root, "project");
  const home = join(root, "home");
  const packs = join(root, "packs");
  mkdirSync(project, { recursive: true });
  mkdirSync(home, { recursive: true });
  cpSync("src/compilers/__fixtures__/fixture", join(packs, "mcp", "fixture"), { recursive: true });
  writeFileSync(
    join(packs, "mcp", "fixture", "tests.yaml"),
    "cases:\n  - { profile: read-only, tool: get_item, expect: allow }\n",
  );
  cpSync("src/compilers/__fixtures__/draft", join(packs, "mcp", "draft"), { recursive: true });
  writeFileSync(
    join(packs, "mcp", "draft", "tests.yaml"),
    "cases:\n  - { profile: read-only, tool: list_things, expect: allow }\n",
  );
  const io = { cwd: project, env: { HOME: home, USERPROFILE: home }, platform: process.platform };
  const add = (...args: string[]) => run(["add", ...args, "--packs-dir", packs], io);
  return { project, home, packs, add, io };
};

describe("test command", () => {
  it("passes a good pack and fails a bad expectation", async () => {
    const t = setup();
    const ok = await run(["test", "fixture", "--packs-dir", t.packs, "--target", "cedar"], t.io);
    expect(ok.code).toBe(EXIT.ok);
    expect(ok.stdout).toMatch(/cedar\s+PASS/);
    writeFileSync(
      join(t.packs, "mcp", "fixture", "tests.yaml"),
      "cases:\n  - { profile: standard, tool: create_item, expect: allow }\n",
    );
    const bad = await run(["test", "fixture", "--packs-dir", t.packs], t.io);
    expect(bad.code).toBe(EXIT.test);
    expect(bad.stdout).toMatch(/expects allow, but the pack gives ask/);
  });

  it("tests every pack with --all and reports JSON", async () => {
    const t = setup();
    const r = await run(
      ["test", "--all", "--json", "--packs-dir", t.packs, "--target", "claude-code"],
      t.io,
    );
    expect(r.code).toBe(EXIT.ok);
    expect(
      JSON.parse(r.stdout)
        .packs.map((p: { pack: string }) => p.pack)
        .sort(),
    ).toEqual(["draft", "fixture"]);
  });
});
