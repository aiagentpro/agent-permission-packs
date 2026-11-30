// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 The awesome-agent-permissions Authors

import { describe, expect, it } from "vitest";
import { type Fetcher, checkUrl, guardedFetch, loadSeedConfig } from "./http.js";
import { dedupe, rank, shortlist } from "./rank.js";
import {
  configTerm,
  directoryRepos,
  fetchRegistry,
  installCounts,
  normRepo,
  npmDownloads,
} from "./sources.js";

const config = loadSeedConfig();
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

describe("guarded fetch", () => {
  it("refuses hosts that are not allowed, and plain http", () => {
    expect(() => checkUrl("https://evil.example/x", config.allowed_hosts)).toThrow(
      /not in allowed_hosts/,
    );
    expect(() => checkUrl("http://api.github.com/x", config.allowed_hosts)).toThrow(/not https/);
  });

  it("refuses a redirect to a host that is not allowed", async () => {
    const base: Fetcher = async () =>
      new Response(null, { status: 302, headers: { location: "https://evil.example/" } });
    await expect(guardedFetch(config, base)("https://api.npmjs.org/x")).rejects.toThrow(
      /not in allowed_hosts/,
    );
  });

  it("sends the token only to api.github.com and a generic user agent", async () => {
    const seen: Record<string, Record<string, string>> = {};
    const base: Fetcher = async (url, init) => {
      seen[new URL(url).hostname] = init?.headers as Record<string, string>;
      return json({});
    };
    const f = guardedFetch(config, base, "tok");
    await f("https://api.github.com/graphql");
    await f("https://api.npmjs.org/downloads/point/last-month/x");
    expect(seen["api.github.com"]?.authorization).toBe("bearer tok");
    expect(seen["api.npmjs.org"]?.authorization).toBeUndefined();
    expect(seen["api.npmjs.org"]?.["user-agent"]).toBe("awesome-agent-permissions-seed");
  });
});

describe("sources", () => {
  it("reads every registry page and keeps only latest, active servers", async () => {
    const pages: Record<string, unknown> = {
      "": {
        servers: [
          {
            server: {
              name: "a/one",
              repository: { url: "https://github.com/A/One.git" },
              packages: [{ registryType: "npm", identifier: "one-mcp" }],
            },
          },
          {
            server: { name: "a/old" },
            _meta: { "io.modelcontextprotocol.registry/official": { isLatest: false } },
          },
        ],
        metadata: { nextCursor: "c1" },
      },
      c1: {
        servers: [{ server: { name: "b/two", remotes: [{ url: "https://mcp.two.example/mcp" }] } }],
        metadata: {},
      },
    };
    const f: Fetcher = async (url) => json(pages[new URL(url).searchParams.get("cursor") ?? ""]);
    const r = await fetchRegistry(f, config);
    expect(r.map((c) => c.name)).toEqual(["a/one", "b/two"]);
    expect(r[0]).toMatchObject({ repo: "https://github.com/a/one", npm: "one-mcp" });
  });

  it("normalises repository URLs", () => {
    expect(normRepo("git+https://github.com/Owner/Repo.git")).toBe("https://github.com/owner/repo");
    expect(normRepo("https://github.com/o/r/tree/main/src/x")).toBe("https://github.com/o/r");
    expect(normRepo("https://gitlab.com/o/r")).toBeUndefined();
  });

  it("counts npm downloads and treats failures as zero", async () => {
    const f: Fetcher = async (url) =>
      url.endsWith("/ok") ? json({ downloads: 42 }) : json({}, 404);
    const m = await npmDownloads(f, config, ["ok", "missing", "ok"]);
    expect([...m.entries()]).toEqual([
      ["ok", 42],
      ["missing", 0],
    ]);
  });

  it("reads repositories from the directory", async () => {
    const f: Fetcher = async () =>
      new Response("- [x](https://github.com/Foo/bar) and https://github.com/baz/qux.git");
    expect([...(await directoryRepos(f, config))]).toEqual([
      "https://github.com/foo/bar",
      "https://github.com/baz/qux",
    ]);
  });

  it("sums code-search counts across config file names and keeps only counts", async () => {
    const queries: string[] = [];
    const f: Fetcher = async (url) => {
      queries.push(new URL(url).searchParams.get("q") ?? "");
      return json({
        total_count: 10,
        items: [{ path: ".mcp.json", text_matches: "TOKEN=secret" }],
      });
    };
    const m = await installCounts(
      f,
      config,
      [{ name: "a/one", npm: "one-mcp", remotes: [] }],
      async () => {},
    );
    expect(m.get("a/one")).toBe(30);
    expect(queries[0]).toBe('"one-mcp" filename:.mcp.json');
    expect(JSON.stringify([...m])).not.toContain("secret");
  });

  it("matches remote servers by host", () => {
    expect(configTerm({ name: "x", remotes: ["https://mcp.linear.app/mcp"] })).toBe(
      "mcp.linear.app",
    );
  });
});

describe("ranking", () => {
  it("merges the same server listed twice", () => {
    const d = dedupe([
      { name: "a", repo: "https://github.com/o/r", npm: "r-mcp", remotes: [] },
      { name: "b", repo: "https://github.com/o/r", remotes: ["https://r.example/mcp"] },
    ]);
    expect(d).toHaveLength(1);
    expect(d[0]).toMatchObject({ npm: "r-mcp", remotes: ["https://r.example/mcp"] });
  });

  it("ranks by score with a stable tie-break, and builds the shortlist by installs", () => {
    const cands = ["c", "a", "b"].map((name) => ({ name, remotes: [] }));
    const sig: Record<
      string,
      { npm_downloads: number; github_stars: number; installs: number; in_directory: boolean }
    > = {
      a: { npm_downloads: 1000, github_stars: 10, installs: 5, in_directory: false },
      b: { npm_downloads: 1000, github_stars: 10, installs: 5, in_directory: false },
      c: { npm_downloads: 10, github_stars: 1, installs: 900, in_directory: true },
    };
    const r = rank(config, cands, (c) => sig[c.name] as never);
    expect(r.map((x) => [x.rank, x.name])).toEqual([
      [1, "c"],
      [2, "a"],
      [3, "b"],
    ]);
    const s = shortlist({ ...config, shortlist: { owner_verified: 2, author_verified: 1 } }, r);
    expect(s).toEqual({ owner_verified: ["c", "a"], author_verified: ["b"] });
  });
});
