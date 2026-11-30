// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 The awesome-agent-permissions Authors

import { describe, expect, it } from "vitest";
import type { Distribution, Pack } from "../../core/model.js";
import { imageName, matchPack, npmToken, pypiToken, toServerDef, urlKey } from "./match.js";

const pack = (id: string, ...distributions: Distribution[]): Pack => ({
  id,
  kind: "mcp",
  server: { distributions },
  status: "draft",
  tools: { get: { class: "read" } },
});

describe("token parsing", () => {
  it("reads npm names with and without scope and version", () => {
    expect(npmToken("@scope/name@1.2.3")).toEqual({ name: "@scope/name", version: "1.2.3" });
    expect(npmToken("@scope/name")).toEqual({ name: "@scope/name" });
    expect(npmToken("name@latest")).toEqual({ name: "name", version: "latest" });
    expect(npmToken("./local/path.js")).toBeUndefined();
  });

  it("normalises PyPI names", () => {
    expect(pypiToken("MCP_Server.Git==0.6")).toBe("mcp-server-git");
    expect(pypiToken("mcp-server-git[cli]>=1")).toBe("mcp-server-git");
  });

  it("strips registry defaults, tags and digests from images", () => {
    expect(imageName("ghcr.io/github/github-mcp-server:v1.2")).toBe(
      "ghcr.io/github/github-mcp-server",
    );
    expect(imageName("docker.io/library/postgres@sha256:abc")).toBe("postgres");
    expect(imageName("localhost:5000/team/img:tag")).toBe("localhost:5000/team/img");
  });

  it("keys URLs by origin and path only", () => {
    expect(urlKey("https://MCP.Example.com/mcp/?token=x#y")).toBe("https://mcp.example.com/mcp");
    expect(urlKey("not a url")).toBeUndefined();
    expect(urlKey("file:///etc/passwd")).toBeUndefined();
  });
});

describe("toServerDef", () => {
  it("keeps only what matching needs", () => {
    const def = toServerDef({
      command: "npx",
      args: ["-y", "pkg", 3],
      env: { A: "b" },
      headers: { H: "v" },
    });
    expect(def).toEqual({
      command: "npx",
      args: ["-y", "pkg"],
      url: undefined,
      transport: "stdio",
    });
    expect(toServerDef({ url: "https://x.example/mcp" }).transport).toBe("remote");
  });
});

describe("matchPack", () => {
  const packs = [
    pack("npm-old", { type: "npm", package: "@x/server", versions: "<2.0.0" }),
    pack("npm-new", { type: "npm", package: "@x/server", versions: ">=2.0.0" }),
    pack("docker", { type: "docker", image: "ghcr.io/x/server", versions: ">=1" }),
    pack("bin", { type: "binary", repo: "https://github.com/x/bin", command: "x-mcp" }),
    pack("remote", { type: "remote", url: "https://mcp.x.example/" }),
  ];
  const m = (raw: Record<string, unknown>) => matchPack(toServerDef(raw), packs)?.pack.id;

  it("matches npm, docker, binary and remote servers", () => {
    expect(m({ command: "npx", args: ["-y", "@x/server"] })).toBe("npm-old");
    expect(m({ command: "docker", args: ["run", "-i", "ghcr.io/x/server:1.4"] })).toBe("docker");
    expect(m({ command: "/opt/tools/x-mcp.exe", args: ["stdio"] })).toBe("bin");
    expect(m({ url: "https://mcp.x.example" })).toBe("remote");
    expect(m({ command: "npx", args: ["mcp-remote", "https://mcp.x.example/"] })).toBe("remote");
  });

  it("prefers the pack whose version range holds a pinned version", () => {
    expect(m({ command: "npx", args: ["@x/server@2.1.0"] })).toBe("npm-new");
    expect(m({ command: "npx", args: ["@x/server@1.1.0"] })).toBe("npm-old");
  });

  it("finds nothing for unknown servers, whatever their alias", () => {
    expect(m({ command: "npx", args: ["@other/server"] })).toBeUndefined();
    expect(m({ command: "node", args: ["npm-old.js"] })).toBeUndefined();
  });
});
