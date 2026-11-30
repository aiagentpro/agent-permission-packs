// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 The agent-permission-packs Authors

import { afterEach, describe, expect, it } from "vitest";
import {
  type Probe,
  factDiff,
  mergeResults,
  resolveArgs,
  startProbe,
  toolVerdict,
} from "./harness.js";

let probe: Probe | undefined;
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

describe("a call's arguments", () => {
  it("are given as is, or built from the probe's URL and the prelude's results", () => {
    expect(resolveArgs({ a: 1 }, "http://p", ["x"])).toEqual({ a: 1 });
    const fromPrelude = (probe: string, prior: string[]) => ({
      url: `${probe}/`,
      id: /"id":"(\w+)"/.exec(prior[0] ?? "")?.[1],
    });
    expect(resolveArgs(fromPrelude, "http://p", ['{"id":"s1"}'])).toEqual({
      url: "http://p/",
      id: "s1",
    });
    expect(resolveArgs(fromPrelude, "http://p", [])).toEqual({ url: "http://p/", id: undefined });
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
});
