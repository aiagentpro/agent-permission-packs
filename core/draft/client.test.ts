// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 The agent-permission-packs Authors

import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { loadDraftConfig } from "./build.js";
import { assertPublicUrl, listToolsHttp, listToolsStdio } from "./mcp-client.js";
import { draftServer, failureReason } from "./run.js";
import { planSandbox, sweepCommands } from "./sandbox.js";

const fake = fileURLToPath(new URL("./__fixtures__/fake-server.mjs", import.meta.url));
const opts = {
  protocolVersion: "2025-06-18",
  clientName: "test",
  clientVersion: "1",
  maxPages: 10,
  timeoutMs: 5000,
};
const config = loadDraftConfig();

describe("stdio MCP client", () => {
  it("lists every tool across pages and reads the server version", async () => {
    const r = await listToolsStdio(process.execPath, [fake], {}, opts);
    expect(r.tools.map((t) => t.name)).toEqual([
      "get_item",
      "create_item",
      "delete_item",
      "add_member",
    ]);
    expect(r.serverVersion).toBe("9.9.9");
  });

  it("fails one draft, without crashing, when a server closes its input after initialize", async () => {
    const script = `
      process.stdin.once("data", (d) => {
        const id = JSON.parse(String(d).split("\\n")[0]).id;
        process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id, result: { protocolVersion: "2025-06-18", capabilities: {}, serverInfo: { name: "x", version: "1" } } }) + "\\n");
        process.stdin.pause();
        require("node:fs").closeSync(0);
        // Exit soon on our own: on Windows closing fd 0 does not break the pipe, so no EPIPE comes.
        setTimeout(() => process.exit(0), 1000);
      });`;
    // Usually our next write hits EPIPE; under load the server may exit first. Either way the draft
    // fails on its own, and an unhandled EPIPE (the bug) would fail this test as an unhandled error.
    await expect(listToolsStdio(process.execPath, ["-e", script], {}, opts)).rejects.toThrow(
      /closed its input|exited with code/,
    );
  });

  it("reports a server that needs credentials, and works with placeholders", async () => {
    const e = await listToolsStdio(
      process.execPath,
      [fake],
      { FAKE_MODE: "needs-creds" },
      opts,
    ).catch((x: Error) => x);
    expect(failureReason((e as Error).message)).toBe("needs-credentials");
    const ok = await listToolsStdio(
      process.execPath,
      [fake],
      { FAKE_MODE: "needs-creds", API_KEY: "placeholder" },
      opts,
    );
    expect(ok.tools).toHaveLength(4);
  });

  it("reports crashes and timeouts", async () => {
    const crash = await listToolsStdio(
      process.execPath,
      [fake],
      { FAKE_MODE: "crash" },
      opts,
    ).catch((x: Error) => x);
    expect(failureReason((crash as Error).message)).toBe("crashed");
    const slow = await listToolsStdio(
      process.execPath,
      [fake],
      { FAKE_MODE: "slow" },
      { ...opts, timeoutMs: 300 },
    ).catch((x: Error) => x);
    expect(failureReason((slow as Error).message)).toBe("timeout");
  });

  it("does not pass the host environment to the server", async () => {
    process.env.AAP_SECRET_TEST = "do-not-leak";
    const probe = `process.stdout.write(JSON.stringify({jsonrpc:"2.0",id:1,result:{serverInfo:{name:String(process.env.AAP_SECRET_TEST)}}})+"\\n");process.stdin.on("data",d=>{for(const l of String(d).split("\\n").filter(Boolean)){const m=JSON.parse(l);if(m.method==="tools/list")process.stdout.write(JSON.stringify({jsonrpc:"2.0",id:m.id,result:{tools:[]}})+"\\n")}})`;
    const r = await listToolsStdio(process.execPath, ["-e", probe], {}, opts);
    expect(r.serverName).toBe("undefined");
    Reflect.deleteProperty(process.env, "AAP_SECRET_TEST");
  });
});

