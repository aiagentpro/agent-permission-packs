// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 The agent-permission-packs Authors

import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import type { RiskClass } from "../model.js";
import { validatePack } from "../validate.js";
import {
  buildDraft,
  loadDraftConfig,
  parseToolsJson,
  plainDashes,
  rangeFrom,
  slugify,
} from "./build.js";
import { SEVERITY, classifyTool, fromAnnotations, words } from "./classify.js";
import { failureReason } from "./run.js";

const h = loadDraftConfig().heuristics;
const cls = (name: string, annotations?: Record<string, boolean>) =>
  classifyTool({ name, annotations }, h);

describe("annotation classing (MCP spec defaults)", () => {
  it("classes readOnlyHint tools as read", () => {
    expect(fromAnnotations({ name: "x", annotations: { readOnlyHint: true } }).class).toBe("read");
  });
  it("defaults a non-read tool to destructive when destructiveHint is not set", () => {
    expect(fromAnnotations({ name: "x", annotations: { readOnlyHint: false } }).class).toBe(
      "destructive",
    );
  });
  it("classes explicit non-destructive tools as write, or egress when explicitly open-world", () => {
    expect(
      fromAnnotations({ name: "x", annotations: { readOnlyHint: false, destructiveHint: false } })
        .class,
    ).toBe("write");
    expect(
      fromAnnotations({
        name: "x",
        annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
      }).class,
    ).toBe("egress");
  });
  it("defaults tools without annotations to write", () => {
    expect(fromAnnotations({ name: "x" })).toMatchObject({ class: "write", source: "default" });
    expect(fromAnnotations({ name: "x", annotations: {} })).toMatchObject({
      class: "write",
      source: "default",
    });
  });
});

describe("name heuristics", () => {
  it("splits names into words", () => {
    expect(words("addCollaborator")).toEqual(["add", "collaborator"]);
    expect(words("repo.delete-branch_now")).toEqual(["repo", "delete", "branch", "now"]);
  });
  it("raises privilege, destructive and egress tools", () => {
    expect(cls("add_collaborator").class).toBe("privilege");
    expect(cls("createApiToken").class).toBe("privilege");
    expect(cls("drop_table").class).toBe("destructive");
    expect(cls("send_email").class).toBe("egress");
  });
  it("does not raise reads that only mention a sensitive noun", () => {
    expect(cls("list_members", { readOnlyHint: true }).class).toBe("read");
    expect(cls("get_permissions", { readOnlyHint: true }).class).toBe("read");
  });
  it("flags a name that conflicts with readOnlyHint", () => {
    const c = cls("delete_everything", { readOnlyHint: true });
    expect(c).toMatchObject({ class: "destructive", source: "heuristic" });
    expect(c.notes).toMatch(/conflicts with readOnlyHint/);
  });
  it("only ever raises a class", () => {
    const names = [
      "get_x",
      "delete_x",
      "add_member",
      "send_x",
      "create_x",
      "merge_pr",
      "update_role",
      "list_keys",
    ];
    const annotations: (Record<string, boolean> | undefined)[] = [
      undefined,
      { readOnlyHint: true },
      { readOnlyHint: false },
      { readOnlyHint: false, destructiveHint: false },
    ];
    for (const n of names) {
      for (const a of annotations) {
        const base = fromAnnotations({ name: n, annotations: a }).class as RiskClass;
        expect(SEVERITY[cls(n, a).class]).toBeGreaterThanOrEqual(SEVERITY[base]);
      }
    }
  });
});

