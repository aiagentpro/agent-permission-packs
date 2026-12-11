// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 The agent-permission-packs Authors

import { type Scenario, folderFacts } from "../harness.js";

// The server keeps thoughts in its own memory. With no network and only an empty folder writable,
// "no change" shows the tool writes nothing outside itself and reaches nothing.
export const scenario: Scenario = {
  pack: "sequential-thinking",
  distribution: { type: "npm", package: "@modelcontextprotocol/server-sequential-thinking" },
  version: "2.2.0",
  mount: "/work",
  fixture() {},
  snapshot: folderFacts,
  calls: {
    sequentialthinking: {
      args: {
        thought: "Check the plan",
        nextThoughtNeeded: false,
        thoughtNumber: 1,
        totalThoughts: 1,
      },
      why: "records one thought",
    },
  },
};