describe("HTTP MCP client", () => {
  const serve = (
    handler: (
      body: { method: string; id?: number },
      res: import("node:http").ServerResponse,
    ) => void,
  ) =>
    new Promise<{ url: string; close: () => void }>((resolve) => {
      const s = createServer((req, res) => {
        let b = "";
        req.on("data", (c) => {
          b += c;
        });
        req.on("end", () => handler(JSON.parse(b), res));
      });
      s.listen(0, "127.0.0.1", () =>
        resolve({
          url: `http://127.0.0.1:${(s.address() as AddressInfo).port}/mcp`,
          close: () => s.close(),
        }),
      );
    });

  it("lists tools from JSON and event-stream responses", async () => {
    const srv = await serve((m, res) => {
      if (m.id === undefined) return void res.writeHead(202).end();
      if (m.method === "initialize") {
        res.writeHead(200, { "content-type": "application/json", "mcp-session-id": "s1" });
        return void res.end(
          JSON.stringify({
            jsonrpc: "2.0",
            id: m.id,
            result: { serverInfo: { name: "h", version: "2.0.0" } },
          }),
        );
      }
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.end(
        `event: message\ndata: ${JSON.stringify({ jsonrpc: "2.0", id: m.id, result: { tools: [{ name: "ping", annotations: { readOnlyHint: true } }] } })}\n\n`,
      );
    });
    const r = await listToolsHttp(srv.url, {}, opts, true);
    srv.close();
    expect(r).toMatchObject({ serverVersion: "2.0.0", tools: [{ name: "ping" }] });
  });

  it("tells the user to use --from-tools-json when a login is needed", async () => {
    const srv = await serve((_m, res) => void res.writeHead(401).end());
    const e = await listToolsHttp(srv.url, {}, opts, true).catch((x: Error) => x);
    srv.close();
    expect((e as Error).message).toMatch(/--from-tools-json/);
    expect(failureReason((e as Error).message)).toBe("login-required");
  });

  it("refuses non-public URLs unless allowed", () => {
    expect(() => assertPublicUrl("http://example.com/mcp")).toThrow(/only https/);
    expect(() => assertPublicUrl("https://localhost/mcp")).toThrow(/local host/);
    expect(() => assertPublicUrl("https://192.168.1.4/mcp")).toThrow(/private address/);
    expect(() => assertPublicUrl("https://[::1]/mcp")).toThrow(/private address/);
    expect(assertPublicUrl("https://mcp.example.com/mcp").hostname).toBe("mcp.example.com");
  });

  it("drafts a remote server end to end", async () => {
    const srv = await serve((m, res) => {
      if (m.id === undefined) return void res.writeHead(202).end();
      res.writeHead(200, { "content-type": "application/json" });
      const result =
        m.method === "initialize"
          ? { serverInfo: { name: "Tracker", version: "3.1.0" } }
          : {
              tools: [
                { name: "list_tickets", annotations: { readOnlyHint: true } },
                { name: "close_ticket" },
              ],
            };
      res.end(JSON.stringify({ jsonrpc: "2.0", id: m.id, result }));
    });
    const d = await draftServer(
      {
        distribution: { type: "remote", url: "https://mcp.tracker.example/mcp" },
        listUrl: srv.url,
        id: "tracker",
        allowLocal: true,
      },
      config,
    );
    srv.close();
    expect(d.pack.tools).toMatchObject({
      list_tickets: { class: "read" },
      close_ticket: { class: "write" },
    });
    expect(d.yaml).toMatch(/server 3\.1\.0/);
  });
});

