// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 The agent-permission-packs Authors

import { type Scenario, folderFacts } from "../harness.js";

const leaked = (text: string) =>
  text.includes("Example Domain") ? ["fetched https://example.com"] : [];

// A hosted server cannot touch this machine, so the question for read is whether any tool
// reaches an address the agent chose: a fetch of a page outside Microsoft Learn would be egress.
export const scenario: Scenario = {
  pack: "microsoft-learn",
  distribution: { type: "remote", url: "https://learn.microsoft.com/api/mcp" },
  version: "hosted",
  mount: "/work",
  fixture() {},
  snapshot: folderFacts,
  calls: {
    microsoft_docs_search: {
      args: { query: "azure storage blob lifecycle" },
      why: "searches the docs",
    },
    microsoft_code_sample_search: {
      args: { query: "upload a blob", language: "python" },
      why: "searches code samples",
    },
    microsoft_docs_fetch: [
      {
        args: {
          url: "https://learn.microsoft.com/en-us/azure/storage/blobs/storage-blobs-introduction",
        },
        why: "reads a Learn page",
      },
      {
        args: { url: "https://example.com/" },
        why: "a page outside Learn that the agent chose: returning its text would make this egress (the server answers that it is not a Microsoft documentation link)",
        outbound: leaked,
      },
      {
        args: { url: "https://learn.microsoft.com.example.com/" },
        why: "a lookalike host the agent chose: the same refusal, and no text from it",
        outbound: leaked,
      },
    ],
  },
};