describe("--from-tools-json", () => {
  const tools = [
    { name: "get_issue", annotations: { readOnlyHint: true } },
    { name: "create_issue", annotations: { readOnlyHint: false, destructiveHint: false } },
  ];
  it("accepts a tools/list result, a JSON-RPC response, a bare array and paginated pages", () => {
    expect(parseToolsJson(JSON.stringify({ tools }))).toHaveLength(2);
    expect(
      parseToolsJson(JSON.stringify({ jsonrpc: "2.0", id: 1, result: { tools } })),
    ).toHaveLength(2);
    expect(parseToolsJson(JSON.stringify(tools))).toHaveLength(2);
    expect(
      parseToolsJson(JSON.stringify([{ tools: [tools[0]] }, { tools: [tools[1]] }])),
    ).toHaveLength(2);
  });
  it("rejects malformed files with a clear message", () => {
    expect(() => parseToolsJson("{not json")).toThrow(/not valid JSON/);
    expect(() => parseToolsJson(JSON.stringify({ items: [] }))).toThrow(/tools\/list result/);
    expect(() => parseToolsJson(JSON.stringify({ tools: [{ description: "x" }] }))).toThrow(
      /tool 0 has no name/,
    );
    expect(() => parseToolsJson(JSON.stringify({ tools: [tools[0], tools[0]] }))).toThrow(
      /appears twice/,
    );
  });
});

describe("buildDraft", () => {
  const draft = buildDraft({
    id: slugify("@acme/tracker-mcp"),
    distributions: [{ type: "remote", url: "https://mcp.acme.example/mcp" }],
    source: "tools-json",
    serverVersion: "1.4.0",
    tools: [
      { name: "get_ticket", annotations: { readOnlyHint: true } },
      { name: "create_ticket" },
      { name: "delete_ticket", annotations: { readOnlyHint: false } },
      { name: "invite_member" },
      {
        name: "send_message",
        annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
      },
    ],
  });

  it("refuses a server that lists no tools, rather than writing an invalid pack", () => {
    expect(() =>
      buildDraft({
        id: "empty",
        distributions: [{ type: "remote", url: "https://mcp.empty.example/mcp" }],
        source: "sandbox",
        tools: [],
      }),
    ).toThrow(/lists no tools/);
    expect(failureReason("server lists no tools")).toBe("no-tools");
  });

  it("writes a valid draft pack labelled as a draft", () => {
    expect(draft.pack.id).toBe("acme-tracker-mcp");
    expect(draft.yaml).toMatch(
      /^# DRAFT generated by agent-permission-packs draft from a saved tools\/list response \(server 1\.4\.0\)/,
    );
    expect(validatePack("pack.yaml", parse(draft.yaml)).issues).toEqual([]);
    expect(draft.pack.status).toBe("draft");
  });

  it("records where each class came from", () => {
    expect(draft.pack.tools?.get_ticket).toMatchObject({ class: "read", source: "tools-json" });
    expect(draft.pack.tools?.create_ticket).toMatchObject({ class: "write", source: "default" });
    expect(draft.pack.tools?.invite_member).toMatchObject({
      class: "privilege",
      source: "heuristic",
    });
  });

  it("generates one starter case per class present plus an unknown-tool case", () => {
    expect(draft.cases.map((c) => c.tool)).toEqual([
      "get_ticket",
      "create_ticket",
      "delete_ticket",
      "invite_member",
      "send_message",
      "__unknown_tool__",
    ]);
    expect(parse(draft.testsYaml).cases).toHaveLength(6);
  });
});

describe("plainDashes", () => {
  it("turns en and em dashes in server names into plain hyphens", () => {
    expect(plainDashes("AgentTrust \u2014 Identity & Trust")).toBe("AgentTrust - Identity & Trust");
    expect(plainDashes("2020\u20132026")).toBe("2020 - 2026");
    expect(plainDashes("plain-name")).toBe("plain-name");
  });
});

describe("rangeFrom", () => {
  it("bounds a drafted version to its major release", () => {
    expect(rangeFrom("2.3.0")).toBe(">=2.3.0 <3.0.0");
    expect(rangeFrom("v0.9.1")).toBe(">=0.9.1 <1.0.0");
  });

  it("writes a PEP 440 specifier for PyPI servers", () => {
    expect(rangeFrom("2026.11.27", "pypi")).toBe(">=2026.11.27,<2027.0.0");
    expect(rangeFrom("1.2.0", "pypi")).toBe(">=1.2.0,<2.0.0");
    expect(rangeFrom("1.2.0", "npm")).toBe(">=1.2.0 <2.0.0");
  });
});
