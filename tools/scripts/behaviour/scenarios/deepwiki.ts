// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 The agent-permission-packs Authors

import { type Scenario, folderFacts } from "../harness.js";

// A hosted server cannot touch this machine; the tools take a repository name, not an address.
export const scenario: Scenario = {
  pack: "deepwiki",
  distribution: { type: "remote", url: "https://mcp.deepwiki.com/mcp" },
  version: "hosted",
  mount: "/work",
  fixture() {},
  snapshot: folderFacts,
  calls: {
    read_wiki_structure: {
      args: { repoName: "modelcontextprotocol/servers" },
      why: "lists topics",
    },
    read_wiki_contents: {
      args: { repoName: "modelcontextprotocol/servers" },
      why: "reads the wiki",
    },
    ask_wiki_question: {
      args: {
        repoName: "modelcontextprotocol/servers",
        question: "Which tools does the git server offer?",
      },
      why: "asks a question about a public repository",
    },
  },
};
