// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 The awesome-agent-permissions Authors

// Format-preserving TOML edits through @decimalturn/toml-patch.
import { patch, stringify } from "@decimalturn/toml-patch";
import type { Doc } from "./doc.js";

const FORMAT = { bracketSpacing: false, inlineTableStart: 99 } as const;

const bareKey = (k: string): string => (/^[A-Za-z0-9_-]+$/.test(k) ? k : JSON.stringify(k));

/**
 * A new `[a.b]` section holding a table, for appending to a file that does not have it yet.
 * Written as sections rather than the inline tables toml-patch would produce at that depth.
 */
export const tomlSection = (path: string[], table: Doc): string => {
  const prefix = path.map(bareKey).join(".");
  const body = stringify(table, FORMAT)
    .split(/\r?\n/)
    .map((line) => {
      const m = /^\[(.+)\]$/.exec(line);
      return m ? `[${prefix}.${m[1]}]` : line;
    });
  // Drop headers of tables that only hold sub-tables ([x.tools] right before [x.tools.t]).
  const lines = [`[${prefix}]`, ...body];
  const kept = lines.filter((line, i) => {
    const m = /^\[(.+)\]$/.exec(line);
    if (!m) return true;
    const next = lines.slice(i + 1).find((l) => l.trim() !== "");
    return !(next?.startsWith(`[${m[1]}.`) && i > 0);
  });
  return `${kept
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim()}\n`;
};

/**
 * Patch the file to match the updated object, keeping comments and layout.
 * toml-patch cannot replace some nested inline tables in place; for those it is given the
 * change in two steps (remove the changed keys of the table, then add them back).
 */
export const patchToml = (
  text: string,
  updated: Doc,
  tablePath: string[],
  changedKeys: string[],
): string => {
  try {
    return patch(text, updated, FORMAT);
  } catch {
    // Copy only the objects on the way to the table, so every other value keeps its type.
    const without: Doc = { ...updated };
    let table = without;
    for (const k of tablePath) {
      table[k] = { ...(table[k] as Doc) };
      table = table[k] as Doc;
    }
    for (const k of changedKeys) delete table[k];
    return patch(patch(text, without, FORMAT), updated, FORMAT);
  }
};

export const appendSection = (text: string, section: string): string => {
  if (text.trim() === "") return section;
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  const body = text.replace(/\s+$/, "");
  return `${body}${eol}${eol}${section.replace(/\n/g, eol)}`;
};
