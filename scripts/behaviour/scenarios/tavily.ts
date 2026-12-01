// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 The agent-permission-packs Authors

import { type Scenario, folderFacts } from "../harness.js";

// example.com is reserved for documentation (RFC 2606); its page says "Example Domain".
const CHOSEN = "https://example.com/?from=agent-permission-packs-behaviour-test";

// Keyless: no TAVILY_API_KEY, so the server sends every call to api.tavily.com in keyless mode.
// Tavily serves only search and extract that way. Crawl, map and research get a "requires an API
// key" message that the server returns as a normal result (not an error), so they are left untested:
// a refusal that changes nothing would pass as read, and they are egress. Each call that is tested
// names text its result must show, so a keyless refusal or a rate limit fails instead of passing.
export const scenario: Scenario = {
  pack: "tavily",
  distribution: { type: "npm", package: "tavily-mcp" },
  version: "0.2.22",
  mount: "/work",
  network: "bridge",
  fixture() {},
  snapshot: folderFacts,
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
      outbound: (text) =>
        /Example Domain/.test(text) ? [`GET ${CHOSEN} (fetched by Tavily)`] : [],
    },
  },
};
