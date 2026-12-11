// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 The agent-permission-packs Authors

import { describe, expect, it } from "vitest";
import { type Fetcher, checkUrl, guardedFetch, loadSeedConfig } from "./http.js";
import { dedupe, installVersion, rank, shortlist } from "./rank.js";
import {
  candidateFromKey,
  candidateKeys,
  directoryRepos,
  fetchRegistry,
  normRepo,
  npmDownloads,
  npmStatus,
  pypiLatest,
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
    expect(seen["api.npmjs.org"]?.["user-agent"]).toBe("agent-permission-packs-seed");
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
    const s = shortlist(
      { ...config, shortlist: { owner_verified: 2, author_verified: 1, skip_deprecated: true } },
      r,
    );
    expect(s).toEqual({ owner_verified: ["c", "a"], author_verified: ["b"] });
  });
});

describe("deprecated servers", () => {
  it("reads npm's deprecation notice for the latest version, and finds unpublished packages", async () => {
    const seen: string[] = [];
    const f: Fetcher = async (url, init) => {
      seen.push(`${url} ${(init?.headers as Record<string, string>)?.accept ?? ""}`);
      if (url.endsWith("/@scope%2Fold"))
        return json({
          "dist-tags": { latest: "2.0.0" },
          versions: { "1.0.0": {}, "2.0.0": { deprecated: "Archived and unmaintained" } },
        });
      if (url.endsWith("/fixed"))
        return json({
          "dist-tags": { latest: "2.0.0" },
          versions: { "1.0.0": { deprecated: "use 2" }, "2.0.0": {} },
        });
      if (url.endsWith("/flaky")) return json({}, 503);
      return json({ error: "Not found" }, 404);
    };
    const s = await npmStatus(f, config, ["@scope/old", "fixed", "@guess/server-x", "flaky"]);
    expect([...s.deprecated]).toEqual([["@scope/old", "Archived and unmaintained"]]);
    expect([...s.missing]).toEqual(["@guess/server-x"]);
    expect([...s.latest]).toEqual([
      ["@scope/old", "2.0.0"],
      ["fixed", "2.0.0"],
    ]);
    expect(seen[0]).toContain("application/vnd.npm.install-v1+json");
  });

  it("reads the latest PyPI version, skipping packages it cannot find", async () => {
    const f: Fetcher = async (url) =>
      url.endsWith("/mcp-server-git/json")
        ? json({ info: { version: "2025.9.25" } })
        : json({}, 404);
    const v = await pypiLatest(f, config, ["mcp-server-git", "nope"]);
    expect([...v]).toEqual([["mcp-server-git", "2025.9.25"]]);
  });

  it("drafts the version the package registry publishes, not the MCP registry's", () => {
    const npm = new Map([["a-mcp", "1.4.0"]]);
    const pypi = new Map([["b-mcp", "2025.1.1"]]);
    const v = (c: Partial<{ npm: string; pypi: string; version: string }>) =>
      installVersion({ name: "x", remotes: [], ...c }, npm, pypi);
    expect(v({ npm: "a-mcp", version: "2.0.2" })).toBe("1.4.0");
    expect(v({ pypi: "b-mcp", version: "0.9" })).toBe("2025.1.1");
    expect(v({ npm: "a-mcp", pypi: "b-mcp" })).toBe("1.4.0");
    expect(v({ npm: "unknown", version: "3.0.0" })).toBe("3.0.0");
    expect(v({ version: "1.0.0" })).toBe("1.0.0");
    expect(v({})).toBeUndefined();
  });

  it("leaves excluded servers off the shortlist, and the next ones take their places", () => {
    const sig = { npm_downloads: 1, github_stars: 1, installs: 1, in_directory: false };
    const r = rank(
      config,
      ["login", "a", "b"].map((name) => ({ name, remotes: [] })),
      (c) => ({ ...sig, installs: c.name === "login" ? 99 : 5 }),
    );
    const cfg = {
      ...config,
      shortlist: {
        owner_verified: 1,
        author_verified: 1,
        skip_deprecated: true,
        exclude: { login: "needs a login to list its tools" },
      },
    };
    expect(shortlist(cfg, r)).toEqual({ owner_verified: ["a"], author_verified: ["b"] });
  });

  it("keeps servers whose draft needs a login out of the owner tier, but offers them to their authors", () => {
    const sig = { npm_downloads: 1, github_stars: 1, installs: 1, in_directory: false };
    const r = rank(
      config,
      ["hosted", "a", "b"].map((name) => ({ name, remotes: [] })),
      (c) => ({ ...sig, installs: c.name === "hosted" ? 99 : 5 }),
    );
    const cfg = {
      ...config,
      shortlist: {
        owner_verified: 1,
        author_verified: 2,
        skip_deprecated: true,
        owner_skips_draft_failures: ["login-required"],
      },
    };
    const drafts = {
      done: {
        hosted: { id: "h", ok: false, reason: "login-required" },
        a: { id: "a", ok: true },
      },
    };
    expect(shortlist(cfg, r, drafts)).toEqual({
      owner_verified: ["a"],
      author_verified: ["hosted", "b"],
    });
    expect(shortlist(cfg, r).owner_verified).toEqual(["hosted"]);
  });

  it("leaves deprecated servers off the shortlist when configured", () => {
    const sig = { npm_downloads: 1, github_stars: 1, installs: 1, in_directory: false };
    const r = rank(
      config,
      [
        { name: "old", remotes: [] },
        { name: "a", remotes: [] },
        { name: "b", remotes: [] },
      ],
      (c) => ({ ...sig, installs: c.name === "old" ? 99 : 5 }),
    ).map((x) => (x.name === "old" ? { ...x, deprecated: "Archived" } : x));
    const cfg = (skip: boolean) => ({
      ...config,
      shortlist: { owner_verified: 1, author_verified: 1, skip_deprecated: skip },
    });
    expect(shortlist(cfg(true), r)).toEqual({ owner_verified: ["a"], author_verified: ["b"] });
    expect(shortlist(cfg(false), r).owner_verified).toEqual(["old"]);
  });
});

describe("candidate keys", () => {
  it("also gives a registry entry's /sse endpoint the /mcp key configs are counted under", () => {
    const keys = candidateKeys(
      { name: "x", remotes: ["https://mcp.example.com/sse"] },
      config.install_sample.key_rules,
    );
    expect(keys).toEqual(["url:https://mcp.example.com/sse", "url:https://mcp.example.com/mcp"]);
  });

  it("maps registry entries to the keys configs use", () => {
    expect(
      candidateKeys({
        name: "x",
        npm: "@Scope/Srv",
        pypi: "mcp_server.git",
        oci: "ghcr.io/o/i:1.0",
        remotes: ["https://mcp.linear.app/mcp/"],
      }),
    ).toEqual([
      "npm:@scope/srv",
      "pypi:mcp-server-git",
      "oci:ghcr.io/o/i",
      "url:https://mcp.linear.app/mcp",
    ]);
  });
  it("builds a candidate for a server seen only in configs", () => {
    expect(candidateFromKey("npm:@modelcontextprotocol/server-github")).toMatchObject({
      npm: "@modelcontextprotocol/server-github",
      remotes: [],
    });
    expect(candidateFromKey("url:https://mcp.linear.app/mcp").remotes).toEqual([
      "https://mcp.linear.app/mcp",
    ]);
  });
});
