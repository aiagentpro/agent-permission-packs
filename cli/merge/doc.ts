// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 The awesome-agent-permissions Authors

// Reading settings files and compiled snippets into plain objects, for either format.
import { isDeepStrictEqual } from "node:util";
import { parse as parseTomlText } from "@decimalturn/toml-patch";
import * as jsonc from "jsonc-parser";
import { type Dialect, tablePath } from "./dialects.js";

/** A problem with the user's file or the request. Messages never quote file contents. */
export class MergeError extends Error {}

export type Doc = Record<string, unknown>;

export const isObject = (v: unknown): v is Doc =>
  typeof v === "object" && v !== null && !Array.isArray(v) && !(v instanceof Date);

/** A copy with plain prototypes (the TOML parser builds null-prototype objects). */
const plain = (v: unknown): unknown => {
  if (Array.isArray(v)) return v.map(plain);
  if (v instanceof Date) return `${v.constructor.name}:${String(v)}`;
  if (isObject(v)) return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, plain(x)]));
  return v;
};

/** Deep equality of parsed values, ignoring key order and object prototypes. */
export const sameValue = (a: unknown, b: unknown): boolean => isDeepStrictEqual(plain(a), plain(b));

const lineCol = (text: string, offset: number): { line: number; column: number } => {
  const before = text.slice(0, offset);
  const line = before.split("\n").length;
  return { line, column: offset - before.lastIndexOf("\n") };
};

export const parseJson = (text: string, label: string, comments: boolean): Doc => {
  if (text.trim() === "") return {};
  const errors: jsonc.ParseError[] = [];
  const value = jsonc.parse(text, errors, {
    allowTrailingComma: comments,
    disallowComments: !comments,
  });
  const first = errors[0];
  if (first) {
    const { line, column } = lineCol(text, first.offset);
    throw new MergeError(
      `${label} is not valid JSON${comments ? " (comments are allowed)" : ""}: ${jsonc.printParseErrorCode(first.error)} at line ${line}, column ${column}; fix it first, nothing was written`,
    );
  }
  if (!isObject(value)) throw new MergeError(`${label} must hold a JSON object at the top level`);
  return value;
};

export const parseToml = (text: string, label: string): Doc => {
  if (text.trim() === "") return {};
  try {
    return parseTomlText(text) as Doc;
  } catch (err) {
    // The parser's message quotes the offending line, which may hold a secret: report the position only.
    const line = (err as { line?: unknown }).line;
    throw new MergeError(
      `${label} is not valid TOML${typeof line === "number" ? ` (line ${line})` : ""}; fix it first, nothing was written`,
    );
  }
};

export const parseDoc = (d: Dialect, text: string, label: string): Doc =>
  d.format === "json" ? parseJson(text, label, d.comments) : parseToml(text, label);

export const getAt = (doc: unknown, path: string[]): unknown => {
  let cur = doc;
  for (const key of path) {
    if (!isObject(cur)) return undefined;
    cur = cur[key];
  }
  return cur;
};

/** Set (or delete, with undefined) a value, creating parent objects as needed. */
export const setAt = (doc: Doc, path: string[], value: unknown): void => {
  let cur = doc;
  for (const key of path.slice(0, -1)) {
    const next = cur[key];
    if (!isObject(next)) {
      if (value === undefined) return;
      cur[key] = {};
    }
    cur = cur[key] as Doc;
  }
  const last = path[path.length - 1] as string;
  if (value === undefined) delete cur[last];
  else cur[last] = value;
};

/** The object that holds the pack's lists: the file root for json, the server table for toml. */
export const tableOf = (d: Dialect, doc: Doc, server: string, label: string): Doc | undefined => {
  if (d.format === "json") return doc;
  const t = getAt(doc, tablePath(d, server));
  if (t === undefined) return undefined;
  if (!isObject(t))
    throw new MergeError(`${label}: ${tablePath(d, server).join(".")} must be a table`);
  return t;
};

/** Every rule list of a dialect, read from a table. Missing lists are undefined. */
export const listsOf = (
  d: Dialect,
  table: Doc | undefined,
  label: string,
): Record<string, string[] | undefined> => {
  const out: Record<string, string[] | undefined> = {};
  for (const [name, spec] of Object.entries(d.lists)) {
    const v = table ? getAt(table, spec.path) : undefined;
    if (v !== undefined && (!Array.isArray(v) || v.some((x) => typeof x !== "string")))
      throw new MergeError(`${label}: ${spec.path.join(".")} must be a list of strings`);
    out[name] = v as string[] | undefined;
  }
  return out;
};
