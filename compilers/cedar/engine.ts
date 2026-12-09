// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 The agent-permission-packs Authors

import * as cedar from "@cedar-policy/cedar-wasm/nodejs";

/** Split a policy file into single policies, so a decision can be traced to the policy that made it. */
export const splitPolicies = (text: string): string[] => {
  const r = cedar.policySetTextToParts(text);
  if (r.type !== "success")
    throw new Error(`invalid Cedar: ${r.errors.map((e) => e.message).join("; ")}`);
  return r.policies;
};

/** Parse-check a policy file with the official Cedar engine. Returns error messages. */
export const checkCedar = (text: string): string[] => {
  const r = cedar.checkParsePolicySet({ staticPolicies: text });
  return r.type === "success" ? [] : r.errors.map((e) => e.message);
};

export interface CedarRequest {
  principal: { type: string; id: string };
  action: { type: string; id: string };
  resource: { type: string; id: string };
  context: Record<string, unknown>;
  /** Entities in Cedar's JSON form, for dialects whose resources have parents or attributes. */
  entities?: unknown[];
}

/** Authorise with the real engine. Returns the decision and the texts of the policies that decided it. */
export const authorize = (
  text: string,
  req: CedarRequest,
): { decision: "allow" | "deny"; policies: string[] } => {
  const parts = splitPolicies(text);
  const ids = Object.fromEntries(parts.map((p, i) => [`p${i}`, p]));
  const { entities = [], ...rest } = req;
  const r = cedar.isAuthorized({
    ...rest,
    context: rest.context as never,
    policies: { staticPolicies: ids },
    entities: entities as never,
  });
  if (r.type !== "success")
    throw new Error(`Cedar authorisation failed: ${r.errors.map((e) => e.message).join("; ")}`);
  if (r.response.diagnostics.errors.length) {
    throw new Error(`Cedar evaluation errors: ${JSON.stringify(r.response.diagnostics.errors)}`);
  }
  return {
    decision: r.response.decision === "allow" ? "allow" : "deny",
    policies: r.response.diagnostics.reason.map((id) => ids[id] ?? ""),
  };
};
