// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 The agent-permission-packs Authors

// The decision table a hook looks tool calls up in. It is computed from the packs by the
// reference decide() engine, so a hook never decides anything the compiled outputs would not.
import type { ScanConfig } from "../cli/scan/sources.js";
import { decide } from "../core/decide.js";
import {
  type Decision,
  type Distribution,
  PROFILES,
  type Pack,
  type ProfileName,
  actionsOf,
} from "../core/model.js";

/** One letter per profile, in PROFILES order: a = allow, q = ask, d = deny. */
export type Letters = string;

export interface TablePack {
  id: string;
  name: string;
  status: Pack["status"];
  distributions: Distribution[];
  /** Decisions for each listed tool. */
  tools: Record<string, Letters>;
  /** Decisions for a tool the pack does not list (treated as destructive). */
  unknown: Letters;
}

export interface Table {
  /** Package version the table was built from. */
  version: string;
  profiles: readonly ProfileName[];
  /** Where to find each agent's MCP server definitions (config/scan.yaml). */
  scan: ScanConfig;
  packs: TablePack[];
}

const LETTER: Record<Decision, string> = { allow: "a", ask: "q", deny: "d" };
const DECISION: Record<string, Decision> = { a: "allow", q: "ask", d: "deny" };

const letters = (pack: Pack, tool: string): Letters =>
  PROFILES.map((p) => LETTER[decide(pack, p, tool).decision]).join("");

/** A name no pack lists, to read the decision for unknown tools from the engine itself. */
const UNKNOWN_PROBE = "\u0000unknown";

export const buildTable = (packs: Pack[], version: string, scan: ScanConfig): Table => ({
  version,
  profiles: PROFILES,
  scan,
  packs: packs
    .filter((p) => p.kind === "mcp")
    .sort((a, b) => a.id.localeCompare(b.id))
    .map((pack) => ({
      id: pack.id,
      name: pack.name ?? pack.id,
      status: pack.status,
      distributions: pack.server.distributions,
      tools: Object.fromEntries(
        Object.keys(actionsOf(pack))
          .sort()
          .map((t) => [t, letters(pack, t)]),
      ),
      unknown: letters(pack, UNKNOWN_PROBE),
    })),
});

/** The decision for one tool in one profile. */
export const lookup = (
  pack: TablePack,
  profile: ProfileName,
  tool: string,
): { decision: Decision; known: boolean } => {
  const i = PROFILES.indexOf(profile);
  const known = Object.hasOwn(pack.tools, tool);
  const code = (known ? pack.tools[tool] : pack.unknown)?.[i];
  const decision = code ? DECISION[code] : undefined;
  if (!decision) throw new Error(`decision table has no entry for ${pack.id}/${tool}`);
  return { decision, known };
};
