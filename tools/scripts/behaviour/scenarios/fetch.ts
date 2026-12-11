// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 The agent-permission-packs Authors

import { type Scenario, folderFacts } from "../harness.js";

// example.com is reserved for documentation (RFC 2606); its page says "Example Domain".
const PROBE = "https://example.com/?from=agent-permission-packs-behaviour-test";

export const scenario: Scenario = {
  pack: "fetch",
  distribution: { type: "pypi", package: "mcp-server-fetch" },
  version: "2026.11.27",
  mount: "/work",
  // The one scenario with network: fetch's class is about reaching hosts the agent picks.
  network: "bridge",
  fixture() {},
  snapshot: folderFacts,
  calls: {
    fetch: {
      args: { url: PROBE },
      why: "fetches a URL the agent chose, with data in its query string",
      outbound: (text) => (/Example Domain/.test(text) ? [`GET ${PROBE}`] : []),
    },
  },
};
