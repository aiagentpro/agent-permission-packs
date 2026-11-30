// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 The awesome-agent-permissions Authors

/** Text safe inside a Markdown table cell. */
export const cell = (s: string): string => s.replace(/\|/g, "\\|").replace(/\r?\n/g, " ");

/** Inline code that survives backticks in the value. */
export const code = (s: string): string => (s.includes("`") ? `\`\` ${s} \`\`` : `\`${s}\``);

/** A fenced block whose fence is longer than any backtick run in the body. */
export const fence = (lang: string, body: string): string => {
  const longest = Math.max(2, ...[...body.matchAll(/`+/g)].map((m) => m[0].length));
  const f = "`".repeat(longest + 1);
  return `${f}${lang}\n${body.replace(/\n+$/, "")}\n${f}`;
};

export const table = (head: string[], rows: string[][], align?: ("l" | "r")[]): string => {
  const sep = head.map((_, i) => (align?.[i] === "r" ? "---:" : "---"));
  return [head, sep, ...rows].map((r) => `| ${r.join(" | ")} |`).join("\n");
};

export interface RegionResult {
  text: string;
  changed: boolean;
}

/** Replace the text between <!-- name:start --> and <!-- name:end -->, keeping the markers. */
export const replaceRegion = (doc: string, name: string, body: string): RegionResult => {
  const start = `<!-- ${name}:start -->`;
  const end = `<!-- ${name}:end -->`;
  const i = doc.indexOf(start);
  const j = doc.indexOf(end);
  if (i < 0 || j < 0 || j < i) throw new Error(`README has no ${start} ... ${end} region`);
  const text = `${doc.slice(0, i + start.length)}\n${body.replace(/\n+$/, "")}\n${doc.slice(j)}`;
  return { text, changed: text !== doc };
};
