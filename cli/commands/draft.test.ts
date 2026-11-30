// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 The awesome-agent-permissions Authors

import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { parse } from "yaml";
import { run, tempDir } from "../__fixtures__/io.js";
import { EXIT } from "../exit-codes.js";
import { parseServerSpec } from "./draft.js";

const temps: string[] = [];
afterAll(() => {
  for (const t of temps) rmSync(t, { recursive: true, force: true });
});
const project = () => {
  const d = tempDir("aap-draft-cli-");
  temps.push(d);
  writeFileSync(
    join(d, "tools.json"),
    JSON.stringify({
      tools: [
        { name: "list_docs", annotations: { readOnlyHint: true } },
        { name: "share_doc" },
        { name: "delete_doc", annotations: { readOnlyHint: false } },
      ],
    }),
  );
  return { dir: d, io: { cwd: d, env: {}, platform: process.platform } };
};

describe("draft command", () => {
  it("parses server specs", () => {
    expect(parseServerSpec("npm:@scope/srv")).toEqual({ type: "npm", package: "@scope/srv" });
    expect(parseServerSpec("docker:ghcr.io/o/i")).toEqual({ type: "docker", image: "ghcr.io/o/i" });
    expect(() => parseServerSpec("remote:http://x")).toThrow(/https/);
    expect(() => parseServerSpec("brew:x")).toThrow(/unknown server kind/);
  });

  it("drafts a hosted server from a saved tool list", async () => {
    const p = project();
    const r = await run(
      [
        "draft",
        "remote:https://mcp.docs.example/mcp",
        "--from-tools-json",
        "tools.json",
        "--id",
        "docs",
      ],
      p.io,
    );
    expect(r.code).toBe(EXIT.ok);
    expect(r.stdout).toMatch(
      /Wrote a DRAFT pack to packs\/mcp\/docs: 1 read, 1 write, 1 destructive/,
    );
    const pack = parse(readFileSync(join(p.dir, "packs/mcp/docs/pack.yaml"), "utf8"));
    expect(pack.status).toBe("draft");
    expect(pack.tools.list_docs.source).toBe("tools-json");
    expect(existsSync(join(p.dir, "packs/mcp/docs/tests.yaml"))).toBe(true);
  });

  it("needs a version for package servers drafted from a tool list", async () => {
    const p = project();
    const r = await run(["draft", "npm:docs-mcp", "--from-tools-json", "tools.json"], p.io);
    expect(r.code).toBe(EXIT.usage);
    const ok = await run(
      [
        "draft",
        "npm:docs-mcp",
        "--from-tools-json",
        "tools.json",
        "--server-version",
        "1.2.0",
        "--print",
      ],
      p.io,
    );
    expect(ok.stdout).toMatch(/versions: ">=1\.2\.0 <2\.0\.0"/);
    expect(existsSync(join(p.dir, "packs"))).toBe(false);
  });

  it("never overwrites an existing pack without --force", async () => {
    const p = project();
    mkdirSync(join(p.dir, "packs/mcp/docs"), { recursive: true });
    writeFileSync(join(p.dir, "packs/mcp/docs/pack.yaml"), "keep me\n");
    const args = [
      "draft",
      "remote:https://mcp.docs.example/mcp",
      "--from-tools-json",
      "tools.json",
      "--id",
      "docs",
    ];
    expect((await run(args, p.io)).code).toBe(EXIT.validation);
    expect(readFileSync(join(p.dir, "packs/mcp/docs/pack.yaml"), "utf8")).toBe("keep me\n");
    expect((await run([...args, "--force"], p.io)).code).toBe(EXIT.ok);
  });
});
