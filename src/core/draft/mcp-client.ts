// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 The agent-permission-packs Authors

import { spawn } from "node:child_process";
import { isIP } from "node:net";
import type { McpTool } from "./classify.js";

export interface ListResult {
  tools: McpTool[];
  serverName?: string;
  serverVersion?: string;
}

export interface ClientOptions {
  protocolVersion: string;
  clientName: string;
  clientVersion: string;
  maxPages: number;
  timeoutMs: number;
}

type Rpc = {
  jsonrpc: "2.0";
  id?: number;
  method?: string;
  result?: Record<string, unknown>;
  error?: { message: string };
};

const initParams = (o: ClientOptions) => ({
  protocolVersion: o.protocolVersion,
  capabilities: {},
  clientInfo: { name: o.clientName, version: o.clientVersion },
});

const serverInfo = (r: Record<string, unknown> | undefined) => {
  const info = (r?.serverInfo ?? {}) as { name?: string; version?: string };
  return { serverName: info.name, serverVersion: info.version };
};

/** Start a stdio MCP server, list every tool (following pagination) and stop it. */
export const listToolsStdio = (
  command: string,
  args: string[],
  env: Record<string, string>,
  o: ClientOptions,
): Promise<ListResult> =>
  new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      env: { PATH: process.env.PATH ?? "", ...env },
      stdio: ["pipe", "pipe", "pipe"],
    });
    let buf = "";
    let stderr = "";
    let nextId = 1;
    const pending = new Map<number, (m: Rpc) => void>();
    const timer = setTimeout(
      () =>
        finish(
          new Error(`timed out after ${o.timeoutMs} ms${stderr ? `: ${stderr.slice(-300)}` : ""}`),
        ),
      o.timeoutMs,
    );
    let done = false;
    const finish = (err: Error | null, value?: ListResult) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      child.kill();
      if (err) reject(err);
      else resolve(value as ListResult);
    };
    const send = (method: string, params?: unknown, notify = false): Promise<Rpc> => {
      const msg: Record<string, unknown> = {
        jsonrpc: "2.0",
        method,
        ...(params ? { params } : {}),
      };
      if (notify) {
        child.stdin.write(`${JSON.stringify(msg)}\n`);
        return Promise.resolve({ jsonrpc: "2.0" });
      }
      const id = nextId++;
      msg.id = id;
      child.stdin.write(`${JSON.stringify(msg)}\n`);
      return new Promise((res) => pending.set(id, res));
    };
    child.stdout.on("data", (d: Buffer) => {
      buf += d.toString("utf8");
      let i = buf.indexOf("\n");
      while (i >= 0) {
        const line = buf.slice(0, i).trim();
        buf = buf.slice(i + 1);
        i = buf.indexOf("\n");
        if (!line) continue;
        try {
          const m = JSON.parse(line) as Rpc;
          if (m.id !== undefined && pending.has(m.id)) {
            pending.get(m.id)?.(m);
            pending.delete(m.id);
          }
        } catch {
          /* servers may log non-JSON lines to stdout; ignore them */
        }
      }
    });
    child.stderr.on("data", (d: Buffer) => {
      stderr = (stderr + d.toString("utf8")).slice(-2000);
    });
    child.on("error", (e) => finish(new Error(`could not start server: ${e.message}`)));
    // A server that exits or closes stdin mid-handshake makes our next write fail with EPIPE.
    child.stdin.on("error", (e) =>
      finish(
        new Error(
          `server closed its input before listing tools (${(e as NodeJS.ErrnoException).code ?? e.message})${stderr ? `: ${stderr.slice(-300)}` : ""}`,
        ),
      ),
    );
    child.on("exit", (code) =>
      finish(
        new Error(
          `server exited with code ${code} before listing tools${stderr ? `: ${stderr.slice(-300)}` : ""}`,
        ),
      ),
    );
    (async () => {
      const init = await send("initialize", initParams(o));
      if (init.error) throw new Error(`initialize failed: ${init.error.message}`);
      await send("notifications/initialized", undefined, true);
      const tools: McpTool[] = [];
      let cursor: string | undefined;
      for (let page = 0; page < o.maxPages; page++) {
        const r = await send("tools/list", cursor ? { cursor } : {});
        if (r.error) throw new Error(`tools/list failed: ${r.error.message}`);
        tools.push(...((r.result?.tools as McpTool[]) ?? []));
        cursor = r.result?.nextCursor as string | undefined;
        if (!cursor) break;
      }
      finish(null, { tools, ...serverInfo(init.result) });
    })().catch((e: Error) => finish(e));
  });

