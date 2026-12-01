// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 The agent-permission-packs Authors

import {
  CANONICAL_PROFILES,
  type Decision,
  type Pack,
  type Profile,
  type ProfileName,
  RISK_CLASSES,
  type RiskClass,
  actionsOf,
} from "./model.js";

/** Decision a profile gives a class, or undefined when the class is not placed. */
export const classDecision = (profile: Profile, cls: RiskClass): Decision | undefined => {
  if (profile.deny?.includes(cls)) return "deny";
  if (profile.ask?.includes(cls)) return "ask";
  if (profile.allow?.includes(cls)) return "allow";
  return undefined;
};

/** Effective profile for a pack: the pack's own, or the canonical matrix. */
export const profileOf = (pack: Pack, name: ProfileName): Profile =>
  pack.profiles?.[name] ?? CANONICAL_PROFILES[name];

/** Full class-to-decision table for a profile. Unplaced classes are denied. */
export const decisionTable = (pack: Pack, name: ProfileName): Record<RiskClass, Decision> => {
  const p = profileOf(pack, name);
  return Object.fromEntries(RISK_CLASSES.map((c) => [c, classDecision(p, c) ?? "deny"])) as Record<
    RiskClass,
    Decision
  >;
};

export interface ProfileSummary {
  allow: number;
  ask: number;
  deny: number;
  total: number;
}

/** How many of a pack's tools a profile allows, asks about and denies. */
export const profileSummary = (pack: Pack, name: ProfileName): ProfileSummary => {
  const table = decisionTable(pack, name);
  const s: ProfileSummary = { allow: 0, ask: 0, deny: 0, total: 0 };
  for (const a of Object.values(actionsOf(pack))) {
    s[table[a.class]]++;
    s.total++;
  }
  return s;
};

/**
 * A hint when standard, the everyday profile, blocks most of a server (a browser, say, where
 * nearly every action can change things). Read-only and full are deliberate choices: no hint.
 */
export const profileAdvice = (pack: Pack, name: ProfileName): string | undefined => {
  if (name !== "standard") return undefined;
  const s = profileSummary(pack, name);
  if (s.deny * 2 <= s.total) return undefined;
  return `standard denies ${s.deny} of ${s.total} tools, so most of this server is blocked. To use it, --profile full asks you before each of those tools instead of blocking them.`;
};
