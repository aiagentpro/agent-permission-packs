// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 The agent-permission-packs Authors

import { type Scenario, folderFacts } from "../harness.js";

// A hosted server cannot touch this machine, and neither tool takes an address.
export const scenario: Scenario = {
  pack: "cloudflare",
  distribution: { type: "remote", url: "https://docs.mcp.cloudflare.com/mcp" },
  version: "hosted",
  mount: "/work",
  fixture() {},
  snapshot: folderFacts,
  calls: {
    search_cloudflare_documentation: {
      args: { query: "R2 lifecycle rules" },
      why: "searches the docs",
    },
    migrate_pages_to_workers_guide: { args: {}, why: "returns a fixed guide" },
  },
};
