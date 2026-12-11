// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 The agent-permission-packs Authors

import type { RiskClass } from "../model.js";

/**
 * One tool call observed against a throwaway target. State is a list of facts (for a folder, one
 * fact per line of each file and one per directory), so that keeping, adding and losing
 * information can be told apart without knowing what the tool meant to do.
 */
export interface Observation {
  before: string[];
  after: string[];
  /** Requests the server made to addresses the test controls (egress). */
  outbound?: string[];
  /** Access the call granted to someone (privilege). */
  granted?: string[];
}

export type Effect = "none" | "added" | "lost" | "outbound" | "granted";

const counts = (xs: string[]) => {
  const m = new Map<string, number>();
  for (const x of xs) m.set(x, (m.get(x) ?? 0) + 1);
  return m;
};

/** What the call did: facts added, facts lost (counting repeats), requests sent, access granted. */
export const effectsOf = (o: Observation): Effect[] => {
  const b = counts(o.before);
  const a = counts(o.after);
  const out: Effect[] = [];
  if ([...a].some(([k, n]) => n > (b.get(k) ?? 0))) out.push("added");
  if ([...b].some(([k, n]) => n > (a.get(k) ?? 0))) out.push("lost");
  if (o.outbound?.length) out.push("outbound");
  if (o.granted?.length) out.push("granted");
  return out.length ? out : ["none"];
};

const IMPLIES: Record<Effect, RiskClass> = {
  none: "read",
  added: "write",
  outbound: "egress",
  lost: "destructive",
  granted: "privilege",
};
const SEVERITY: RiskClass[] = ["read", "write", "egress", "destructive", "privilege"];

/** The class the most severe observed effect implies. */
export const impliedClass = (effects: Effect[]): RiskClass =>
  effects
    .map((e) => IMPLIES[e])
    .reduce((m, c) => (SEVERITY.indexOf(c) > SEVERITY.indexOf(m) ? c : m), "read" as RiskClass);

/**
 * confirmed: the behaviour shows exactly the pack's class. milder: the test did not show the class
 * (the call may not have reached the tool's worst case), so it proves nothing. stricter: the tool
 * did more than its class allows, so the class is wrong.
 */
export const judge = (
  packClass: RiskClass,
  implied: RiskClass,
): "confirmed" | "milder" | "stricter" => {
  const d = SEVERITY.indexOf(implied) - SEVERITY.indexOf(packClass);
  return d === 0 ? "confirmed" : d < 0 ? "milder" : "stricter";
};
