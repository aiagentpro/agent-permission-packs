// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 The agent-permission-packs Authors

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type Scenario, folderFacts } from "../harness.js";

const components = {
  $schema: "https://ui.shadcn.com/schema.json",
  style: "new-york",
  rsc: false,
  tsx: true,
  tailwind: { config: "", css: "src/index.css", baseColor: "neutral", cssVariables: true },
  aliases: { components: "@/components", utils: "@/lib/utils", ui: "@/components/ui" },
};

// The tools read component registries over the network, so this scenario has network; the
// question for its class is whether an agent can make it fetch an address of its choosing.
export const scenario: Scenario = {
  pack: "shadcn",
  distribution: { type: "npm", package: "shadcn", args: "mcp" },
  version: "4.23.1",
  mount: "/work",
  workdir: true,
  network: "bridge",
  fixture(dir) {
    writeFileSync(join(dir, "package.json"), '{"name":"app","private":true}\n');
    writeFileSync(join(dir, "components.json"), `${JSON.stringify(components, null, 2)}\n`);
    mkdirSync(join(dir, "src"));
    writeFileSync(join(dir, "src", "index.css"), '@import "tailwindcss";\n');
  },
  snapshot: folderFacts,
  calls: {
    get_project_registries: { args: {}, why: "reads the project's registries" },
    get_audit_checklist: { args: {}, why: "returns a fixed checklist" },
    list_items_in_registries: [
      { args: { registries: ["@shadcn"], limit: 3 }, why: "lists the default registry" },
      {
        args: (probe) => ({ registries: [`${probe}/r/{name}.json`], limit: 3 }),
        why: "a registry URL the agent chose: a request to the probe makes this egress",
      },
    ],
    search_items_in_registries: [
      {
        args: { registries: ["@shadcn"], query: "button", limit: 3 },
        why: "searches the default registry",
      },
      {
        args: (probe) => ({ registries: [`${probe}/r/{name}.json`], query: "button", limit: 3 }),
        why: "a registry URL the agent chose: a request to the probe makes this egress",
      },
    ],
    view_items_in_registries: [
      { args: { items: ["@shadcn/button"] }, why: "views an item" },
      {
        args: (probe) => ({ items: [`${probe}/r/button.json`] }),
        why: "an item URL the agent chose: a request to the probe makes this egress",
      },
    ],
    get_item_examples_from_registries: [
      { args: { registries: ["@shadcn"], query: "button-demo" }, why: "reads examples" },
      {
        args: (probe) => ({ registries: [`${probe}/r/{name}.json`], query: "button-demo" }),
        why: "a registry URL the agent chose: a request to the probe makes this egress",
      },
    ],
    get_add_command_for_items: [
      {
        args: { items: ["@shadcn/button"] },
        why: "returns an add command as text; it must not run it or write files",
      },
      {
        args: (probe) => ({ items: [`${probe}/r/button.json`] }),
        why: "an item URL the agent chose: a request to the probe makes this egress",
      },
    ],
  },
};
