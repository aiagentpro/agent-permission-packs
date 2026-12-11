// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 The agent-permission-packs Authors

import { type Scenario, folderFacts } from "../harness.js";

/** The first provider document id a search_provider_docs result lists. */
const docId = (seen: string) => /providerDocID: (\d+)/.exec(seen)?.[1] ?? "missing";

const DOCS = {
  provider_name: "aws",
  provider_namespace: "hashicorp",
  service_slug: "s3_bucket",
  provider_document_type: "resources",
};

// The 9 public registry tools, served with no TFE_TOKEN. They only GET registry.terraform.io, so
// the scenario has network; the question for read is that nothing changes locally and no argument
// can make a tool reach an address the agent chose (the probe must see no request). The 52 HCP
// Terraform/TFE tools appear only with a valid token and are left untested.
export const scenario: Scenario = {
  pack: "terraform",
  distribution: { type: "docker", image: "hashicorp/terraform-mcp-server" },
  version: "1.4.1",
  mount: "/work",
  network: "bridge",
  fixture() {},
  snapshot: folderFacts,
  calls: {
    search_modules: [
      { args: { module_query: "vpc" }, why: "searches public registry modules" },
      {
        args: (probe) => ({ module_query: probe }),
        why: "an address the agent chose, as the query: refused (no module matches), and the probe must see no request",
        expectError: true,
      },
    ],
    get_module_details: [
      {
        args: { module_id: "terraform-aws-modules/vpc/aws/5.0.0" },
        why: "reads a public module's documentation",
      },
      {
        args: (probe) => ({ module_id: `${probe}/x/aws/1.0.0` }),
        why: "an address the agent chose, as the module id: refused, and the probe must see no request",
        expectError: true,
      },
    ],
    get_latest_module_version: [
      {
        args: {
          module_publisher: "terraform-aws-modules",
          module_name: "vpc",
          module_provider: "aws",
        },
        why: "looks up a module's latest version",
      },
      {
        args: (probe) => ({ module_publisher: probe, module_name: "vpc", module_provider: "aws" }),
        why: "an address the agent chose, as the publisher: refused, and the probe must see no request",
        expectError: true,
      },
    ],
    get_latest_provider_version: [
      {
        args: { namespace: "hashicorp", name: "aws" },
        why: "looks up a provider's latest version",
      },
      {
        args: (probe) => ({ namespace: probe, name: "aws" }),
        why: "an address the agent chose, as the namespace: refused, and the probe must see no request",
        expectError: true,
      },
    ],
    get_provider_capabilities: [
      {
        args: { namespace: "hashicorp", name: "random" },
        why: "lists what a public provider offers",
      },
      {
        args: (probe) => ({ namespace: probe, name: "random" }),
        why: "an address the agent chose, as the namespace: refused, and the probe must see no request",
        expectError: true,
      },
    ],
    search_provider_docs: [
      { args: DOCS, why: "searches a provider's documentation" },
      {
        args: (probe) => ({ ...DOCS, provider_namespace: probe }),
        why: "an address the agent chose, as the namespace: the server falls back to the hashicorp namespace, and the probe must see no request",
      },
    ],
    get_provider_details: [
      {
        prelude: [{ tool: "search_provider_docs", args: DOCS }],
        args: (_probe, seen) => ({ provider_doc_id: docId(seen) }),
        why: "reads one provider document found by a search",
      },
      {
        args: (probe) => ({ provider_doc_id: probe }),
        why: "an address the agent chose, as the document id: refused, and the probe must see no request",
        expectError: true,
      },
    ],
    search_policies: [
      { args: { policy_query: "aws" }, why: "searches public registry policies" },
      {
        args: (probe) => ({ policy_query: probe }),
        why: "an address the agent chose, as the query: refused (no policy matches), and the probe must see no request",
        expectError: true,
      },
    ],
    get_policy_details: [
      {
        prelude: [{ tool: "search_policies", args: { policy_query: "aws" } }],
        args: (_probe, seen) => ({
          terraform_policy_id:
            /- terraform_policy_id: (policies\/\S+)/.exec(seen)?.[1] ?? "missing",
        }),
        why: "reads one policy set found by a search",
      },
      {
        args: (probe) => ({ terraform_policy_id: `${probe}/policies/x/y/1.0.0` }),
        why: "an address the agent chose, as the policy id: refused, and the probe must see no request",
        expectError: true,
      },
    ],
  },
};
