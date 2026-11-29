// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 The awesome-agent-permissions Authors

import {
  CANONICAL_PROFILES,
  type Decision,
  type Pack,
  type Profile,
  type ProfileName,
  RISK_CLASSES,
  type RiskClass,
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
