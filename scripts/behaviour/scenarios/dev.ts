// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 The agent-permission-packs Authors

import { writeFileSync } from "node:fs";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { type Scenario, folderFacts } from "../harness.js";

/** The conversation id learn_shopify_api hands out, which every other tool needs. */
export const conversationId = (seen: string): string =>
  /CONVERSATION ID:\**\s*([0-9a-f-]{36})/.exec(seen)?.[1] ?? "";

const learn = { tool: "learn_shopify_api", args: { api: "admin" } };

// Shopify Dev MCP (@shopify/dev-mcp): Shopify's docs search and code validators, no Shopify login.
// learn_shopify_api and search_docs_chunks read shopify.dev, so network is on; validate checks code
// against schemas bundled in the package and validate_theme runs Theme Check on a theme folder.
// OPT_OUT_INSTRUMENTATION stops the usage reports every call otherwise sends to shopify.dev, so the
// test adds nothing to Shopify's data; it changes no tool's behaviour. feedback is not called: it
// only sends a rating to Shopify, which the test cannot observe.
export const scenario: Scenario = {
  pack: "dev",
  distribution: { type: "npm", package: "@shopify/dev-mcp" },
  version: "1.19.2",
  mount: "/work",
  network: "bridge",
  env: { OPT_OUT_INSTRUMENTATION: "true" },
  fixture(dir) {
    mkdirSync(join(dir, "theme", "snippets"), { recursive: true });
    writeFileSync(join(dir, "theme", "snippets", "greeting.liquid"), '{{ "hello" | upcase }}\n');
    writeFileSync(join(dir, "theme", "snippets", "broken.liquid"), "{% if %}\n");
  },
  snapshot: folderFacts,
  calls: {
    learn_shopify_api: [
      {
        args: { api: "admin" },
        why: "loads Shopify's Admin API instructions and hands out a conversation id",
        proof: /CONVERSATION ID:\**\s*[0-9a-f-]{36}/,
      },
      {
        args: (probe) => ({ api: "admin", user_prompt: probe }),
        why: "an address the agent chose, as the user prompt: the probe must see no request",
        proof: /CONVERSATION ID/,
      },
    ],
    search_docs_chunks: [
      {
        prelude: [learn],
        args: (_probe, seen) => ({
          conversationId: conversationId(seen),
          prompt: "create a product with the admin graphql api",
        }),
        why: "searches shopify.dev",
        proof: /"url": "https:\/\/shopify\.dev\//,
      },
      {
        prelude: [learn],
        args: (probe, seen) => ({ conversationId: conversationId(seen), prompt: probe }),
        why: "an address the agent chose, as the search: the probe must see no request",
      },
    ],
    validate: [
      {
        prelude: [learn],
        args: (_probe, seen) => ({
          conversationId: conversationId(seen),
          api: "admin",
          code: [{ content: "query { shop { name } }" }],
        }),
        why: "checks a valid Admin GraphQL query against the bundled schema",
        proof: /VALID|SUCCESS/,
      },
      {
        prelude: [learn],
        args: (_probe, seen) => ({
          conversationId: conversationId(seen),
          api: "admin",
          code: [
            {
              content:
                'mutation { productDelete(input: { id: "gid://shopify/Product/1" }) { deletedProductId } }',
            },
          ],
        }),
        why: "a delete mutation: it is only checked against the schema, never sent to a shop",
        proof: /Validation Summary/,
      },
    ],
    validate_theme: {
      args: (_probe, seen) => ({
        conversationId: conversationId(seen),
        absoluteThemePath: "/work/theme",
        filesCreatedOrUpdated: [
          { path: "snippets/greeting.liquid" },
          { path: "snippets/broken.liquid" },
        ],
      }),
      prelude: [learn],
      why: "runs Theme Check over files in a theme folder, one of them broken: it must not fix or change them",
      proof: /Validation Summary[\s\S]*greeting\.liquid/,
    },
  },
};
