// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 The awesome-agent-permissions Authors

// Text-level JSON edits that keep key order, indentation and comments (JSONC).
import * as jsonc from "jsonc-parser";
import { type ListPlan, listChanged } from "./rules.js";

const INDENT = 2;

const options = (text: string): jsonc.ModificationOptions => ({
  formattingOptions: {
    insertSpaces: true,
    tabSize: INDENT,
    eol: text.includes("\r\n") ? "\r\n" : "\n",
  },
});

const apply = (text: string, path: jsonc.JSONPath, value: unknown, insert = false): string =>
  jsonc.applyEdits(
    text,
    jsonc.modify(text, path, value, { ...options(text), isArrayInsertion: insert }),
  );

const arrayNode = (text: string, path: string[]): jsonc.Node => {
  const tree = jsonc.parseTree(text, [], { allowTrailingComma: true });
  const node = tree && jsonc.findNodeAtLocation(tree, path);
  if (!node || node.type !== "array" || !node.children)
    throw new Error(`internal: no array at ${path.join(".")}`);
  return node;
};

const cut = (text: string, from: number, to: number): string =>
  text.slice(0, from) + text.slice(to);

/**
 * Remove one array element, keeping comments that sit next to its neighbours
 * (jsonc-parser's own removal also drops a comment that trails the previous element).
 */
export const removeElement = (text: string, path: string[], index: number): string => {
  const arr = arrayNode(text, path);
  const items = arr.children as jsonc.Node[];
  const el = items[index] as jsonc.Node;
  if (items.length === 1) return apply(text, path, []);
  const elEnd = el.offset + el.length;
  if (index < items.length - 1)
    return cut(text, el.offset, (items[index + 1] as jsonc.Node).offset);

  const prev = items[index - 1] as jsonc.Node;
  const prevEnd = prev.offset + prev.length;
  const trailing = /^\s*,/.exec(text.slice(elEnd));
  let lineStart = text.lastIndexOf("\n", el.offset - 1);
  const ownLine = lineStart >= prevEnd && text.slice(lineStart + 1, el.offset).trim() === "";
  if (ownLine && text[lineStart - 1] === "\r") lineStart -= 1;
  if (trailing) {
    // [a, b,] -> [a,]: the previous comma becomes the trailing one.
    return cut(text, ownLine ? lineStart : el.offset, elEnd + trailing[0].length);
  }
  const comma = text.indexOf(",", prevEnd);
  if (!ownLine) return cut(text, comma, elEnd);
  return cut(cut(text, lineStart, elEnd), comma, comma + 1);
};

const insertAt = (text: string, at: number, s: string): string =>
  text.slice(0, at) + s + text.slice(at);

/**
 * Append one string to an array, in the array's own layout (one item per line or inline,
 * with or without a trailing comma), after any comment on the last item's line.
 */
export const appendElement = (text: string, path: string[], value: string): string => {
  const arr = arrayNode(text, path);
  const items = arr.children as jsonc.Node[];
  const last = items[items.length - 1];
  if (!last) return apply(text, [...path, 0], value, true);
  const v = JSON.stringify(value);
  const lastEnd = last.offset + last.length;
  const close = arr.offset + arr.length - 1;
  const trailing = /^\s*,/.exec(text.slice(lastEnd));
  const afterComma = trailing ? lastEnd + trailing[0].length : lastEnd;
  const lineStart = text.lastIndexOf("\n", last.offset - 1);
  const indent = text.slice(lineStart + 1, last.offset);
  const multiLine = indent.trim() === "" && text.slice(lastEnd, close).includes("\n");
  if (!multiLine)
    return trailing ? insertAt(text, afterComma, ` ${v},`) : insertAt(text, lastEnd, `, ${v}`);
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  let lineEnd = text.indexOf("\n", afterComma);
  if (text[lineEnd - 1] === "\r") lineEnd -= 1;
  if (trailing) return insertAt(text, lineEnd, `${eol}${indent}${v},`);
  return insertAt(insertAt(text, lineEnd, `${eol}${indent}${v}`), lastEnd, ",");
};

/** Apply list plans to JSON text. */
export const editJson = (text: string, plans: ListPlan[]): string => {
  let out = text;
  for (const l of plans) {
    if (!listChanged(l)) continue;
    if (l.after === undefined) {
      out = apply(out, l.path, undefined);
      continue;
    }
    if (l.before === undefined) {
      out = apply(out, l.path, l.after);
      continue;
    }
    for (let i = l.keep.length - 1; i >= 0; i--)
      if (!l.keep[i]) out = removeElement(out, l.path, i);
    for (const rule of l.append) out = appendElement(out, l.path, rule);
  }
  return out;
};

export const newJsonText = (doc: unknown): string => `${JSON.stringify(doc, null, INDENT)}\n`;
