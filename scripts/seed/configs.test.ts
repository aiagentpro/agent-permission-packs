// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 The agent-permission-packs Authors

import { describe, expect, it } from "vitest";
import { keysInConfig, sampleConfigs, serverKey } from "./configs.js";
import type { Fetcher } from "./http.js";
import { loadSeedConfig } from "./http.js";

const config = loadSeedConfig();

const rules = config.install_sample.key_rules;

describe("key rules: proxies, launchers, local URLs and aliases", () => {
  const npx = (...args: string[]) => ({ command: "npx", args, transport: "stdio" as const });

  it("counts the remote server behind mcp-remote, not the proxy", () => {
    expect(serverKey(npx("-y", "mcp-remote", "https://mcp.asana.com/v2/mcp"), rules)).toBe(
      "url:https://mcp.asana.com/v2/mcp",
    );
    expect(
      serverKey(npx("mcp-remote@0.1.29", "https://mcp.sentry.dev/mcp", "--header", "x"), rules),
    ).toBe("npm:@sentry/mcp-server");
    expect(serverKey(npx("-y", "mcp-remote"), rules)).toBeUndefined();
  });

  it("skips launchers of local scripts", () => {
    expect(serverKey(npx("tsx", "./src/server.ts"), rules)).toBeUndefined();
    expect(serverKey(npx("-y", "ts-node", "server.ts"), rules)).toBeUndefined();
  });

  it("skips servers on local or private addresses", () => {
    for (const url of [
      "http://localhost:6006/mcp",
      "https://127.0.0.1:3000/mcp",
      "http://0.0.0.0:8080/sse",
      "http://[::1]:9000/mcp",
      "http://192.168.1.20/mcp",
      "http://10.0.0.5/mcp",
      "http://172.20.0.2/mcp",
      "http://devbox.local/mcp",
      "http://host.docker.internal:8000/mcp",
    ])
      expect(serverKey({ args: [], url, transport: "remote" }, rules), url).toBeUndefined();
    expect(serverKey({ args: [], url: "http://172.40.0.2/mcp", transport: "remote" }, rules)).toBe(
      "url:https://172.40.0.2/mcp",
    );
    expect(serverKey(npx("mcp-remote", "http://localhost:3000/mcp"), rules)).toBeUndefined();
  });

  it("reads the package, not a flag's value, from uvx and pipx", () => {
    const uvx = (...args: string[]) => ({ command: "uvx", args, transport: "stdio" as const });
    expect(serverKey(uvx("--python", "3.13", "mcp-server-git"), rules)).toBe("pypi:mcp-server-git");
    expect(serverKey(uvx("--python=3.12", "mcp-server-fetch"), rules)).toBe(
      "pypi:mcp-server-fetch",
    );
    expect(serverKey(uvx("--from", "awslabs.aws-api-mcp-server@latest", "aws-api"), rules)).toBe(
      "pypi:awslabs-aws-api-mcp-server",
    );
    expect(serverKey(uvx("-p", "3.11", "--with", "httpx", "mcp-atlassian"), rules)).toBe(
      "pypi:mcp-atlassian",
    );
  });

  it("counts a server's legacy /sse endpoint as its /mcp endpoint", () => {
    const remote = (url: string) => serverKey({ args: [], url, transport: "remote" }, rules);
    expect(remote("https://mcp.linear.app/sse")).toBe("url:https://mcp.linear.app/mcp");
    expect(remote("https://mcp.deepwiki.com/sse")).toBe("url:https://mcp.deepwiki.com/mcp");
    expect(remote("https://example.com/events/sse/stream")).toBe(
      "url:https://example.com/events/sse/stream",
    );
  });

  it("counts a vendor's hosted URL and its package as one server", () => {
    expect(
      serverKey({ args: [], url: "https://mcp.context7.com/mcp", transport: "remote" }, rules),
    ).toBe("npm:@upstash/context7-mcp");
    expect(
      serverKey(
        { args: [], url: "https://api.githubcopilot.com/mcp/", transport: "remote" },
        rules,
      ),
    ).toBe("oci:ghcr.io/github/github-mcp-server");
  });

  it("counts a repository once when it configures both forms of one server", () => {
    const text = JSON.stringify({
      mcpServers: {
        a: { command: "npx", args: ["-y", "@upstash/context7-mcp"] },
        b: { url: "https://mcp.context7.com/mcp" },
      },
    });
    expect(keysInConfig(text, rules)).toEqual(["npm:@upstash/context7-mcp"]);
  });
});

