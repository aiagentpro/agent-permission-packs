// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 The awesome-agent-permissions Authors

import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { stringify } from "yaml";
import { run, tempDir } from "../__fixtures__/io.js";
import { EXIT } from "../exit-codes.js";

const temps: string[] = [];
afterAll(() => {
  for (const t of temps) rmSync(t, { recursive: true, force: true });
});

type Obj = Record<string, unknown>;

const basePack = (): Obj => ({
  id: "github",
  kind: "mcp",
  server: {
    distributions: [
      { type: "docker", image: "ghcr.io/github/github-mcp-server", versions: ">=0.5.0" },
    ],
  },
  status: "draft",
  tools: {
    get_file_contents: { class: "read" },
    create_issue: { class: "write" },
    push_files: { class: "destructive" },
  },
});

const baseTests = (): Obj => ({
  cases: [
    { profile: "read-only", tool: "get_file_contents", expect: "allow" },
    { profile: "read-only", tool: "push_files", expect: "deny" },
  ],
});

interface PackFiles {
  id?: string;
  folder?: string;
  pack?: Obj | string;
  tests?: Obj | string | null;
}

/** A packs folder in a temp dir with the given packs. Returns the packs folder. */
const packsDir = (...packs: PackFiles[]): string => {
  const root = tempDir();
  temps.push(root);
  for (const p of packs) {
    const dir = join(root, "mcp", p.folder ?? p.id ?? "github");
    mkdirSync(dir, { recursive: true });
    const pack = p.pack ?? basePack();
    writeFileSync(join(dir, "pack.yaml"), typeof pack === "string" ? pack : stringify(pack));
    if (p.tests !== null) {
      const tests = p.tests ?? baseTests();
      writeFileSync(join(dir, "tests.yaml"), typeof tests === "string" ? tests : stringify(tests));
    }
  }
  return root;
};

const validate = (dir: string, ...args: string[]) =>
  run(["validate", ...args, "--packs-dir", dir], { cwd: dir });

const withPack = (edit: (p: Obj) => void): Obj => {
  const p = basePack();
  edit(p);
  return p;
};

const withTool = (name: string, value: unknown): Obj =>
  withPack((p) => {
    (p.tools as Obj)[name] = value;
  });

const profiles = (standard: Obj, full: Obj, readOnly?: Obj): Obj => ({
  "read-only": readOnly ?? {
    allow: ["read"],
    deny: ["write", "destructive", "privilege", "egress"],
  },
  standard,
  full,
});

const canonStandard = {
  allow: ["read"],
  ask: ["write", "egress"],
  deny: ["destructive", "privilege"],
};
const canonFull = { allow: ["read", "write"], ask: ["destructive", "privilege", "egress"] };

