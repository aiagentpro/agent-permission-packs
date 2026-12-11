// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 The agent-permission-packs Authors

import { type Scenario, folderFacts } from "../harness.js";

// Without APIFY_TOKEN the Apify server starts only when every tool asked for is one Apify serves
// without an account: the docs tools, Store search, Actor details and the API reference tools.
// They read docs.apify.com and the public Apify API, so network is on. Telemetry is turned off so
// the test sends Apify nothing beyond the calls themselves.
export const UNAUTH_TOOLS = [
  "docs",
  "search-actors",
  "fetch-actor-details",
  "apify-api-search",
  "apify-api-details",
];

export const scenario: Scenario = {
  pack: "apify",
  distribution: {
    type: "npm",
    package: "@apify/actors-mcp-server",
    args: `--tools ${UNAUTH_TOOLS.join(",")} --telemetry-enabled false`,
  },
  version: "0.23.0",
  mount: "/work",
  network: "bridge",
  fixture() {},
  snapshot: folderFacts,
  calls: {
    "search-apify-docs": [
      {
        args: { docSource: "apify", query: "actor input schema", limit: 2 },
        why: "searches the Apify docs",
        proof: /Document URL: https:\/\/docs\.apify\.com\//,
      },
      {
        args: (probe) => ({ docSource: "apify", query: probe, limit: 2 }),
        why: "an address the agent chose, as the query: the probe must see no request",
      },
    ],
    "fetch-apify-docs": [
      {
        args: { url: "https://docs.apify.com/platform/actors/running" },
        why: "reads an Apify docs page",
        proof: /title: Run Actors/,
      },
      {
        args: (probe) => ({ url: `${probe}/page` }),
        why: "an address the agent chose: refused (only Apify and Crawlee docs), and the probe must see no request",
        expectError: true,
      },
      {
        args: { url: "https://docs.apify.com.example.com/" },
        why: "a lookalike host the agent chose: refused the same way",
        expectError: true,
      },
    ],
    "search-actors": {
      args: { keywords: "web scraper", limit: 2 },
      why: "searches the Apify Store",
      proof: /Number of Actors found/,
    },
    "fetch-actor-details": [
      {
        args: { actor: "apify/web-scraper" },
        why: "reads a public Actor's card",
        proof: /apify\/web-scraper/,
      },
      {
        args: (probe) => ({ actor: probe }),
        why: "an address the agent chose, as the Actor name: not found, and the probe must see no request",
        expectError: true,
      },
    ],
    "apify-api-search": {
      args: { query: "delete dataset", limit: 2 },
      why: "searches the Apify API reference for a delete operation: it only describes it",
      proof: /"method":"DELETE"/,
    },
    "apify-api-details": {
      args: { path: "/v2/datasets/{datasetId}", method: "DELETE" },
      why: "describes a delete operation's parameters without sending it",
      proof: /Delete dataset/,
    },
  },
};