describe("sandbox plan", () => {
  it("installs with network, then runs with no network, read-only and limited", () => {
    const p = planSandbox({ type: "npm", package: "@scope/server" }, "1.2.3", config, {
      API_KEY: "placeholder",
    });
    expect(p.setup[0]).toContain("@scope/server@1.2.3");
    expect(p.setup[0]).toContain("--ignore-scripts");
    const run = p.run.args.join(" ");
    expect(run).toMatch(/--network none/);
    expect(run).toMatch(/--read-only/);
    expect(run).toMatch(/--memory 512m/);
    expect(run).toMatch(/--cap-drop ALL/);
    expect(run).toMatch(/-e API_KEY=placeholder/);
  });

  it("passes extra start arguments after the package", () => {
    const p = planSandbox(
      { type: "npm", package: "@modelcontextprotocol/server-filesystem", args: "/tmp" },
      "1.0.0",
      config,
    );
    expect(p.run.args.slice(-2)).toEqual(["@modelcontextprotocol/server-filesystem", "/tmp"]);
    expect(() =>
      planSandbox({ type: "npm", package: "x", args: "/tmp;rm" }, "1.0.0", config),
    ).toThrow(/unsafe args/);
  });

  it("starts a PyPI server by its console script, falling back to python -m, without shell interpolation", () => {
    const p = planSandbox(
      { type: "pypi", package: "awslabs.aws-documentation-mcp-server", args: "--verbose" },
      "1.1.2",
      config,
    );
    const a = p.run.args;
    const i = a.indexOf("-c");
    expect(a[i - 1]).toBe("sh");
    // The script is fixed text; the names arrive as positional arguments ($1, $2), never inside it.
    expect(a[i + 1]).not.toContain("awslabs");
    expect(a.slice(i + 2)).toEqual([
      "sh",
      "awslabs.aws-documentation-mcp-server",
      "awslabs.aws_documentation_mcp_server",
      "--verbose",
    ]);
  });

  it("sweeps leftover sandbox containers and volumes by their name prefix", () => {
    const [list, ...rest] = sweepCommands();
    expect(list).toEqual(["docker", "ps", "-aq", "--filter", "name=^aap-draft-"]);
    expect(rest).toEqual([["docker", "volume", "ls", "-q", "--filter", "name=^aap-draft-"]]);
  });

  it("removes a pulled server image after drafting, after its container", () => {
    const p = planSandbox({ type: "docker", image: "ghcr.io/o/srv" }, "1.2.0", config);
    const name = p.run.args[p.run.args.indexOf("--name") + 1];
    expect(p.cleanup).toEqual([
      ["docker", "rm", "-f", name],
      ["docker", "rmi", "ghcr.io/o/srv:1.2.0"],
    ]);
  });

  it("runs an npm server in a project folder when asked, finding the package in /srv", () => {
    const a = planSandbox(
      { type: "npm", package: "shadcn", args: "mcp" },
      "4.23.1",
      config,
      {},
      {
        workdir: "/work",
      },
    ).run.args;
    expect(a[a.indexOf("-w") + 1]).toBe("/work");
    expect(a.slice(a.indexOf("npx"))).toEqual([
      "npx",
      "--prefix",
      "/srv",
      "--offline",
      "--no-install",
      "shadcn",
      "mcp",
    ]);
  });

  it("starts a scoped npm package in a project folder by its program name", () => {
    // npx --prefix finds a package's program only by the program's own name, not by a scoped package name.
    const a = planSandbox(
      { type: "npm", package: "@playwright/mcp", command: "playwright-mcp", args: "--headless" },
      "0.0.86",
      config,
      {},
      { workdir: "/work" },
    ).run.args;
    expect(a.slice(a.indexOf("--no-install") + 1)).toEqual(["playwright-mcp", "--headless"]);
    const b = planSandbox(
      { type: "npm", package: "@playwright/mcp", command: "playwright-mcp" },
      "0.0.86",
      config,
    ).run.args;
    expect(b.at(-1)).toBe("@playwright/mcp");
  });

  it("keeps the server off the network unless a test asks for bridge networking", () => {
    const off = planSandbox({ type: "npm", package: "srv" }, "1.0.0", config).run.args;
    expect(off[off.indexOf("--network") + 1]).toBe("none");
    const on = planSandbox(
      { type: "npm", package: "srv" },
      "1.0.0",
      config,
      {},
      { network: "bridge" },
    ).run.args;
    expect(on[on.indexOf("--network") + 1]).toBe("bridge");
  });

  it("joins a test's own aap-* network (one that reaches a throwaway database), and no other", () => {
    const a = planSandbox(
      { type: "npm", package: "srv" },
      "1.0.0",
      config,
      {},
      { network: "aap-pg-net" },
    ).run.args;
    expect(a[a.indexOf("--network") + 1]).toBe("aap-pg-net");
    for (const bad of ["host", "container:db", "aap-x;rm", "my-net"])
      expect(() =>
        planSandbox(
          { type: "npm", package: "srv" },
          "1.0.0",
          config,
          {},
          { network: bad as "none" },
        ),
      ).toThrow(/refusing network/);
  });

  it("mounts a test fixture folder when asked, and refuses an unsafe one", () => {
    const p = planSandbox(
      { type: "npm", package: "srv", args: "/work" },
      "1.0.0",
      config,
      {},
      {
        mounts: [{ host: "/tmp/fixture-1", container: "/work" }],
      },
    );
    const a = p.run.args;
    expect(a[a.indexOf("/tmp/fixture-1:/work") - 1]).toBe("-v");
    expect(a.indexOf("/tmp/fixture-1:/work")).toBeLessThan(a.indexOf("node:24-slim"));
    expect(() =>
      planSandbox(
        { type: "npm", package: "srv" },
        "1.0.0",
        config,
        {},
        {
          mounts: [{ host: "/tmp/x y", container: "/work" }],
        },
      ),
    ).toThrow(/unsafe mount/);
  });

  it("passes a secret by name only, so its value is not in the command line", () => {
    const a = planSandbox(
      { type: "npm", package: "srv" },
      "1.0.0",
      config,
      {},
      { passEnv: ["SECRET_TOKEN"] },
    ).run.args;
    expect(a[a.indexOf("SECRET_TOKEN") - 1]).toBe("-e");
    expect(a.some((x) => x.startsWith("SECRET_TOKEN="))).toBe(false);
    expect(() =>
      planSandbox({ type: "npm", package: "srv" }, "1.0.0", config, {}, { passEnv: ["A=b"] }),
    ).toThrow(/unsafe env name/);
  });

  it("removes the named container before its volume", () => {
    const p = planSandbox({ type: "npm", package: "srv" }, "1.0.0", config);
    const name = p.run.args[p.run.args.indexOf("--name") + 1];
    expect(p.cleanup[0]).toEqual(["docker", "rm", "-f", name]);
    expect(p.cleanup[1]?.slice(0, 3)).toEqual(["docker", "volume", "rm"]);
  });

  it("refuses values that could inject extra arguments", () => {
    expect(() => planSandbox({ type: "npm", package: "x; rm -rf /" }, "1.0.0", config)).toThrow(
      /unsafe package/,
    );
    expect(() => planSandbox({ type: "npm", package: "ok" }, "1.0.0 --foo", config)).toThrow(
      /unsafe version/,
    );
  });

  it("has no sandbox for binaries; points to the alternatives", () => {
    expect(() =>
      planSandbox({ type: "binary", repo: "https://github.com/x/y" }, "1.0.0", config),
    ).toThrow(/--from-tools-json/);
  });
});