// One case per error class from story 1.2 (and the tests.yaml checks from 1.3), through the CLI.
const errorCases: [string, PackFiles, RegExp][] = [
  [
    "a tool without a class",
    { pack: withTool("push_files", {}) },
    /mcp\/github\/pack\.yaml: tools\.push_files: missing class; one of read, write, destructive, privilege, egress/,
  ],
  [
    "an unknown class",
    { pack: withTool("create_issue", { class: "dangerous" }) },
    /tools\.create_issue\.class: must be one of read, write, destructive, privilege, egress/,
  ],
  [
    "an unknown field",
    { pack: { ...basePack(), colour: "red" } },
    /pack\.yaml: \(root\): unknown field 'colour'/,
  ],
  [
    "a verified pack without verified_by",
    { pack: { ...basePack(), status: "verified" } },
    /missing required field 'verified_by'/,
  ],
  [
    "an npm distribution without a version range",
    {
      pack: withPack((p) => {
        (p.server as Obj).distributions = [{ type: "npm", package: "@scope/server" }];
      }),
    },
    /missing required field 'versions'/,
  ],
  [
    "a remote distribution with a version range",
    {
      pack: withPack((p) => {
        (p.server as Obj).distributions = [
          { type: "remote", url: "https://mcp.example/", versions: "1" },
        ];
      }),
    },
    /remote servers have no versions/,
  ],
  [
    "an invalid semver range",
    {
      pack: withPack((p) => {
        (p.server as Obj).distributions = [
          { type: "npm", package: "@scope/server", versions: "not a range" },
        ];
      }),
    },
    /server\.distributions\.0\.versions: 'not a range' is not a valid semver range/,
  ],
  [
    "an invalid PEP 440 specifier",
    {
      pack: withPack((p) => {
        (p.server as Obj).distributions = [
          { type: "pypi", package: "mcp-server-git", versions: "latest" },
        ];
      }),
    },
    /'latest' is not a valid PEP 440 specifier/,
  ],
  [
    "a profile looser than the canonical matrix",
    {
      pack: withPack((p) => {
        p.profiles = profiles(
          { allow: ["read", "write"], ask: ["egress"], deny: ["destructive", "privilege"] },
          canonFull,
        );
      }),
    },
    /profiles\.standard: 'write' is allow but the canonical standard profile says ask/,
  ],
  [
    "a profile that allows privilege",
    {
      pack: withPack((p) => {
        p.profiles = profiles(canonStandard, {
          allow: ["read", "write", "privilege"],
          ask: ["destructive", "egress"],
        });
      }),
    },
    /profiles\.full: 'privilege' is allow/,
  ],
  [
    "a class that is not placed",
    {
      pack: withPack((p) => {
        p.profiles = profiles(canonStandard, canonFull, {
          allow: ["read"],
          deny: ["write", "destructive", "privilege"],
        });
      }),
    },
    /profiles\.read-only: class 'egress' is not placed; put it in allow, ask or deny/,
  ],
  [
    "a class placed twice",
    {
      pack: withPack((p) => {
        p.profiles = profiles(
          {
            allow: ["read"],
            ask: ["write", "egress"],
            deny: ["destructive", "privilege", "write"],
          },
          canonFull,
        );
      }),
    },
    /profiles\.standard: class 'write' is placed 2 times; place it exactly once/,
  ],
  [
    "a constraint on a tool the pack does not have",
    {
      pack: withPack((p) => {
        p.constraints = {
          delete_repo: { branch: { not_in: ["main"] }, requires: "gateway-inspection" },
        };
      }),
    },
    /constraints\.delete_repo: no tool named 'delete_repo' in this pack/,
  ],
  [
    "a constraint without requires",
    {
      pack: withPack((p) => {
        p.constraints = { push_files: { branch: { not_in: ["main"] } } };
      }),
    },
    /constraints\.push_files: missing required field 'requires'/,
  ],
  [
    "an invalid regular expression in a constraint",
    {
      pack: withPack((p) => {
        p.constraints = {
          push_files: { branch: { matches: "([" }, requires: "gateway-inspection" },
        };
      }),
    },
    /constraints\.push_files\.branch\.matches: '\(\[' is not a valid regular expression/,
  ],
  [
    "an id that does not match its folder",
    { folder: "github", pack: { ...basePack(), id: "gitlab" } },
    /id: id 'gitlab' must match its folder name 'github'/,
  ],
  [
    "a duplicate tool",
    {
      pack: [
        "id: github",
        "kind: mcp",
        "server:",
        "  distributions:",
        "    - { type: docker, image: ghcr.io/github/github-mcp-server, versions: '>=0.5.0' }",
        "status: draft",
        "tools:",
        "  push_files: { class: destructive }",
        "  push_files: { class: read }",
        "",
      ].join("\n"),
    },
    /cannot read YAML: Map keys must be unique/,
  ],
  [
    "tools on a kind: cli pack",
    { pack: { ...basePack(), kind: "cli" } },
    /mcp packs use tools, cli packs use commands/,
  ],
  [
    "a malformed YAML file",
    { pack: "id: github\n  kind: [mcp\n" },
    /pack\.yaml: \(root\): cannot read YAML/,
  ],
  [
    "a tests.yaml that breaks its schema",
    {
      tests: { cases: [{ profile: "read-only", tool: "push_files", expect: "maybe" }] },
    },
    /tests\.yaml: cases\.0\.expect: must be one of allow, ask, deny/,
  ],
  [
    "a missing tests.yaml",
    { tests: null },
    /mcp\/github\/tests\.yaml: \(root\): missing tests\.yaml/,
  ],
  [
    "a test case for a tool that is not in the pack",
    {
      tests: {
        cases: [
          { profile: "read-only", tool: "push_file", expect: "deny" },
          { profile: "full", tool: "__unknown_tool", expect: "ask" },
        ],
      },
    },
    /tests\.yaml: cases\.0: case 'read-only denys push_file' uses tool 'push_file', which is not in this pack/,
  ],
];