const PRIVATE_V4 = [
  /^10\./,
  /^127\./,
  /^169\.254\./,
  /^192\.168\./,
  /^172\.(1[6-9]|2\d|3[01])\./,
  /^0\./,
];

/** Only public https URLs may be fetched, unless local hosts are explicitly allowed (tests). */
export const assertPublicUrl = (raw: string, allowLocal = false): URL => {
  const url = new URL(raw);
  if (allowLocal) return url;
  if (url.protocol !== "https:") throw new Error(`refusing ${raw}: only https URLs are allowed`);
  const host = url.hostname.replace(/^\[|\]$/g, "");
  if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".internal")) {
    throw new Error(`refusing ${raw}: local host`);
  }
  if (isIP(host) === 4 && PRIVATE_V4.some((r) => r.test(host)))
    throw new Error(`refusing ${raw}: private address`);
  if (isIP(host) === 6 && (host === "::1" || /^f[cd]/i.test(host) || /^fe80/i.test(host))) {
    throw new Error(`refusing ${raw}: private address`);
  }
  return url;
};

const parseHttpBody = (contentType: string, body: string): Rpc => {
  if (contentType.includes("text/event-stream")) {
    const events = body
      .split(/\n\n/)
      .map((e) =>
        e
          .split("\n")
          .filter((l) => l.startsWith("data:"))
          .map((l) => l.slice(5).trim())
          .join(""),
      )
      .filter(Boolean);
    for (const e of events) {
      const m = JSON.parse(e) as Rpc;
      if (m.id !== undefined) return m;
    }
    throw new Error("no JSON-RPC response in event stream");
  }
  return JSON.parse(body) as Rpc;
};

/** List tools from a Streamable HTTP server. Authorisation headers are never logged. */
export const listToolsHttp = async (
  rawUrl: string,
  headers: Record<string, string>,
  o: ClientOptions,
  allowLocal = false,
): Promise<ListResult> => {
  const url = assertPublicUrl(rawUrl, allowLocal);
  let session: string | undefined;
  let id = 1;
  const post = async (method: string, params?: unknown, notify = false): Promise<Rpc> => {
    const res = await fetch(url, {
      method: "POST",
      redirect: "error",
      signal: AbortSignal.timeout(o.timeoutMs),
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        "mcp-protocol-version": o.protocolVersion,
        ...(session ? { "mcp-session-id": session } : {}),
        ...headers,
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        method,
        ...(params ? { params } : {}),
        ...(notify ? {} : { id: id++ }),
      }),
    });
    session = res.headers.get("mcp-session-id") ?? session;
    if (res.status === 401 || res.status === 403) {
      throw new Error(
        `server needs a login (HTTP ${res.status}); capture the tool list yourself and use --from-tools-json`,
      );
    }
    if (!res.ok && !(notify && res.status === 202))
      throw new Error(`${method} failed: HTTP ${res.status}`);
    if (notify) return { jsonrpc: "2.0" };
    return parseHttpBody(res.headers.get("content-type") ?? "", await res.text());
  };
  const init = await post("initialize", initParams(o));
  if (init.error) throw new Error(`initialize failed: ${init.error.message}`);
  await post("notifications/initialized", undefined, true);
  const tools: McpTool[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < o.maxPages; page++) {
    const r = await post("tools/list", cursor ? { cursor } : {});
    if (r.error) throw new Error(`tools/list failed: ${r.error.message}`);
    tools.push(...((r.result?.tools as McpTool[]) ?? []));
    cursor = r.result?.nextCursor as string | undefined;
    if (!cursor) break;
  }
  return { tools, ...serverInfo(init.result) };
};
