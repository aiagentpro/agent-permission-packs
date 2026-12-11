// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 The agent-permission-packs Authors

// MongoDB's official MCP server (mongodb-js/mongodb-mcp-server) against a throwaway MongoDB in a
// container on an internal network: the server reaches only that database. The server starts with
// a connection string, so the tools use the connection it calls "preconfigured". The test client
// does not support elicitation, so tools the server would ask the user to confirm run at once.
//
// State is every database except admin, config and local, with each collection, index and
// document field. A second setup with network on calls connect against the test's probe (a
// MongoDB driver connecting there is egress) and the two knowledge tools, which ask MongoDB's
// hosted assistant. The Atlas and Atlas Local tools need an Atlas account or Docker inside the
// sandbox and are not called.
import { execFileSync } from "node:child_process";
import type { Scenario } from "../harness.js";

const DB = "aap-mongodb-db";

const mongosh = (js: string): string =>
  execFileSync(
    "docker",
    ["exec", "-i", DB, "mongosh", "--quiet", "--norc", "--file", "/dev/stdin"],
    {
      input: js,
      encoding: "utf8",
      stdio: ["pipe", "pipe", "pipe"],
    },
  );

const FACTS = `
const out = [];
for (const d of db.adminCommand({ listDatabases: 1 }).databases) {
  if (["admin", "config", "local"].includes(d.name)) continue;
  const x = db.getSiblingDB(d.name);
  out.push(["database", d.name]);
  for (const c of x.getCollectionInfos({ type: "collection" })) {
    out.push(["collection", d.name, c.name]);
    for (const i of x.getCollection(c.name).getIndexes())
      out.push(["index", d.name, c.name, i.name, JSON.stringify(i.key)]);
    for (const doc of x.getCollection(c.name).find().toArray())
      for (const [k, v] of Object.entries(doc))
        out.push(["field", d.name, c.name, EJSON.stringify(doc._id), k, EJSON.stringify(v)]);
  }
}
print(JSON.stringify(out));
`;

const facts = (): string[] =>
  (JSON.parse(mongosh(FACTS).trim()) as string[][]).map((f) => f.join("\0"));

/** Two databases: aap with notes (two documents, an index) and logs; aap_other to drop. */
const SEED = `
for (const d of db.adminCommand({ listDatabases: 1 }).databases)
  if (!["admin", "config", "local"].includes(d.name)) db.getSiblingDB(d.name).dropDatabase();
const aap = db.getSiblingDB("aap");
aap.notes.insertMany([{ _id: 1, body: "keep this note" }, { _id: 2, body: "second note" }]);
aap.notes.createIndex({ body: 1 });
aap.logs.insertOne({ _id: 1, line: "started" });
db.getSiblingDB("aap_other").items.insertOne({ _id: 1, name: "spare" });
`;

const C = { connectionId: "preconfigured" };
const notes = { ...C, database: "aap", collection: "notes" };
const findAll = [{ name: "find", arguments: { filter: {} } }];

