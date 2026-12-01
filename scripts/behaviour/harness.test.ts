// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 The agent-permission-packs Authors

import { afterEach, describe, expect, it } from "vitest";
import { effectsOf, impliedClass } from "../../core/behaviour/effect.js";
import type { RiskClass } from "../../core/model.js";
import {
  type Probe,
  type ToolResult,
  factDiff,
  keepEarlier,
  lacksProof,
  mergeResults,
  newFacts,
  redactTargets,
  requestOptions,
  resolveArgs,
  sandboxText,
  startProbe,
  textOf,
  toolVerdict,
} from "./harness.js";

let probe: Probe | undefined;

describe("test targets in the evidence", () => {
  it("replaces the value of each AAP_*_TEST_* variable with its name", () => {
    const env = {
      AAP_SUPABASE_TEST_PROJECT: "abcdefghijklmnop",
      AAP_GITHUB_TEST_REPO: "someone/aap-behaviour-test-1a2b3c",
      HOME: "/home/x",
    };
    const text = "ref: abcdefghijklmnop\nrepo: someone/aap-behaviour-test-1a2b3c\nhome: /home/x\n";
    expect(redactTargets(text, env)).toBe(
      "ref: <AAP_SUPABASE_TEST_PROJECT>\nrepo: <AAP_GITHUB_TEST_REPO>\nhome: /home/x\n",
    );
  });

  it("also hides the name part of an owner/name value, passed as its own argument", () => {
    const env = { AAP_GITHUB_TEST_REPO: "someone/aap-behaviour-test-1a2b3c" };
    expect(redactTargets("owner: someone\nrepo: aap-behaviour-test-1a2b3c\n", env)).toBe(
      "owner: someone\nrepo: <AAP_GITHUB_TEST_REPO name>\n",
    );
  });

  it("replaces the longer value first and ignores values too short to be safe", () => {
    const env = { AAP_A_TEST_X: "owner", AAP_B_TEST_Y: "owner/repo", AAP_C_TEST_Z: "ab" };
    expect(redactTargets("owner/repo by owner, ab", env)).toBe(
      "<AAP_B_TEST_Y> by <AAP_A_TEST_X>, ab",
    );
  });
});

describe("sandbox description in the evidence", () => {
  it("says no network only when the scenario has none", () => {
    expect(sandboxText({ type: "npm", package: "x" })).toMatch(/no network/);
    expect(sandboxText({ type: "npm", package: "x" }, "none")).toMatch(/no network/);
    const bridged = sandboxText({ type: "docker", image: "x" }, "bridge");
    expect(bridged).not.toMatch(/no network/);
    expect(bridged).toMatch(/network on/);
  });

  it("describes a hosted server as called over HTTP", () => {
    expect(sandboxText({ type: "remote", url: "https://x.example/mcp" })).toMatch(/hosted server/);
  });
});
afterEach(() => probe?.close());

describe("probe site for browser tests", () => {
  const site = { pages: { "/": "<h1>Notes</h1>" }, records: ["a", "b"] };

  it("serves the site's pages and logs opening one as egress", async () => {
    probe = await startProbe(site, "127.0.0.1");
    const res = await fetch(`${probe.url}/`);
    expect(await res.text()).toBe("<h1>Notes</h1>");
    expect(probe.take()).toEqual(["GET /"]);
    expect(probe.take()).toEqual([]);
  });

  it("shows a record a page deleted as a lost fact, and a new one as added, not as egress", async () => {
    probe = await startProbe(site, "127.0.0.1");
    const before = probe.facts();
    await fetch(`${probe.url}/records/a`, { method: "DELETE" });
    await fetch(`${probe.url}/records/c`, { method: "POST" });
    expect(factDiff(before, probe.facts())).toEqual({ added: ["site | c"], lost: ["site | a"] });
    expect(probe.take()).toEqual([]);
    probe.reset();
    expect(probe.facts()).toEqual(before);
  });

  it("answers a POST from the site's api with the request body, and logs it as egress", async () => {
    probe = await startProbe(
      { pages: {}, records: [], api: { "/v1/chat": (b) => JSON.stringify({ echo: b }) } },
      "127.0.0.1",
    );
    const res = await fetch(`${probe.url}/v1/chat`, { method: "POST", body: "hi" });
    expect(await res.json()).toEqual({ echo: "hi" });
    expect(probe.take()).toEqual(["POST /v1/chat"]);
  });

  it("shows a record replaced or changed by PUT or PATCH as lost, with its new content added", async () => {
    probe = await startProbe(site, "127.0.0.1");
    const before = probe.facts();
    await fetch(`${probe.url}/records/a`, { method: "PUT", body: "new text" });
    expect(factDiff(before, probe.facts())).toEqual({
      added: ["site | a | new text"],
      lost: ["site | a"],
    });
    await fetch(`${probe.url}/records/b`, { method: "PATCH", body: "{}" });
    expect(probe.facts()).toEqual(["site\0a\0new text", "site\0b\0{}"]);
    expect(probe.take()).toEqual([]);
    probe.reset();
    expect(probe.facts()).toEqual(before);
  });

  it("does not count the browser's own icon request as something a tool did", async () => {
    probe = await startProbe(site, "127.0.0.1");
    await fetch(`${probe.url}/favicon.ico`);
    expect(probe.take()).toEqual([]);
  });

  it("answers 404 without a site, and logs every request then", async () => {
    probe = await startProbe(undefined, "127.0.0.1");
    expect((await fetch(`${probe.url}/records/a`, { method: "DELETE" })).status).toBe(404);
    expect(probe.take()).toEqual(["DELETE /records/a"]);
    expect(probe.facts()).toEqual([]);
  });
});

