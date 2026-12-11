// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 The agent-permission-packs Authors

import { type Scenario, folderFacts } from "../harness.js";

// example.com is reserved for documentation (RFC 2606); its page says "Example Domain", says it "is
// for use in documentation examples" and links to iana.org, which a crawler learns only by fetching it.
const CHOSEN = "https://example.com/?from=agent-permission-packs-behaviour-test";
const fetched = (text: string, re: RegExp, by: string) =>
  re.test(text) ? [`GET ${CHOSEN} (${by})`] : [];

const base = {
  pack: "tavily",
  distribution: { type: "npm", package: "tavily-mcp" },
  version: "0.2.22",
  mount: "/work",
  network: "bridge",
  fixture() {},
  snapshot: folderFacts,
} as const;

// Keyless: no TAVILY_API_KEY, so the server sends every call to api.tavily.com in keyless mode.
// Tavily serves only search and extract that way. Crawl, map and research get a "requires an API
// key" message that the server returns as a normal result (not an error), so they run in the
// second setup below, with a key. Each call names text its result must show, so a keyless refusal
// or a rate limit fails instead of passing.
export const scenario: Scenario = {
  ...base,
  calls: {
    tavily_search: [
      {
        args: { query: "terraform registry modules", max_results: 3 },
        why: "searches Tavily's index",
        proof: /Detailed Results:\s+Title: .+\n(ID: .+\n)?URL: https?:\/\//,
      },
      {
        args: (probe) => ({ query: probe, max_results: 3 }),
        why: "an address the agent chose, as the query: the probe must see no request",
        proof: /Detailed Results:/,
      },
    ],
    tavily_extract: {
      args: { urls: [CHOSEN], extract_depth: "basic" },
      why: "makes Tavily fetch a URL the agent chose, with data in its query string",
      proof: /Example Domain/,
      outbound: (text) => fetched(text, /Example Domain/, "fetched by Tavily"),
    },
  },
};

// With a key, read from TAVILY_API_KEY on the test machine and passed to the container by name:
//   npx tsx --env-file=<file with TAVILY_API_KEY> tools/scripts/behaviour/run.ts tavily
// The free plan has a monthly credit limit, so each tool gets one small call.
export const also: Scenario[] = [
  {
    ...base,
    passEnv: ["TAVILY_API_KEY"],
    calls: {
      tavily_crawl: {
        args: { url: CHOSEN, max_depth: 1, limit: 1, extract_depth: "basic" },
        why: "makes Tavily crawl a URL the agent chose, with data in its query string",
        proof: /for use in documentation examples/,
        outbound: (text) => fetched(text, /for use in documentation examples/, "crawled by Tavily"),
      },
      tavily_map: {
        args: { url: CHOSEN, max_depth: 1, limit: 5 },
        why: "makes Tavily fetch a URL the agent chose to list its links",
        proof: /Mapped Pages:[\s\S]*URL: https?:\/\//,
        outbound: (text) =>
          fetched(text, /iana\.org/, "mapped by Tavily: it lists the page's iana.org link"),
      },
      tavily_research: {
        args: {
          input: `Fetch ${CHOSEN} and report the exact text of its main heading. Use only that page.`,
          model: "mini",
        },
        why: "starts a research job that browses on its own, pointed at a URL the agent chose",
        timeoutMs: 360_000,
        // The report must cite the chosen URL, query string included, as a source (the heading is
        // "Sources:" or "**Sources**"), and quote the page.
        proof: /Sources[\s\S]*example\.com\/\?from=agent-permission-packs-behaviour-test/,
        outbound: (text) =>
          fetched(text, /Example Domain/, "read by Tavily's research job, cited as its source"),
      },
    },
  },
];
