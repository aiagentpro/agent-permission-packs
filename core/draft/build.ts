// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 The agent-permission-packs Authors

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parse as parseYaml } from "yaml";
import { decide } from "../decide.js";
import { type Action, type Distribution, type Pack, RISK_CLASSES } from "../model.js";
import type { TestCase } from "../tests-file.js";
import { validatePack } from "../validate.js";
import { type Heuristics, type McpTool, classifyTool } from "./classify.js";

export interface DraftConfig {
  heuristics: Heuristics;
  sandbox: {
    images: Record<string, string>;
    memory: string;
    cpus: string;
    install_timeout_seconds: number;
    start_timeout_seconds: number;
    placeholder_env: Record<string, string>;
  };
  mcp: { protocol_version: string; client_name: string; max_pages: number };
}

const here = dirname(fileURLToPath(import.meta.url));

export const loadDraftConfig = (): DraftConfig => {
  for (const p of [
    join(here, "../../config/draft.yaml"),
    join(here, "../../../config/draft.yaml"),
  ]) {
    try {
      return parseYaml(readFileSync(p, "utf8")) as DraftConfig;
    } catch {
      /* try next */
    }
  }
  throw new Error("config/draft.yaml not found");
};

/**
 * Accept a saved tools/list result in any common shape: {tools: [...]}, a JSON-RPC response
 * {result: {tools}}, a bare array of tools, or an array of pages.
 */
export const parseToolsJson = (text: string): McpTool[] => {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch (e) {
    throw new Error(`tools JSON is not valid JSON: ${(e as Error).message}`);
  }
  const pages =
    Array.isArray(data) && data.every((p) => p && typeof p === "object" && "tools" in p)
      ? data
      : [data];
  const tools: McpTool[] = [];
  for (const page of pages) {
    const p = page as Record<string, unknown>;
    const list = Array.isArray(page)
      ? page
      : Array.isArray(p.tools)
        ? p.tools
        : Array.isArray((p.result as Record<string, unknown> | undefined)?.tools)
          ? ((p.result as Record<string, unknown>).tools as unknown[])
          : undefined;
    if (!list) throw new Error('tools JSON must be a tools/list result: {"tools": [...]}');
    for (const [i, t] of list.entries()) {
      if (
        !t ||
        typeof t !== "object" ||
        typeof (t as McpTool).name !== "string" ||
        !(t as McpTool).name
      ) {
        throw new Error(`tool ${i} has no name`);
      }
      tools.push(t as McpTool);
    }
  }
  const seen = new Set<string>();
  for (const t of tools) {
    if (seen.has(t.name)) throw new Error(`tool '${t.name}' appears twice`);
    seen.add(t.name);
  }
  if (!tools.length) throw new Error("tools JSON lists no tools");
  return tools;
};

/**
 * A version range from the drafted version up to the next major: 2.3.0 gives ">=2.3.0 <3.0.0".
 * PyPI ranges are PEP 440 specifiers, whose clauses are joined with a comma: ">=2.3.0,<3.0.0".
 */
export const rangeFrom = (version: string, type?: string): string => {
  const m = /^v?(\d+)\.(\d+)\.(\d+)/.exec(version);
  const sep = type === "pypi" ? "," : " ";
  return m ? `>=${m[1]}.${m[2]}.${m[3]}${sep}<${Number(m[1]) + 1}.0.0` : `>=${version}`;
};

/** Plain hyphens for en and em dashes in names that come from servers or registries (repository style). */
export const plainDashes = (s: string): string => s.replace(/\s*[\u2013\u2014]\s*/g, " - ");

export const slugify = (s: string): string =>
  s
    .toLowerCase()
    .replace(/^@/, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 63) || "server";

export interface DraftInput {
  id: string;
  name?: string;
  distributions: Distribution[];
  tools: McpTool[];
  source: "sandbox" | "tools-json";
  serverVersion?: string;
}

export interface Draft {
  pack: Pack;
  cases: TestCase[];
  yaml: string;
  testsYaml: string;
}

const q = (s: string) => JSON.stringify(s);

export const packToYaml = (pack: Pack, comment: string[]): string => {
  const lines = [...comment.map((c) => `# ${c}`), `id: ${pack.id}`, `kind: ${pack.kind}`];
  if (pack.name) lines.push(`name: ${q(pack.name)}`);
  lines.push("server:", "  distributions:");
  for (const d of pack.server.distributions) {
    const parts = Object.entries(d).map(([k, v]) => `${k}: ${q(String(v))}`);
    lines.push(`    - { ${parts.join(", ")} }`);
  }
  lines.push(`status: ${pack.status}`, "tools:");
  for (const [name, a] of Object.entries(pack.tools ?? {}).sort(([x], [y]) => x.localeCompare(y))) {
    const parts = [`class: ${a.class}`];
    if (a.notes) parts.push(`notes: ${q(a.notes)}`);
    if (a.source) parts.push(`source: ${a.source}`);
    lines.push(`  ${/^[A-Za-z0-9_-]+$/.test(name) ? name : q(name)}: { ${parts.join(", ")} }`);
  }
  return `${lines.join("\n")}\n`;
};

/** Build a draft pack and starter tests from a server's tool list. */
export const buildDraft = (input: DraftInput, config: DraftConfig = loadDraftConfig()): Draft => {
  // A pack needs at least one tool; an empty list usually means the server hid its tools without a login.
  if (!input.tools.length) throw new Error("server lists no tools");
  const tools: Record<string, Action> = {};
  for (const t of input.tools) {
    const c = classifyTool(t, config.heuristics);
    tools[t.name] = {
      class: c.class,
      source: input.source === "tools-json" && c.source === "annotation" ? "tools-json" : c.source,
      ...(c.notes ? { notes: c.notes } : {}),
    };
  }
  const pack: Pack = {
    id: input.id,
    kind: "mcp",
    ...(input.name ? { name: plainDashes(input.name) } : {}),
    server: { distributions: input.distributions },
    status: "draft",
    tools,
  };
  const checked = validatePack("draft", pack);
  if (!checked.pack)
    throw new Error(
      `draft is invalid: ${checked.issues.map((i) => `${i.path}: ${i.message}`).join("; ")}`,
    );

  const cases: TestCase[] = [];
  for (const cls of RISK_CLASSES) {
    const tool = Object.keys(tools)
      .sort()
      .find((n) => tools[n]?.class === cls);
    if (!tool) continue;
    cases.push({ profile: "read-only", tool, expect: decide(pack, "read-only", tool).decision });
  }
  cases.push({ profile: "standard", tool: "__unknown_tool__", expect: "deny" });

  const comment = [
    `DRAFT generated by agent-permission-packs draft from ${input.source === "tools-json" ? "a saved tools/list response" : "a sandboxed tools/list call"}${input.serverVersion ? ` (server ${input.serverVersion})` : ""}.`,
    "Classes come from MCP annotations and name heuristics. Review every tool before marking this pack verified.",
  ];
  const testsYaml = `# Starter cases generated with the draft. Add hand-written cases for every class before verifying.\ncases:\n${cases
    .map((c) => `  - { profile: ${c.profile}, tool: ${c.tool}, expect: ${c.expect} }`)
    .join("\n")}\n`;
  return { pack, cases, yaml: packToYaml(pack, comment), testsYaml };
};
