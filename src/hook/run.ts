// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 The agent-permission-packs Authors

// One tool call in, at most one decision out, in each agent's hook format.
// No output means "no opinion": the agent's normal permission flow decides, so a call the hook
// cannot place (not an MCP tool, no matching pack, a draft pack) is never silently allowed.
import type { Io } from "../cli/context.js";
import { type Decision, PROFILES, type ProfileName } from "../core/model.js";
import { parseToolName, resolvePack } from "./resolve.js";
import { type Table, lookup } from "./table.js";

/**
 * claude-code       Claude Code PreToolUse: allow, ask or deny.
 * codex-pre         Codex PreToolUse: deny only (Codex does not support ask there yet).
 * codex-permission  Codex PermissionRequest: allow skips the approval prompt, deny refuses it.
 */
export const HOOK_KINDS = ["claude-code", "codex-pre", "codex-permission"] as const;
export type HookKind = (typeof HOOK_KINDS)[number];

export interface HookOptions {
  profile: ProfileName;
  includeDrafts: boolean;
  /** Set when the configured profile was not valid; reported in every reason. */
  warning?: string;
}

/** Profile and draft settings from the environment: the Claude Code plugin option, then AAP_*. */
export const hookOptions = (env: Record<string, string | undefined>): HookOptions => {
  const raw = (env.CLAUDE_PLUGIN_OPTION_PROFILE || env.AAP_PROFILE || "standard").trim();
  const drafts = (env.CLAUDE_PLUGIN_OPTION_INCLUDE_DRAFTS || env.AAP_INCLUDE_DRAFTS || "")
    .trim()
    .toLowerCase();
  const includeDrafts = drafts === "true" || drafts === "1" || drafts === "yes";
  if ((PROFILES as readonly string[]).includes(raw))
    return { profile: raw as ProfileName, includeDrafts };
  // A mistyped profile must not loosen anything, so fall back to the strictest one.
  return {
    profile: "read-only",
    includeDrafts,
    warning: `profile '${raw}' is not one of ${PROFILES.join(", ")}; using read-only`,
  };
};

const VERB: Record<Decision, string> = { allow: "allowed", ask: "needs approval", deny: "blocked" };

export const runHook = (
  kind: HookKind,
  input: unknown,
  table: Table,
  io: Io,
  opts: HookOptions,
): string | undefined => {
  const toolName = (input as { tool_name?: unknown } | null)?.tool_name;
  if (typeof toolName !== "string") return undefined;
  const call = parseToolName(toolName);
  if (!call) return undefined;
  const agent = kind === "claude-code" ? "claude-code" : "codex";
  const cwd = (input as { cwd?: unknown }).cwd;
  const found = resolvePack(call, agent, table, typeof cwd === "string" ? { ...io, cwd } : io);
  if (!found.pack) return undefined;
  const { pack } = found;
  if (pack.status === "draft" && !opts.includeDrafts) return undefined;

  const { decision, known } = lookup(pack, opts.profile, call.tool);
  const reason = [
    `agent-permission-packs: ${call.tool} ${VERB[decision]} by the ${pack.name} pack`,
    `(${opts.profile} profile${known ? "" : "; a tool the pack does not list is treated as destructive"}).`,
    opts.warning ? `Warning: ${opts.warning}.` : "",
  ]
    .filter(Boolean)
    .join(" ");

  switch (kind) {
    case "claude-code":
      return JSON.stringify({
        hookSpecificOutput: {
          hookEventName: "PreToolUse",
          permissionDecision: decision,
          permissionDecisionReason: reason,
        },
      });
    case "codex-pre":
      return decision === "deny"
        ? JSON.stringify({
            hookSpecificOutput: {
              hookEventName: "PreToolUse",
              permissionDecision: "deny",
              permissionDecisionReason: reason,
            },
          })
        : undefined;
    case "codex-permission":
      if (decision === "ask") return undefined;
      return JSON.stringify({
        hookSpecificOutput: {
          hookEventName: "PermissionRequest",
          decision:
            decision === "allow" ? { behavior: "allow" } : { behavior: "deny", message: reason },
        },
      });
  }
};
