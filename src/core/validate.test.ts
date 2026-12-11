// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 The agent-permission-packs Authors

import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { formatIssue, loadPackFile, validatePack } from "./validate.js";

const base = () => ({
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

const messages = (data: unknown) => validatePack("pack.yaml", data).issues.map(formatIssue);

describe("checked status (AI-checked against source, not yet confirmed by a person)", () => {
  const checked = () => ({
    ...base(),
    status: "checked",
    checked_against: "github-mcp-server v2.3.0 source (pkg/github/*.go)",
    tools: {
      get_file_contents: { class: "read", source: "assisted" },
      create_issue: { class: "write", source: "human" },
      push_files: { class: "destructive", source: "assisted" },
    },
  });

  it("accepts a checked pack whose every tool was checked", () => {
    expect(messages(checked())).toEqual([]);
  });

  it("accepts tools a behaviour test confirmed while others still wait for a person", () => {
    const p = checked();
    (p.tools as Record<string, unknown>).get_file_contents = { class: "read", source: "tested" };
    expect(messages(p)).toEqual([]);
  });

  it("needs checked_against to say what the classes were checked against", () => {
    const p: Record<string, unknown> = checked();
    p.checked_against = undefined;
    expect(messages(JSON.parse(JSON.stringify(p))).join("\n")).toMatch(/checked_against/);
  });

  it("refuses tools that were only classed by annotations or heuristics", () => {
    const p = checked();
    (p.tools as Record<string, unknown>).push_files = { class: "destructive", source: "heuristic" };
    (p.tools as Record<string, unknown>).create_issue = { class: "write" };
    expect(messages(p).join("\n")).toMatch(
      /a checked pack needs every tool checked against the source: create_issue \(no source\), push_files \(heuristic\)/,
    );
  });
});

describe("verified status: by a person, by behaviour tests, or both", () => {
  const verified = (tools: Record<string, unknown>, extra: Record<string, unknown> = {}) => ({
    ...base(),
    status: "verified",
    tools,
    ...extra,
  });
  const allTested = {
    get_file_contents: { class: "read", source: "tested" },
    create_issue: { class: "write", source: "tested" },
    push_files: { class: "destructive", source: "tested" },
  };

  it("accepts a pack whose every tool is behaviour-tested, with verified_by_tests", () => {
    expect(messages(verified(allTested, { verified_by_tests: true }))).toEqual([]);
  });

  it("needs verified_by_tests when tools were tested, and verified_by when a person confirmed some", () => {
    expect(messages(verified(allTested)).join("\n")).toMatch(/verified_by_tests/);
    const mixed = { ...allTested, push_files: { class: "destructive", source: "human" } };
    expect(messages(verified(mixed, { verified_by_tests: true })).join("\n")).toMatch(
      /verified_by/,
    );
    expect(
      messages(verified(mixed, { verified_by_tests: true, verified_by: ["octocat"] })),
    ).toEqual([]);
  });

  it("refuses a verified pack with a tool nobody tested or confirmed", () => {
    const p = verified(
      { ...allTested, push_files: { class: "destructive", source: "assisted" } },
      { verified_by_tests: true },
    );
    expect(messages(p).join("\n")).toMatch(/push_files \(assisted\)/);
  });
});

describe("pack schema", () => {
  it("accepts a minimal valid pack", () => {
    expect(validatePack("pack.yaml", base()).issues).toEqual([]);
  });

  it("names the missing class and lists the options", () => {
    const p = base();
    (p.tools as Record<string, unknown>).push_files = {};
    expect(messages(p)).toContain(
      "pack.yaml: tools.push_files: missing class; one of read, write, destructive, privilege, egress",
    );
  });

  it("rejects an unknown class", () => {
    const p = base();
    (p.tools as Record<string, unknown>).create_issue = { class: "dangerous" };
    expect(messages(p).join("\n")).toMatch(/tools\.create_issue\.class: must be one of read/);
  });

  it("rejects unknown fields", () => {
    expect(messages({ ...base(), colour: "red" })).toContain(
      "pack.yaml: (root): unknown field 'colour'",
    );
  });

  it("requires verified_by on verified packs", () => {
    expect(messages({ ...base(), status: "verified" }).join("\n")).toMatch(/verified_by/);
    expect(messages({ ...base(), status: "verified", verified_by: ["octocat"] })).toEqual([]);
  });

  it("supports several distributions, including hosted servers without a version range", () => {
    const p = base();
    p.server.distributions.push({
      type: "remote",
      url: "https://api.githubcopilot.com/mcp/",
    } as never);
    expect(messages(p)).toEqual([]);
    p.server.distributions.push({
      type: "remote",
      url: "https://x.example/",
      versions: "1",
    } as never);
    expect(messages(p).length).toBeGreaterThan(0);
  });

  it("requires a package and range for npm distributions", () => {
    const p = base();
    p.server.distributions = [{ type: "npm", package: "@scope/server" } as never];
    expect(messages(p).join("\n")).toMatch(/missing required field 'versions'/);
  });
});

describe("semantic lints", () => {
  it("rejects an invalid semver range", () => {
    const p = base();
    p.server.distributions = [{ ...p.server.distributions[0], versions: "not a range" } as never];
    expect(messages(p).join("\n")).toMatch(/not a valid semver range/);
  });

  it("accepts PEP 440 specifiers for PyPI and rejects nonsense", () => {
    const p = base();
    p.server.distributions = [
      { type: "pypi", package: "mcp-server-git", versions: ">=0.6,<1.0" } as never,
    ];
    expect(messages(p)).toEqual([]);
    p.server.distributions = [
      { type: "pypi", package: "mcp-server-git", versions: "latest" } as never,
    ];
    expect(messages(p).join("\n")).toMatch(/PEP 440/);
  });

  it("rejects a profile looser than the canonical matrix", () => {
    const p = {
      ...base(),
      profiles: {
        "read-only": { allow: ["read"], deny: ["write", "destructive", "privilege", "egress"] },
        standard: { allow: ["read", "write"], ask: ["egress"], deny: ["destructive", "privilege"] },
        full: { allow: ["read", "write"], ask: ["destructive", "privilege", "egress"] },
      },
    };
    expect(messages(p).join("\n")).toMatch(
      /standard: 'write' is allow but the canonical standard profile says ask/,
    );
  });

  it("never lets a profile allow privilege", () => {
    const p = {
      ...base(),
      profiles: {
        "read-only": { allow: ["read"], deny: ["write", "destructive", "privilege", "egress"] },
        standard: { allow: ["read"], ask: ["write", "egress"], deny: ["destructive", "privilege"] },
        full: { allow: ["read", "write", "privilege"], ask: ["destructive", "egress"] },
      },
    };
    expect(messages(p).join("\n")).toMatch(/full: 'privilege' is allow/);
  });

  it("accepts a stricter profile", () => {
    const p = {
      ...base(),
      profiles: {
        "read-only": { allow: ["read"], deny: ["write", "destructive", "privilege", "egress"] },
        standard: { allow: ["read"], ask: ["write"], deny: ["destructive", "privilege", "egress"] },
        full: { allow: ["read"], ask: ["write", "destructive", "privilege", "egress"] },
      },
    };
    expect(messages(p)).toEqual([]);
  });

  it("requires every class to be placed exactly once", () => {
    const p = {
      ...base(),
      profiles: {
        "read-only": { allow: ["read"], deny: ["write", "destructive", "privilege"] },
        standard: {
          allow: ["read"],
          ask: ["write", "egress"],
          deny: ["destructive", "privilege", "write"],
        },
        full: { allow: ["read", "write"], ask: ["destructive", "privilege", "egress"] },
      },
    };
    const all = messages(p).join("\n");
    expect(all).toMatch(/read-only: class 'egress' is not placed/);
    expect(all).toMatch(/standard: class 'write' is placed 2 times/);
  });

  it("rejects a constraint on a tool the pack does not have", () => {
    const p = {
      ...base(),
      constraints: {
        delete_repo: { branch: { not_in: ["main"] }, requires: "gateway-inspection" },
      },
    };
    expect(messages(p).join("\n")).toMatch(/constraints\.delete_repo: no tool named 'delete_repo'/);
  });

  it("requires constraints to declare gateway inspection", () => {
    const p = { ...base(), constraints: { push_files: { branch: { not_in: ["main"] } } } };
    expect(messages(p).join("\n")).toMatch(
      /constraints\.push_files: missing required field 'requires'/,
    );
  });

  it("rejects an invalid regular expression in a constraint", () => {
    const p = {
      ...base(),
      constraints: { push_files: { branch: { matches: "([" }, requires: "gateway-inspection" } },
    };
    expect(messages(p).join("\n")).toMatch(/not a valid regular expression/);
  });
});

describe("cli packs (v1.1 forward compatibility)", () => {
  it("validates a kind: cli fixture with commands", () => {
    const file = fileURLToPath(new URL("./__fixtures__/cli-example/pack.yaml", import.meta.url));
    expect(loadPackFile(file).issues).toEqual([]);
  });

  it("rejects tools on a cli pack", () => {
    expect(
      messages({ ...base(), kind: "cli", commands: { "gh pr view *": { class: "read" } } }).length,
    ).toBeGreaterThan(0);
  });
});

describe("loadPackFile", () => {
  it("requires the folder name to match the id", () => {
    const file = fileURLToPath(new URL("./__fixtures__/cli-example/pack.yaml", import.meta.url));
    const r = loadPackFile(file);
    expect(r.pack?.id).toBe("cli-example");
  });

  it("reports unreadable YAML", () => {
    expect(loadPackFile("/nonexistent/pack.yaml").issues[0]?.message).toMatch(/cannot read YAML/);
  });
});
