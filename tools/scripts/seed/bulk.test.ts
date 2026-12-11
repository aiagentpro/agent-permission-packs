// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 The agent-permission-packs Authors

import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  assignIds,
  existingPackFor,
  forgetFailures,
  pickDistribution,
  redactPaths,
  writeDraftIfNew,
} from "./bulk.js";

describe("bulk drafting", () => {
  it("assigns short ids and resolves collisions with the owner", () => {
    const ids = assignIds(
      [
        { rank: 1, name: "io.github.acme/postgres", distributions: {} },
        { rank: 2, name: "com.example/postgres", distributions: {} },
        { rank: 3, name: "io.github.zed/github", distributions: {} },
      ],
      new Set(["github"]),
    );
    expect([...ids.values()]).toEqual(["postgres", "example-postgres", "zed-github"]);
  });

  it("derives meaningful ids from every kind of seed name", () => {
    const names = [
      "com.cloudflare.mcp/mcp",
      "com.figma.mcp/mcp",
      "app.linear/linear",
      "url:https://mcp.slack.com/mcp",
      "url:https://mcp.vercel.com",
      "url:https://api.githubcopilot.com/mcp",
      "url:https://learn.microsoft.com/api/mcp",
      "url:https://drivemcp.googleapis.com/mcp/v1",
      "npm:@upstash/context7-mcp",
      "npm:@playwright/mcp",
      "npm:@modelcontextprotocol/server-sequential-thinking",
      "npm:chrome-devtools-mcp",
      "npm:firecrawl-mcp",
      "pypi:mcp-server-git",
      "pypi:awslabs-aws-documentation-mcp-server",
      "oci:hashicorp/terraform-mcp-server",
      "io.github.someone/weather-mcp-server",
    ];
    const ids = assignIds(names.map((name, i) => ({ rank: i + 1, name, distributions: {} })));
    expect(names.map((n) => ids.get(n))).toEqual([
      "cloudflare",
      "figma",
      "linear",
      "slack",
      "vercel",
      "githubcopilot",
      "microsoft-learn",
      "googleapis-drivemcp",
      "context7",
      "playwright",
      "sequential-thinking",
      "chrome-devtools",
      "firecrawl",
      "git",
      "awslabs-aws-documentation",
      "terraform",
      "weather",
    ]);
  });

  it("never gives an id that is empty or only a generic word", () => {
    const ids = assignIds([
      { rank: 1, name: "url:https://mcp.example.com/mcp", distributions: {} },
      { rank: 2, name: "url:https://api.example.com/mcp", distributions: {} },
      { rank: 3, name: "npm:mcp", distributions: {} },
    ]);
    expect([...ids.values()]).toEqual(["example", "example-2", "mcp"]);
  });

  it("forgets failures with the given reasons so a resumed run retries them", () => {
    const state = {
      done: {
        a: { id: "a", ok: true },
        b: { id: "b", ok: false, reason: "unsupported" },
        c: { id: "c", ok: false, reason: "timeout" },
        d: { id: "d", ok: false, reason: "login-required" },
      },
    };
    expect(forgetFailures(state, ["unsupported", "timeout"])).toEqual(["b", "c"]);
    expect(Object.keys(state.done)).toEqual(["a", "d"]);
  });

  it("redacts user home folders from failure messages before they are saved", () => {
    // Built from parts so this file holds no literal home-folder path (the repository hygiene rule).
    const home = (root: string, user: string) => ["", root, user, ""].join("/");
    expect(
      redactPaths(
        `no such file '${home("home", "arcadedb")}x.pid' and ${home("Users", "someone")}.npm`,
      ),
    ).toBe(`no such file '${home("home", "<user>")}x.pid' and ${home("Users", "<user>")}.npm`);
    expect(redactPaths("/root/.config/sentry is fine")).toBe("/root/.config/sentry is fine");
  });

  it("prefers npm, then PyPI, then Docker, then a remote URL", () => {
    expect(
      pickDistribution({
        rank: 1,
        name: "a",
        version: "1.2.3",
        distributions: { npm: "a-mcp", pypi: "a" },
      }),
    ).toEqual({
      distribution: { type: "npm", package: "a-mcp" },
      version: "1.2.3",
    });
    expect(
      pickDistribution({ rank: 1, name: "a", distributions: { docker: "ghcr.io/o/a:2.0.0" } }),
    ).toEqual({
      distribution: { type: "docker", image: "ghcr.io/o/a" },
      version: "2.0.0",
    });
    expect(
      pickDistribution({ rank: 1, name: "a", distributions: { remote: ["https://a.example/mcp"] } })
        ?.distribution.type,
    ).toBe("remote");
    expect(
      pickDistribution({ rank: 1, name: "a", distributions: { remote: ["http://a.example/mcp"] } }),
    ).toBeUndefined();
  });

  it("needs a real version to install a package", () => {
    expect(
      pickDistribution({ rank: 1, name: "a", version: "latest", distributions: { npm: "a" } }),
    ).toBeUndefined();
  });

  it("drafts a newly listed server but never touches an existing verified pack", () => {
    const root = mkdtempSync(join(tmpdir(), "aap-bulk-"));
    mkdirSync(join(root, "verified"));
    writeFileSync(join(root, "verified", "pack.yaml"), "status: verified\n");
    const d = { yaml: "status: draft\n", testsYaml: "cases: []\n" };
    expect(writeDraftIfNew(join(root, "verified"), d)).toBe(false);
    expect(readFileSync(join(root, "verified", "pack.yaml"), "utf8")).toBe("status: verified\n");
    expect(writeDraftIfNew(join(root, "newcomer"), d)).toBe(true);
    expect(readFileSync(join(root, "newcomer", "pack.yaml"), "utf8")).toBe("status: draft\n");
  });

  it("finds the existing pack that already covers a seed server", () => {
    const packs = [
      {
        id: "github",
        kind: "mcp" as const,
        status: "draft" as const,
        server: {
          distributions: [
            {
              type: "docker" as const,
              image: "ghcr.io/github/github-mcp-server",
              versions: ">=2.3.0",
            },
          ],
        },
        tools: {},
      },
    ];
    expect(
      existingPackFor(
        { rank: 1, name: "x", distributions: { docker: "ghcr.io/github/github-mcp-server:2.4.0" } },
        packs,
      ),
    ).toBe("github");
    expect(
      existingPackFor({ rank: 1, name: "y", distributions: { npm: "other" } }, packs),
    ).toBeUndefined();
  });
});
