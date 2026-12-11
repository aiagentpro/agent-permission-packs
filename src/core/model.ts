// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 The agent-permission-packs Authors

/** The five risk classes. Order matters only for display. */
export const RISK_CLASSES = ["read", "write", "destructive", "privilege", "egress"] as const;
export type RiskClass = (typeof RISK_CLASSES)[number];

export const PROFILES = ["read-only", "standard", "full"] as const;
export type ProfileName = (typeof PROFILES)[number];

export const DECISIONS = ["allow", "ask", "deny"] as const;
export type Decision = (typeof DECISIONS)[number];

/** Higher is stricter. */
export const STRICTNESS: Record<Decision, number> = { allow: 0, ask: 1, deny: 2 };

export const stricter = (a: Decision, b: Decision): Decision =>
  STRICTNESS[a] >= STRICTNESS[b] ? a : b;

export interface Profile {
  allow?: RiskClass[];
  ask?: RiskClass[];
  deny?: RiskClass[];
}

/** The canonical matrix from the pack format. Packs may be stricter, never looser. */
export const CANONICAL_PROFILES: Record<ProfileName, Required<Profile>> = {
  "read-only": { allow: ["read"], ask: [], deny: ["write", "destructive", "privilege", "egress"] },
  standard: { allow: ["read"], ask: ["write", "egress"], deny: ["destructive", "privilege"] },
  full: { allow: ["read", "write"], ask: ["destructive", "privilege", "egress"], deny: [] },
};

/**
 * Where a class came from. "human": a person confirmed it. "tested": a behaviour test against the
 * real server showed exactly this class (evidence in the pack's behaviour.yaml). A verified pack
 * needs every tool human or tested. "assisted": classed or checked with AI assistance only.
 */
export type ActionSource =
  | "human"
  | "tested"
  | "assisted"
  | "annotation"
  | "heuristic"
  | "default"
  | "drift"
  | "tools-json";

export interface Action {
  class: RiskClass;
  tags?: string[];
  notes?: string;
  source?: ActionSource;
}

export interface ArgRule {
  in?: string[];
  not_in?: string[];
  matches?: string;
}

export type Constraint = { requires: "gateway-inspection" } & Record<string, ArgRule | string>;

export type DistributionType = "npm" | "pypi" | "docker" | "binary" | "remote";

export interface Distribution {
  type: DistributionType;
  package?: string;
  image?: string;
  url?: string;
  repo?: string;
  command?: string;
  /** Extra arguments used when starting the server (drafting, drift), such as an allowed folder. */
  args?: string;
  versions?: string;
}

export interface Pack {
  id: string;
  kind: "mcp" | "cli";
  name?: string;
  homepage?: string;
  server: { distributions: Distribution[] };
  /**
   * draft: classed by automation. checked: every class checked against the server's source with AI
   * assistance, not yet confirmed by a person. verified: a person confirmed every class.
   */
  status: "draft" | "checked" | "verified";
  /** For checked packs: the version and source files the classes were checked against. */
  checked_against?: string;
  verified_by?: string[];
  verified_by_author?: boolean;
  /** Verified (fully or partly) by behaviour tests: the pack's tested tools have evidence. */
  verified_by_tests?: boolean;
  tools?: Record<string, Action>;
  commands?: Record<string, Action>;
  profiles?: Record<ProfileName, Profile>;
  constraints?: Record<string, Constraint>;
}

/** Actions of a pack, whichever kind it is. */
export const actionsOf = (pack: Pack): Record<string, Action> =>
  (pack.kind === "cli" ? pack.commands : pack.tools) ?? {};

/** The arguments a constraint inspects (every key except `requires`). */
export const constraintArgs = (c: Constraint): [string, ArgRule][] =>
  Object.entries(c).filter(([k]) => k !== "requires") as [string, ArgRule][];