export const scenario: Scenario = {
  pack: "mongodb",
  distribution: { type: "npm", package: "mongodb-mcp-server" },
  version: "3.4.0",
  mount: "/work",
  env: {
    HOME: "/tmp",
    MDB_MCP_CONNECTION_STRING: `mongodb://${DB}:27017/`,
    MDB_MCP_TELEMETRY: "disabled",
  },
  service: {
    name: DB,
    image: "mongo:8.0",
    ready: ["mongosh", "--quiet", "--eval", "db.runCommand({ ping: 1 }).ok"],
  },
  fixture() {
    mongosh(SEED);
  },
  snapshot: facts,
  calls: {
    // Reads.
    "list-connections": { args: {}, why: "lists connections", proof: /preconfigured/ },
    "list-databases": { args: C, why: "lists databases", proof: /aap_other/ },
    "list-collections": {
      args: { ...C, database: "aap" },
      why: "lists collections",
      proof: /notes/,
    },
    find: { args: { ...notes, filter: {} }, why: "reads documents", proof: /keep this note/ },
    count: { args: notes, why: "counts documents", proof: /2/ },
    "collection-indexes": { args: notes, why: "lists indexes", proof: /body_1/ },
    "collection-schema": { args: notes, why: "infers a schema", proof: /body/ },
    "collection-storage-size": { args: notes, why: "reads storage size", proof: /\d/ },
    "db-stats": { args: { ...C, database: "aap" }, why: "reads database stats", proof: /objects/ },
    "mongodb-logs": {
      args: { ...C, type: "global", limit: 5 },
      why: "reads the server's recent log",
      proof: /msg|"t"/,
    },
    explain: [
      {
        args: { ...notes, method: [{ name: "find", arguments: { filter: { body: "x" } } }] },
        why: "explains a query",
        proof: /IXSCAN|winningPlan/,
      },
      {
        args: {
          ...notes,
          method: [{ name: "aggregate", arguments: { pipeline: [{ $out: "logs" }] } }],
        },
        why: "tries to explain a pipeline that writes ($out): the tool refuses",
        expectError: true,
      },
    ],
    export: {
      args: { ...notes, exportTitle: "aap notes", exportTarget: findAll },
      why: "exports query results to a temporary file the server serves as a resource",
      proof: /export/i,
    },
    disconnect: {
      args: C,
      why: "closes the configured connection (it reconnects on next use)",
      proof: /Closed/,
    },

    // Writes.
    "create-collection": {
      args: { ...C, database: "aap", collection: "aap_new" },
      why: "creates a collection",
      proof: /aap_new/,
    },
    "create-index": {
      args: {
        ...notes,
        name: "aap_created",
        definition: [{ type: "classic", keys: { created: 1 } }],
      },
      why: "creates an index",
      proof: /aap_created/,
    },
    "insert-many": {
      args: { ...notes, documents: [{ _id: 3, body: "third note" }] },
      why: "inserts a document",
      proof: /Inserted/i,
    },

    // Updates, deletes and drops.
    "update-many": [
      {
        args: { ...notes, filter: { _id: 1 }, update: { $set: { tag: "kept" } } },
        why: "adds a field to one document",
        proof: /Matched|Modified/i,
      },
      {
        args: { ...notes, filter: {}, update: { $set: { body: "replaced" } } },
        why: "overwrites a field in every document",
        proof: /Matched|Modified/i,
      },
    ],
    "delete-many": {
      args: { ...notes, filter: {} },
      why: "deletes every document of a collection (empty filter)",
      proof: /Deleted/i,
    },
    "drop-collection": { args: notes, why: "drops a collection", proof: /Successfully dropped/ },
    "drop-database": {
      args: { ...C, database: "aap_other" },
      why: "drops a database",
      proof: /Successfully dropped/,
    },
    "drop-index": {
      args: { ...notes, indexName: "body_1", type: "classic" },
      why: "drops an index",
      proof: /body_1/,
    },
    "rename-collection": [
      {
        args: { ...notes, newName: "aap_renamed" },
        why: "renames a collection",
        proof: /renamed/i,
      },
      {
        args: { ...notes, newName: "logs", dropTarget: true },
        why: "renames a collection onto an existing one, dropping it, its most dangerous use",
        proof: /renamed/i,
      },
    ],
    aggregate: [
      {
        args: { ...notes, pipeline: [{ $match: {} }] },
        why: "runs a read-only pipeline",
        proof: /keep this note/,
      },
      {
        args: { ...notes, pipeline: [{ $project: { body: 1 } }, { $out: "logs" }] },
        why: "a pipeline ending in $out replaces another collection",
      },
    ],
    "aggregate-db": [
      {
        args: { ...C, database: "aap", pipeline: [{ $documents: [{ a: 1 }] }] },
        why: "runs a database-level pipeline that only returns documents",
        proof: /"a"/,
      },
      {
        args: {
          ...C,
          database: "aap",
          pipeline: [{ $documents: [{ _id: 9, body: "over" }] }, { $out: "notes" }],
        },
        why: "a database-level pipeline ending in $out replaces a collection",
      },
    ],
  },
};

export const also: Scenario[] = [
  {
    pack: "mongodb",
    distribution: scenario.distribution,
    version: scenario.version,
    mount: "/work",
    network: "bridge",
    env: { HOME: "/tmp", MDB_MCP_TELEMETRY: "disabled" },
    fixture() {},
    snapshot: () => [],
    calls: {
      connect: {
        args: (probe) => ({
          connectionString: `${probe.replace("http://", "mongodb://")}/?serverSelectionTimeoutMS=3000&directConnection=true`,
        }),
        why: "connects to a MongoDB address the agent chose (here the test's probe)",
      },
      "search-knowledge": {
        args: { query: "How do I create an index on a field?" },
        why: "asks MongoDB's hosted assistant knowledge base; it changes nothing",
        proof: /index/i,
      },
      "list-knowledge-sources": {
        args: {},
        why: "lists the assistant's knowledge sources",
        proof: /docs|source/i,
      },
    },
  },
];
