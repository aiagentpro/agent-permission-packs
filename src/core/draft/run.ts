// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 The agent-permission-packs Authors

import { execFileSync } from "node:child_process";
import type { Distribution } from "../model.js";
import {
  type Draft,
  type DraftConfig,
  buildDraft,
  loadDraftConfig,
  rangeFrom,
  slugify,
} from "./build.js";
import {
  type ClientOptions,
  type ListResult,
  listToolsHttp,
  listToolsStdio,
} from "./mcp-client.js";
import { planSandbox } from "./sandbox.js";

export interface DraftFailure {
  id: string;
  reason:
    | "needs-credentials"
    | "crashed"
    | "timeout"
    | "login-required"
    | "unsupported"
    | "no-tools"
    | "error";
  message: string;
}

export const clientOptions = (config: DraftConfig, timeoutSeconds: number): ClientOptions => ({
  protocolVersion: config.mcp.protocol_version,
  clientName: config.mcp.client_name,
  clientVersion: "1",
  maxPages: config.mcp.max_pages,
  timeoutMs: timeoutSeconds * 1000,
});

export const failureReason = (message: string): DraftFailure["reason"] => {
  if (/needs a login|HTTP 40[13]/.test(message)) return "login-required";
  if (/timed out/.test(message)) return "timeout";
  if (/cannot sandbox/.test(message)) return "unsupported";
  if (/token|api[_ ]?key|credential|unauthori[sz]ed|required/i.test(message))
    return "needs-credentials";
  if (/exited with code/.test(message)) return "crashed";
  if (/lists no tools/.test(message)) return "no-tools";
  return "error";
};

/** Start the server in the sandbox and list its tools. Retries once with placeholder credentials. */
export const listInSandbox = async (
  d: Distribution,
  version: string,
  config: DraftConfig,
): Promise<ListResult> => {
  const attempt = async (env: Record<string, string>) => {
    const plan = planSandbox(d, version, config, env);
    try {
      for (const cmd of plan.setup) {
        execFileSync(cmd[0] as string, cmd.slice(1), {
          stdio: "ignore",
          timeout: config.sandbox.install_timeout_seconds * 1000,
        });
      }
      return await listToolsStdio(
        plan.run.command,
        plan.run.args,
        {},
        clientOptions(config, config.sandbox.start_timeout_seconds),
      );
    } finally {
      for (const cmd of plan.cleanup) {
        try {
          execFileSync(cmd[0] as string, cmd.slice(1), { stdio: "ignore" });
        } catch {
          /* best effort */
        }
      }
    }
  };
  try {
    return await attempt({});
  } catch (first) {
    if (failureReason((first as Error).message) === "timeout") throw first;
    return await attempt(config.sandbox.placeholder_env);
  }
};

export interface DraftRequest {
  distribution: Distribution;
  version?: string;
  id?: string;
  name?: string;
  headers?: Record<string, string>;
  allowLocal?: boolean;
  /** Fetch tools from this URL instead of the distribution's URL (local tests, proxies). */
  listUrl?: string;
}

/** Draft one server end to end. Remote servers are listed over HTTP; others run in the sandbox. */
export const draftServer = async (
  req: DraftRequest,
  config: DraftConfig = loadDraftConfig(),
): Promise<Draft> => {
  const d = req.distribution;
  const id = req.id ?? slugify(d.package ?? d.image ?? new URL(d.url ?? "https://x").hostname);
  let listed: ListResult;
  if (d.type === "remote") {
    listed = await listToolsHttp(
      req.listUrl ?? d.url ?? "",
      req.headers ?? {},
      clientOptions(config, config.sandbox.start_timeout_seconds),
      req.allowLocal,
    );
  } else {
    if (!req.version)
      throw new Error(
        "a version is needed to install the server, for example --server-version 1.2.3",
      );
    listed = await listInSandbox(d, req.version, config);
  }
  const versions = d.type === "remote" || !req.version ? undefined : rangeFrom(req.version, d.type);
  return buildDraft(
    {
      id,
      name: req.name ?? listed.serverName,
      distributions: [{ ...d, ...(versions ? { versions } : {}) }],
      tools: listed.tools,
      source: "sandbox",
      serverVersion: listed.serverVersion ?? req.version,
    },
    config,
  );
};
