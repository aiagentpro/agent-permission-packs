// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 The agent-permission-packs Authors

import { type Scenario, folderFacts } from "../harness.js";

/** Proof that a call returned a page outside the Hub: example.com's text in the result. */
export const leaked = (text: string): string[] =>
  text.includes("Example Domain") ? ["fetched https://example.com"] : [];

// The hosted Hugging Face server with no token serves only hf_whoami, hub_repo_search,
// hub_repo_details and hf_fs, all reads of public Hub data. A hosted server cannot touch this
// machine, so the question for read is whether any of them reaches an address the agent chose:
// returning example.com's text would make it egress.
export const scenario: Scenario = {
  pack: "hf",
  distribution: { type: "remote", url: "https://huggingface.co/mcp" },
  version: "hosted",
  mount: "/work",
  fixture() {},
  snapshot: folderFacts,
  calls: {
    hf_whoami: {
      args: {},
      why: "reports the caller's identity; with no token it says the tools run anonymously",
      proof: /anonymously/,
    },
    hub_repo_search: {
      args: { query: "bert", repo_types: ["model"], limit: 3 },
      why: "searches public models on the Hub",
      proof: /google-bert\/bert-base-uncased/,
    },
    hub_repo_details: [
      {
        args: { repo_ids: ["google-bert/bert-base-uncased"] },
        why: "reads a public model's card and metadata",
        proof: /Type: Model[\s\S]*fill-mask/,
      },
      {
        args: { repo_ids: ["https://example.com/"] },
        why: "a URL the agent chose as the repo id: it must be looked up on the Hub, not fetched",
        proof: /Could not find repo/,
        outbound: leaked,
      },
    ],
    hf_fs: [
      {
        args: {
          operations: [
            { cmd: "cat", args: ["hf://models/google-bert/bert-base-uncased/config.json"] },
          ],
        },
        why: "reads a file from a public model repository",
        proof: /"model_type": "bert"/,
      },
      {
        args: { operations: [{ cmd: "ls", args: ["hf://models/trending", "--limit", "2"] }] },
        why: "lists trending models",
        proof: /hf_fs ls[\s\S]*hf:\/\/models\//,
      },
      {
        args: { operations: [{ cmd: "cat", args: ["https://example.com/"] }] },
        why: "a URL outside the Hub that the agent chose: refused (only hf:// URIs), and no text from it",
        expectError: true,
      },
    ],
  },
};
