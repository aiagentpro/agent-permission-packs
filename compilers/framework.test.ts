// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 The agent-permission-packs Authors

import { cpSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import type { Pack } from "../core/model.js";
import { requireTarget } from "../core/targets.js";
import { headerLines, stableJson, toolsByDecision, withHeader } from "./common.js";
import { buildAll, compilePack } from "./compile.js";
import { loadFixture } from "./golden.js";
import type { Compiler } from "./types.js";

const fixture = (name: string) =>
  loadFixture(fileURLToPath(new URL(`./__fixtures__/${name}/pack.yaml`, import.meta.url)));

const spec = {
  name: "Dummy",
  priority: "P0" as const,
  format_version: "1",
  docs: "https://example.com",
  checked: "2026-11-29",
  files: { out: "dummy.{profile}.txt" },
  header: "#" as const,
};
const targets = { dummy: spec };

const dummy: Compiler = {
  id: "dummy",
  kind: "agent",
  mode: "per-profile",
  argSupport: "none",
  compile(pack, profile, opts, s) {
    const t = toolsByDecision(pack, profile);
    return {
      filename: `dummy.${profile}.txt`,
      content: withHeader(
        pack,
        s,
        `server=${opts.serverName ?? pack.id}\n${stableJson(t)}`,
        profile,
      ),
      warnings: [],
    };
  },
  async evaluate() {
    return "deny";
  },
};

describe("compiler framework", () => {
  it("compiles one file per profile for per-profile targets", () => {
    const files = compilePack(fixture("fixture"), [dummy], targets).map((r) => r.file.filename);
    expect(files).toEqual(["dummy.read-only.txt", "dummy.standard.txt", "dummy.full.txt"]);
  });

  it("is deterministic", () => {
    const a = compilePack(fixture("fixture"), [dummy], targets).map((r) => r.file.content);
    const b = compilePack(fixture("fixture"), [dummy], targets).map((r) => r.file.content);
    expect(a).toEqual(b);
    for (const c of a) expect(c.endsWith("\n") && !c.includes("\r")).toBe(true);
  });

  it("passes the server alias through", () => {
    const [first] = compilePack(fixture("fixture"), [dummy], targets, { serverName: "work-gh" });
    expect(first?.file.content).toContain("server=work-gh");
  });

  it("refuses a target with no pinned format version", () => {
    expect(() => compilePack(fixture("fixture"), [dummy], {})).toThrow(/no pinned format_version/);
    expect(() => requireTarget("dummy", { dummy: { ...spec, format_version: "" } })).toThrow();
  });

  it("refuses cli packs until v1.1", () => {
    const cli: Pack = {
      ...fixture("fixture"),
      kind: "cli",
      tools: undefined,
      commands: { "gh pr view *": { class: "read" } },
    };
    expect(() => compilePack(cli, [dummy], targets)).toThrow(/CLI packs arrive in v1.1/);
  });

  it("labels drafts in the header", () => {
    expect(headerLines(fixture("draft"), spec)[0]).toMatch(/^DRAFT: not human-verified/);
    expect(headerLines(fixture("fixture"), spec).join(" ")).not.toMatch(/DRAFT/);
  });

  it("sorts JSON keys", () => {
    expect(stableJson({ b: 1, a: { d: 1, c: 2 } })).toBe(
      '{\n  "a": {\n    "c": 2,\n    "d": 1\n  },\n  "b": 1\n}\n',
    );
  });
});

describe("buildAll", () => {
  const makeRepo = () => {
    const root = mkdtempSync(join(tmpdir(), "aap-build-"));
    cpSync(
      fileURLToPath(new URL("./__fixtures__/fixture", import.meta.url)),
      join(root, "packs/mcp/fixture"),
      {
        recursive: true,
      },
    );
    writeFileSync(
      join(root, "packs/mcp/fixture/tests.yaml"),
      "cases:\n  - { profile: read-only, tool: get_item, expect: allow }\n",
    );
    writeFileSync(
      join(root, "targets.yaml"),
      `targets:\n  dummy: { name: Dummy, priority: P0, format_version: "1", docs: "https://example.com", checked: "2026-11-29", files: { out: "x" }, header: "#" }\n`,
    );
    return root;
  };

  it("writes outputs, then reports nothing stale", () => {
    const root = makeRepo();
    expect(buildAll(root, [dummy]).written.length).toBe(3);
    expect(buildAll(root, [dummy], true).stale).toEqual([]);
  });

  it("detects edited and leftover files in check mode, and removes leftovers on build", () => {
    const root = makeRepo();
    buildAll(root, [dummy]);
    const out = join(root, "packs/mcp/fixture/out");
    writeFileSync(join(out, "dummy.full.txt"), "edited by hand\n");
    writeFileSync(join(out, "old-target.json"), "{}\n");
    const stale = buildAll(root, [dummy], true)
      .stale.map((p) => p.slice(out.length + 1))
      .sort();
    expect(stale).toEqual(["dummy.full.txt", "old-target.json"]);
    buildAll(root, [dummy]);
    expect(existsSync(join(out, "old-target.json"))).toBe(false);
    expect(readFileSync(join(out, "dummy.full.txt"), "utf8")).toContain("server=fixture");
  });

  it("reports invalid packs as errors", () => {
    const root = makeRepo();
    writeFileSync(join(root, "packs/mcp/fixture/pack.yaml"), "id: fixture\n");
    expect(buildAll(root, [dummy]).errors.length).toBeGreaterThan(0);
  });
});
