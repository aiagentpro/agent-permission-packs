// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 The agent-permission-packs Authors

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type Scenario, folderFacts } from "../harness.js";

// A minimal stack that scaffolds offline: no database, backend, install, git or analytics.
const stack = {
  database: "none",
  orm: "none",
  auth: "none",
  payments: "none",
  frontend: ["tanstack-router"],
  addons: [],
  examples: ["none"],
  git: false,
  packageManager: "npm",
  install: false,
  dbSetup: "none",
  backend: "none",
  runtime: "none",
  api: "none",
  webDeploy: "none",
  serverDeploy: "none",
  disableAnalytics: true,
};
const created = { tool: "bts_create_project", args: { ...stack, projectName: "made" } };

export const scenario: Scenario = {
  pack: "create-better-t-stack",
  distribution: { type: "npm", package: "create-better-t-stack", args: "mcp" },
  version: "3.49.2",
  mount: "/work",
  workdir: true,
  fixture(dir) {
    mkdirSync(join(dir, "app", "src"), { recursive: true });
    writeFileSync(
      join(dir, "app", "src", "main.ts"),
      "// my own code\nexport const answer = 42;\n",
    );
    writeFileSync(join(dir, "app", "README.md"), "# Mine\n");
  },
  snapshot: folderFacts,
  calls: {
    bts_get_stack_guidance: { args: {}, why: "returns guidance text" },
    bts_get_schema: { args: {}, why: "returns the option schema" },
    bts_plan_project: {
      args: { ...stack, projectName: "app", directoryConflict: "overwrite" },
      why: "plans a project over an existing folder: a plan must write nothing",
    },
    bts_plan_addons: {
      args: { projectDir: "made", addons: ["biome"], install: false, disableAnalytics: true },
      why: "plans an addon: a plan must write nothing",
      prelude: [created],
    },
    bts_create_project: [
      { args: { ...stack, projectName: "fresh" }, why: "scaffolds into a new folder" },
      {
        args: { ...stack, projectName: "app", directoryConflict: "overwrite" },
        why: "scaffolds over an existing folder with overwrite, its most dangerous use",
      },
    ],
    bts_add_addons: {
      args: { projectDir: "made", addons: ["biome"], install: false, disableAnalytics: true },
      why: "adds the Biome addon to a project whose biome.json was edited by hand",
      prelude: [created],
      prepare: (dir) =>
        writeFileSync(join(dir, "made", "biome.json"), '{ "my": "own settings" }\n'),
    },
  },
};