describe("validate <pack>", () => {
  it("passes a valid pack by id and exits 0", async () => {
    const dir = packsDir({});
    const r = await validate(dir, "github");
    expect(r.code).toBe(EXIT.ok);
    expect(r.stdout).toBe("ok       github\n");
  });

  it("accepts a path to the pack folder or to its pack.yaml", async () => {
    const dir = packsDir({});
    expect((await run(["validate", "mcp/github"], { cwd: dir })).code).toBe(EXIT.ok);
    expect((await run(["validate", "./mcp/github/pack.yaml"], { cwd: dir })).code).toBe(EXIT.ok);
    expect((await run(["validate", join(dir, "mcp", "github")])).code).toBe(EXIT.ok);
  });

  it("exits 1 for an unknown pack id or a path without pack.yaml", async () => {
    const dir = packsDir({});
    const r = await validate(dir, "nope");
    expect(r.code).toBe(EXIT.usage);
    expect(r.stderr).toMatch(/no pack named 'nope'/);
    expect((await validate(dir, "./mcp")).stderr).toMatch(/no pack\.yaml at '\.\/mcp'/);
  });

  it("exits 1 without a pack or with both a pack and --all", async () => {
    const dir = packsDir({});
    expect((await validate(dir)).code).toBe(EXIT.usage);
    expect((await validate(dir, "github", "--all")).code).toBe(EXIT.usage);
  });

  it.each(errorCases)("reports %s with exit code 2", async (_name, files, message) => {
    const dir = packsDir(files);
    const r = await validate(dir, "github");
    expect(r.code).toBe(EXIT.validation);
    expect(r.stdout).toMatch(/^invalid {2}github\n/);
    expect(r.stdout).toMatch(message);
  });

  it("reports the same issues as JSON", async () => {
    const dir = packsDir({ pack: withTool("push_files", {}) });
    const r = await validate(dir, "github", "--json");
    expect(r.code).toBe(EXIT.validation);
    const data = JSON.parse(r.stdout);
    expect(data.ok).toBe(false);
    expect(data.packs[0].issues).toContainEqual({
      file: "mcp/github/pack.yaml",
      path: "tools.push_files",
      message: "missing class; one of read, write, destructive, privilege, egress",
    });
  });
});

describe("validate --all", () => {
  it("validates every pack and fails if any is invalid", async () => {
    const dir = packsDir(
      { id: "github" },
      { id: "gitlab", pack: { ...basePack(), id: "gitlab" } },
      { id: "broken", pack: { ...basePack(), id: "broken" }, tests: null },
    );
    const r = await validate(dir, "--all");
    expect(r.code).toBe(EXIT.validation);
    expect(r.stdout).toMatch(/invalid {2}broken\n {2}mcp\/broken\/tests\.yaml/);
    expect(r.stdout).toMatch(/ok {7}github/);
    expect(r.stdout).toMatch(/2 valid, 1 invalid\n$/);
    const data = JSON.parse((await validate(dir, "--all", "--json")).stdout);
    expect(data.packs.map((p: { id: string; ok: boolean }) => [p.id, p.ok])).toEqual([
      ["broken", false],
      ["github", true],
      ["gitlab", true],
    ]);
  });

  it("exits 0 when every pack is valid, and when there are no packs", async () => {
    expect((await validate(packsDir({}), "--all")).code).toBe(EXIT.ok);
    const empty = tempDir();
    temps.push(empty);
    const r = await validate(empty, "--all");
    expect(r.code).toBe(EXIT.ok);
    expect(r.stdout).toMatch(/no packs found/);
  });

  it("validates the bundled packs by default", async () => {
    expect((await run(["validate", "--all"])).code).toBe(EXIT.ok);
  });
});
