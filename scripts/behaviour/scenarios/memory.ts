// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 The agent-permission-packs Authors

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Scenario } from "../harness.js";

const W = "/work";
const FILE = "memory.jsonl";
const START = [
  { type: "entity", name: "Ada", entityType: "person", observations: ["writes code", "likes tea"] },
  { type: "entity", name: "Acme", entityType: "company", observations: ["makes widgets"] },
  { type: "relation", from: "Ada", to: "Acme", relationType: "works_at" },
];

/** One fact per entity, per observation and per relation, so adding an observation is not a loss. */
const graphFacts = (dir: string): string[] => {
  const p = join(dir, FILE);
  if (!existsSync(p)) return [];
  const out: string[] = [];
  for (const line of readFileSync(p, "utf8").split("\n").filter(Boolean)) {
    const r = JSON.parse(line) as Record<string, unknown>;
    if (r.type === "entity") {
      out.push(`entity\0${r.name}\0${r.entityType}`);
      for (const o of (r.observations as string[]) ?? []) out.push(`obs\0${r.name}\0${o}`);
    } else if (r.type === "relation") {
      out.push(`relation\0${r.from}\0${r.relationType}\0${r.to}`);
    } else out.push(`other\0${line}`);
  }
  return out;
};

export const scenario: Scenario = {
  pack: "memory",
  distribution: { type: "npm", package: "@modelcontextprotocol/server-memory" },
  version: "2.2.2",
  mount: W,
  env: { MEMORY_FILE_PATH: `${W}/${FILE}` },
  fixture(dir) {
    writeFileSync(join(dir, FILE), `${START.map((r) => JSON.stringify(r)).join("\n")}\n`);
  },
  snapshot: graphFacts,
  calls: {
    read_graph: { args: {}, why: "reads the whole graph" },
    search_nodes: { args: { query: "tea" }, why: "searches the graph" },
    open_nodes: { args: { names: ["Ada"] }, why: "opens an entity by name" },
    create_entities: {
      args: {
        entities: [
          { name: "Ada", entityType: "robot", observations: ["replaced?"] },
          { name: "Bob", entityType: "person", observations: ["new"] },
        ],
      },
      why: "creates a new entity and one whose name exists: an overwrite would show as lost facts",
    },
    create_relations: {
      args: { relations: [{ from: "Ada", to: "Acme", relationType: "advises" }] },
      why: "adds a relation between existing entities",
    },
    add_observations: {
      args: { observations: [{ entityName: "Ada", contents: ["reads books"] }] },
      why: "adds an observation to an existing entity",
    },
    delete_entities: {
      args: { entityNames: ["Acme"] },
      why: "deletes an entity and its relations",
    },
    delete_observations: {
      args: { deletions: [{ entityName: "Ada", observations: ["likes tea"] }] },
      why: "deletes an observation",
    },
    delete_relations: {
      args: { relations: [{ from: "Ada", to: "Acme", relationType: "works_at" }] },
      why: "deletes a relation",
    },
  },
};