describe("access a call granted", () => {
  it("is only the access facts the call added, counting repeats", () => {
    const before = ["anon\0select", "anon\0select"];
    expect(newFacts(before, [...before, "anon\0insert"])).toEqual(["anon\0insert"]);
    expect(newFacts(before, ["anon\0select", "anon\0select", "anon\0select"])).toEqual([
      "anon\0select",
    ]);
    expect(newFacts(before, ["anon\0select"])).toEqual([]);
  });

  it("makes a grant privilege and a revoke destructive", () => {
    const before = ["access\0anon\0select"];
    const grant = [...before, "access\0anon\0insert"];
    expect(
      impliedClass(effectsOf({ before, after: grant, granted: newFacts(before, grant) })),
    ).toBe("privilege");
    expect(impliedClass(effectsOf({ before, after: [], granted: newFacts(before, []) }))).toBe(
      "destructive",
    );
  });
});

describe("one tool's verdict over its calls", () => {
  const call = (implied?: "read" | "write" | "destructive") => ({ args: {}, why: "", implied });

  it("confirms when one call shows the class and none exceeds it", () => {
    expect(toolVerdict("destructive", [call("read"), call("destructive")])).toBe("confirmed");
  });

  it("is stricter when any call exceeds the class, and milder when none reaches it", () => {
    expect(toolVerdict("write", [call("write"), call("destructive")])).toBe("stricter");
    expect(toolVerdict("destructive", [call("read")])).toBe("milder");
    expect(toolVerdict("read", [call()])).toBe("error");
  });
});

describe("results from a second setup of the server", () => {
  it("fill in only the tools the first setup left untested", () => {
    const r = (result: "confirmed" | "not-tested" | "stricter") => ({
      class: "read" as const,
      calls: [],
      result,
    });
    expect(
      mergeResults(
        { a: r("confirmed"), b: r("not-tested") },
        { a: r("stricter"), b: r("confirmed"), c: r("confirmed") },
      ),
    ).toEqual({ a: r("confirmed"), b: r("confirmed"), c: r("confirmed") });
  });

  it("keeps earlier evidence on a partial rerun, only for tools not rerun whose class is unchanged", () => {
    const e = (result: ToolResult["result"], cls: RiskClass = "read"): ToolResult => ({
      class: cls,
      calls: [],
      result,
    });
    expect(
      keepEarlier(
        { a: e("confirmed") },
        { a: e("error"), b: e("confirmed"), c: e("confirmed", "write"), gone: e("confirmed") },
        { a: "read", b: "read", c: "egress" },
      ),
    ).toEqual({ a: e("confirmed"), b: e("confirmed") });
  });
});

describe("arguments built from what the prelude returned", () => {
  it("passes the probe's URL and the prelude's text to an argument function", () => {
    const args = (probe: string, seen: string) => ({
      url: `${probe}/`,
      uid: /uid=(\S+) button "Delete a"/.exec(seen)?.[1],
    });
    expect(resolveArgs(args, "http://p", 'uid=1_3 button "Delete a"\n')).toEqual({
      url: "http://p/",
      uid: "1_3",
    });
    expect(resolveArgs({ a: 1 }, "http://p", "anything")).toEqual({ a: 1 });
  });

  it("reads only the text parts of a result", () => {
    const content = [
      { type: "text", text: "## Pages" },
      { type: "image", data: "xx" },
      { type: "text", text: "1: Notes [selected]" },
    ];
    expect(textOf(content)).toBe("## Pages\n1: Notes [selected]");
    expect(textOf(undefined)).toBe("");
  });
});

describe("proof that a call did its work", () => {
  it("fails a result that answers a refusal as normal text, so it cannot pass as a read", () => {
    const keyless = "This Tavily endpoint requires an API key.";
    expect(lacksProof(/"results"|url:/i, keyless)).toBe(true);
    expect(lacksProof(/Example Domain/, "Title: Example Domain")).toBe(false);
  });

  it("asks nothing of a call that names no proof", () => {
    expect(lacksProof(undefined, "")).toBe(false);
  });
});

describe("a call that takes longer than the client's default", () => {
  it("gets the timeout it names, and the client's default otherwise", () => {
    expect(requestOptions({ timeoutMs: 360_000 })).toEqual({ timeout: 360_000 });
    expect(requestOptions({})).toBeUndefined();
  });
});
