// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 The awesome-agent-permissions Authors

import type { ActionSource, RiskClass } from "../model.js";

/** MCP tool annotations (only the hints used for classing). */
export interface ToolAnnotations {
  readOnlyHint?: boolean;
  destructiveHint?: boolean;
  idempotentHint?: boolean;
  openWorldHint?: boolean;
  title?: string;
}

export interface McpTool {
  name: string;
  description?: string;
  annotations?: ToolAnnotations;
}

export interface Heuristics {
  destructive: { verbs: string[] };
  privilege: { verbs: string[]; nouns: string[] };
  egress: { verbs: string[] };
}

/** Order used when a heuristic may raise a class. */
export const SEVERITY: Record<RiskClass, number> = {
  read: 0,
  write: 1,
  egress: 2,
  destructive: 3,
  privilege: 4,
};

export interface Classification {
  class: RiskClass;
  source: ActionSource;
  notes?: string;
}

/** Split a tool name into lower-case words: snake, kebab, dotted and camelCase. */
export const words = (name: string): string[] =>
  name
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .split(/[\s_.\-/]+/)
    .filter(Boolean)
    .map((w) => w.toLowerCase());

const hasAny = (ws: string[], list: string[]) => ws.find((w) => list.includes(w));

/**
 * Class from annotations, following the MCP spec defaults:
 * readOnlyHint true is read; otherwise destructiveHint defaults to true.
 * openWorldHint is used only when explicitly true (its spec default would make almost every tool egress).
 * A tool with no annotations at all is write, so the read-only profile stays safe.
 */
export const fromAnnotations = (t: McpTool): Classification => {
  const a = t.annotations;
  if (
    !a ||
    (a.readOnlyHint === undefined &&
      a.destructiveHint === undefined &&
      a.openWorldHint === undefined)
  ) {
    return { class: "write", source: "default", notes: "no annotations; defaulted to write" };
  }
  if (a.readOnlyHint === true) return { class: "read", source: "annotation" };
  if (a.destructiveHint !== false) {
    return {
      class: "destructive",
      source: "annotation",
      notes:
        a.destructiveHint === undefined
          ? "not read-only and destructiveHint not set (spec default is destructive)"
          : undefined,
    };
  }
  if (a.openWorldHint === true) return { class: "egress", source: "annotation" };
  return { class: "write", source: "annotation" };
};

/** Name heuristics. They may raise a class, never lower it. */
export const heuristicClass = (
  name: string,
  h: Heuristics,
): { class: RiskClass; word: string } | undefined => {
  const ws = words(name);
  const pv = hasAny(ws, h.privilege.verbs);
  const pn = hasAny(ws, h.privilege.nouns);
  if (pv && pn) return { class: "privilege", word: `${pv} ${pn}` };
  const d = hasAny(ws, h.destructive.verbs);
  if (d) return { class: "destructive", word: d };
  const e = hasAny(ws, h.egress.verbs);
  if (e) return { class: "egress", word: e };
  return undefined;
};

export const classifyTool = (t: McpTool, h: Heuristics): Classification => {
  const base = fromAnnotations(t);
  const raised = heuristicClass(t.name, h);
  if (raised && SEVERITY[raised.class] > SEVERITY[base.class]) {
    const conflict = t.annotations?.readOnlyHint === true ? "; conflicts with readOnlyHint" : "";
    return {
      class: raised.class,
      source: "heuristic",
      notes: `heuristic: ${raised.class} keyword '${raised.word}'${conflict}`,
    };
  }
  return base;
};
