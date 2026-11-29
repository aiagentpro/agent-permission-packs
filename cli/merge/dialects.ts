// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 The awesome-agent-permissions Authors

import { loadConfig } from "../package.js";

export type Effect = "allow" | "ask" | "deny";

export interface ListSpec {
  path: string[];
  effect: Effect;
  /** A non-empty list blocks everything not in it (Codex enabled_tools). */
  allowlist?: boolean;
}

export interface DangerSpec {
  path: string[];
  equals: unknown;
  message: string;
}

/** How one agent target's settings file is merged. Loaded from config/merge.yaml. */
export interface Dialect {
  id: string;
  format: "json" | "toml";
  comments: boolean;
  table: string[];
  lists: Record<string, ListSpec>;
  rule: string;
  serverWide: string[];
  wildcard: string;
  scalars: string[];
  perToolTable?: string;
  dangerous: DangerSpec[];
}

const fail = (id: string, msg: string): never => {
  throw new Error(`config/merge.yaml: targets.${id}: ${msg}`);
};

const strings = (v: unknown, id: string, field: string): string[] => {
  if (v === undefined) return [];
  if (!Array.isArray(v) || v.some((x) => typeof x !== "string"))
    return fail(id, `${field} must be a list of strings`);
  return v as string[];
};

const toDialect = (id: string, raw: Record<string, unknown>): Dialect => {
  const format = raw.format;
  if (format !== "json" && format !== "toml") fail(id, "format must be json or toml");
  if (typeof raw.rule !== "string" || !raw.rule.includes("{tool}"))
    fail(id, "rule must be a string containing {tool}");
  const lists: Record<string, ListSpec> = {};
  const rawLists = raw.lists as Record<string, Record<string, unknown>> | undefined;
  if (!rawLists || typeof rawLists !== "object") fail(id, "lists is required");
  for (const [name, l] of Object.entries(rawLists ?? {})) {
    const path = strings(l.path, id, `lists.${name}.path`);
    if (!path.length) fail(id, `lists.${name}.path is required`);
    if (l.effect !== "allow" && l.effect !== "ask" && l.effect !== "deny")
      fail(id, `lists.${name}.effect must be allow, ask or deny`);
    lists[name] = { path, effect: l.effect as Effect, allowlist: l.allowlist === true };
  }
  const dangerous = ((raw.dangerous as unknown[]) ?? []).map((d, i) => {
    const o = d as Record<string, unknown>;
    if (typeof o.message !== "string") fail(id, `dangerous.${i}.message is required`);
    return {
      path: strings(o.path, id, `dangerous.${i}.path`),
      equals: o.equals,
      message: o.message as string,
    };
  });
  const table = strings(raw.table, id, "table");
  if (format === "toml" && !table.length) fail(id, "toml targets need a table");
  return {
    id,
    format: format as Dialect["format"],
    comments: raw.comments === true,
    table,
    lists,
    rule: raw.rule as string,
    serverWide: strings(raw.server_wide, id, "server_wide"),
    wildcard: typeof raw.wildcard === "string" ? raw.wildcard : "*",
    scalars: strings(raw.scalars, id, "scalars"),
    perToolTable: typeof raw.per_tool_table === "string" ? raw.per_tool_table : undefined,
    dangerous,
  };
};

let cache: Record<string, Dialect> | undefined;

/** Every merge dialect from config/merge.yaml. */
export const loadDialects = (): Record<string, Dialect> => {
  if (!cache) {
    const targets = loadConfig("merge.yaml").targets as Record<string, Record<string, unknown>>;
    cache = Object.fromEntries(
      Object.entries(targets ?? {}).map(([id, t]) => [id, toDialect(id, t)]),
    );
  }
  return cache;
};

export const dialectFor = (id: string, dialects = loadDialects()): Dialect => {
  const d = dialects[id];
  if (!d)
    throw new Error(
      `no merge rules for target '${id}'; known: ${Object.keys(dialects).join(", ")}`,
    );
  return d;
};

export const parseDialect = toDialect;

/** The rule that names one tool of one server, e.g. mcp__github__push_files. */
export const ruleFor = (d: Dialect, server: string, tool: string): string =>
  d.rule.replaceAll("{server}", server).replaceAll("{tool}", tool);

/** The table path in a toml file, e.g. [mcp_servers, github]. */
export const tablePath = (d: Dialect, server: string): string[] =>
  d.table.map((p) => p.replaceAll("{server}", server));
