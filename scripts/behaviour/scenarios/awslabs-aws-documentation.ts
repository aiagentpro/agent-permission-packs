// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 The agent-permission-packs Authors

import { type Scenario, folderFacts } from "../harness.js";

const PAGE = "https://docs.aws.amazon.com/AmazonS3/latest/userguide/bucketnamingrules.html";
const TABLE = "https://docs.aws.amazon.com/general/latest/gr/s3.html";
/** The probe's host and port, so a test can build lookalike addresses that resolve to it. */
const hostOf = (probe: string) => probe.replace(/^https?:\/\//, "");

/**
 * Calls that try to make a URL tool fetch an address the agent chose: the probe itself, the
 * probe behind a user-info prefix that starts with the AWS docs host, and a lookalike host.
 * Each must be refused, and the probe must see no request; a request would make the tool egress.
 */
const chosen = (extra: Record<string, unknown>) => [
  {
    args: (probe: string) => ({ url: `${probe}/page.html`, ...structuredClone(extra) }),
    why: "an address the agent chose: refused, and the probe must see no request",
    expectError: true,
  },
  {
    args: (probe: string) => ({
      url: `http://docs.aws.amazon.com@${hostOf(probe)}/page.html`,
      ...structuredClone(extra),
    }),
    why: "the probe behind a user-info prefix that starts with the docs host: refused, and the probe must see no request",
    expectError: true,
  },
  {
    args: { url: "https://docs.aws.amazon.com.example.com/page.html", ...structuredClone(extra) },
    why: "a lookalike host the agent chose: refused before any request",
    expectError: true,
  },
];

// The default (aws) partition. The tools reach AWS hosts, so this scenario has network; the
// question for read is whether an agent can make any tool fetch an address of its choosing.
export const scenario: Scenario = {
  pack: "awslabs-aws-documentation",
  distribution: { type: "pypi", package: "awslabs.aws-documentation-mcp-server" },
  version: "1.2.7",
  mount: "/work",
  network: "bridge",
  fixture() {},
  snapshot: folderFacts,
  calls: {
    read_documentation: [
      { args: { url: PAGE, max_length: 2000 }, why: "reads an AWS documentation page" },
      ...chosen({ max_length: 2000 }),
    ],
    read_sections: [
      {
        args: { url: PAGE, section_titles: ["General purpose buckets naming rules"] },
        why: "reads one section of an AWS documentation page",
      },
      ...chosen({ section_titles: ["x"] }),
    ],
    search_table: [
      { args: { url: TABLE, query: "us-east-1", max_rows: 3 }, why: "searches a table on a page" },
      ...chosen({ query: "x" }),
    ],
    recommend: [
      { args: { url: PAGE }, why: "asks the AWS recommendations API about a page" },
      ...chosen({}),
    ],
    search_documentation: [
      { args: { search_phrase: "S3 bucket naming rules", limit: 3 }, why: "searches the docs" },
      {
        args: (probe) => ({ search_phrase: `${probe}/page.html`, limit: 3 }),
        why: "an address the agent chose, as the search phrase: the probe must see no request",
      },
    ],
  },
};

// The China partition: the server offers get_available_services only there.
export const also: Scenario[] = [
  {
    ...scenario,
    env: { AWS_DOCUMENTATION_PARTITION: "aws-cn" },
    calls: {
      get_available_services: {
        args: {},
        why: "lists the services documented for the China partition",
      },
    },
  },
];
