// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 The agent-permission-packs Authors

import { RISK_CLASSES } from "../../../src/core/model.js";

export interface Applied {
  text: string;
  confirmed: number;
  changed: string[];
  unknown: string[];
  /** Tools still not confirmed by a person or a behaviour test. */
  left: number;
  verified: boolean;
}

const quote = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * Apply one pack's review answers to its pack.yaml text, keeping its comments and layout.
 * An answer is "ok" (the class stands) or the class the reviewer chose instead.
 */
export const applyDecision = (
  text: string,
  answers: Record<string, string>,
  reviewer: string,
): Applied => {
  let out = text;
  let confirmed = 0;
  const changed: string[] = [];
  const unknown: string[] = [];
  for (const [tool, answer] of Object.entries(answers)) {
    if (answer !== "ok" && !(RISK_CLASSES as readonly string[]).includes(answer))
      throw new Error(`${tool}: "${answer}" is not a class`);
    const re = new RegExp(
      `^(  ${quote(tool)}: \\{ class: )(\\w+)(.*)source: \\w[\\w-]*( \\})$`,
      "m",
    );
    const m = re.exec(out);
    if (!m) {
      unknown.push(tool);
      continue;
    }
    const cls = answer === "ok" ? (m[2] as string) : answer;
    if (cls !== m[2]) changed.push(`${tool}: ${m[2]} to ${cls}`);
    out = out.replace(re, `$1${cls}$3source: human$4`);
    confirmed++;
  }
  if (confirmed) {
    const by = /^verified_by: \[(.*)\]$/m.exec(out);
    if (!by) out = out.replace(/^(status: \w+)$/m, `$1\nverified_by: [${reviewer}]`);
    else {
      const names = (by[1] as string)
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
      if (!names.includes(reviewer))
        out = out.replace(by[0], `verified_by: [${[...names, reviewer].join(", ")}]`);
    }
  }
  const sources = [...out.matchAll(/^ {2}\S+: \{.*source: (\w[\w-]*) \}$/gm)].map((m) => m[1]);
  const left = sources.filter((s) => s !== "human" && s !== "tested").length;
  const verified = sources.length > 0 && left === 0;
  if (verified) {
    out = out.replace(/^status: (draft|checked)$/m, "status: verified");
    if (sources.includes("tested") && !/^verified_by_tests: true$/m.test(out))
      out = out.replace(/^(verified_by: \[.*\])$/m, "$1\nverified_by_tests: true");
    out = out.replace(
      /^# Classes were checked with AI assistance.*$/m,
      "# Every class is confirmed by a person (source: human) or a behaviour test (source: tested).",
    );
  }
  return { text: out, confirmed, changed, unknown, left, verified };
};