describe("server keys from configs", () => {
  it("recognises npx, uvx, docker and remote servers", () => {
    expect(
      serverKey({
        command: "npx",
        args: ["-y", "@modelcontextprotocol/server-github@1.2.0"],
        transport: "stdio",
      }),
    ).toBe("npm:@modelcontextprotocol/server-github");
    expect(serverKey({ command: "uvx", args: ["mcp-server-git"], transport: "stdio" })).toBe(
      "pypi:mcp-server-git",
    );
    expect(
      serverKey({
        command: "docker",
        args: [
          "run",
          "-i",
          "--rm",
          "-e",
          "GITHUB_PERSONAL_ACCESS_TOKEN",
          "ghcr.io/github/github-mcp-server:v2.3.0",
        ],
        transport: "stdio",
      }),
    ).toBe("oci:ghcr.io/github/github-mcp-server");
    expect(serverKey({ args: [], url: "https://mcp.linear.app/mcp/", transport: "remote" })).toBe(
      "url:https://mcp.linear.app/mcp",
    );
    expect(
      serverKey({ command: "node", args: ["./build/index.js"], transport: "stdio" }),
    ).toBeUndefined();
  });

  it("reads Claude, Cursor and VS Code layouts, with comments, and keeps no values", () => {
    const text = `{
      // a comment
      "mcpServers": {
        "gh": { "command": "npx", "args": ["-y", "@modelcontextprotocol/server-github"], "env": { "GITHUB_TOKEN": "ghp_FAKEFAKEFAKE" } },
        "linear": { "url": "https://mcp.linear.app/mcp?token=SECRET" },
      },
    }`;
    const keys = keysInConfig(text);
    expect(keys).toEqual([
      "npm:@modelcontextprotocol/server-github",
      "url:https://mcp.linear.app/mcp",
    ]);
    expect(JSON.stringify(keys)).not.toMatch(/FAKE|SECRET/);
    expect(
      keysInConfig(
        JSON.stringify({ servers: { x: { command: "uvx", args: ["mcp-server-fetch"] } } }),
      ),
    ).toEqual(["pypi:mcp-server-fetch"]);
    expect(keysInConfig("not json")).toEqual([]);
  });
});

describe("config sample", () => {
  it("counts each server once per repository", async () => {
    const files: Record<string, string> = {
      a1: JSON.stringify({ mcpServers: { g: { command: "npx", args: ["srv-a"] } } }),
      a2: JSON.stringify({
        mcpServers: {
          g: { command: "npx", args: ["srv-a"] },
          h: { command: "npx", args: ["srv-b"] },
        },
      }),
      b1: JSON.stringify({ mcpServers: { g: { command: "npx", args: ["srv-a"] } } }),
    };
    const f: Fetcher = async (url) => {
      if (url.includes("/search/code")) {
        const page = new URL(url).searchParams.get("page");
        const items =
          page === "1"
            ? [
                { sha: "a1", repository: { full_name: "o/a" } },
                { sha: "a2", repository: { full_name: "o/a" } },
                { sha: "b1", repository: { full_name: "o/b" } },
              ]
            : [];
        return new Response(JSON.stringify({ items }));
      }
      const sha = url.split("/").pop() as string;
      return new Response(
        JSON.stringify({
          encoding: "base64",
          content: Buffer.from(files[sha] ?? "{}").toString("base64"),
        }),
      );
    };
    const r = await sampleConfigs(
      f,
      { ...config, install_sample: { ...config.install_sample, queries: ["q"] } },
      async () => {},
    );
    expect(r.repos).toBe(2);
    expect(Object.fromEntries(r.counts)).toEqual({ "npm:srv-a": 2, "npm:srv-b": 1 });
  });
});
