// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 The agent-permission-packs Authors

import { describe, expect, it } from "vitest";
import { keysInConfig, sampleConfigs, serverKey } from "./configs.js";
import type { Fetcher } from "./http.js";
import { loadSeedConfig } from "./http.js";

const config = loadSeedConfig();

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
