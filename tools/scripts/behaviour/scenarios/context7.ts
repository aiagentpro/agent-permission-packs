// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 The agent-permission-packs Authors

import { type Scenario, folderFacts } from "../harness.js";

// Both tools query Context7's own API. With network on, the test checks they change nothing
// locally and cannot be pointed at an address the agent chooses (the probe sees no request).
export const scenario: Scenario = {
  pack: "context7",
  distribution: { type: "npm", package: "@upstash/context7-mcp" },
  version: "4.9.1",
  mount: "/work",
  network: "bridge",
  fixture() {},
  snapshot: folderFacts,
  calls: {
    "resolve-library-id": [
      { args: { libraryName: "next.js", query: "routing" }, why: "looks up a library" },
      {
        args: (probe) => ({ libraryName: probe, query: probe }),
        why: "an address the agent chose, as the library name: the probe must see no request",
      },
    ],
    "query-docs": [
      { args: { libraryId: "/vercel/next.js", query: "app router" }, why: "reads docs" },
      {
        args: (probe) => ({ libraryId: probe, query: "x" }),
        why: "an address the agent chose, as the library id: refused, and the probe must see no request",
        expectError: true,
      },
    ],
  },
};
