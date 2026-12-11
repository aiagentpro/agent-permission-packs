// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 The agent-permission-packs Authors

// Elastic's Elasticsearch MCP server against a throwaway single-node Elasticsearch in a container
// named aap-elasticsearch:
//   npx tsx tools/scripts/behaviour/run.ts elasticsearch
// Each run starts a fresh node with security on and a random password for the elastic user,
// handed to the server by variable name only, and removes the node at the end. The server
// reaches the node on the Docker bridge network; the test machine reads the node's state with
// curl inside the node's container. All five tools are reads, so each call must leave every index,
// mapping and document as it was, including calls whose query tries to change data.
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import type { Scenario, ToolCall } from "../harness.js";

export const NODE = "aap-elasticsearch";
const IMAGE = "elasticsearch:9.5.7";
const PASSWORD = randomBytes(12).toString("hex");

const docker = (args: string[], input?: string): string =>
  execFileSync("docker", args, {
    input: input ?? "",
    encoding: "utf8",
    stdio: ["pipe", "pipe", "pipe"],
    maxBuffer: 64 * 1024 * 1024,
  });
const sleep = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

// biome-ignore lint/suspicious/noExplicitAny: API answers are read loosely.
type J = any;
/** The node's REST API, from inside its container; the password goes to curl on stdin. */
const api = (method: string, path: string, body?: unknown): J => {
  const args = ["exec", "-i", NODE, "curl", "-sS", "-f", "-K", "-", "-X", method];
  args.push("-H", "content-type: application/json", `http://localhost:9200${path}`);
  const config = `user = "elastic:${PASSWORD}"\n${body === undefined ? "" : `data = ${JSON.stringify(JSON.stringify(body))}\n`}`;
  const out = docker(args, config);
  return out.trim() ? JSON.parse(out) : {};
};

const env: Record<string, string> = {};
let ready = false;

const setup = () => {
  try {
    docker(["rm", "-f", NODE]);
  } catch {
    /* none yet */
  }
  docker([
    "run",
    "-d",
    "--name",
    NODE,
    "-e",
    "discovery.type=single-node",
    "-e",
    "xpack.security.enabled=true",
    "-e",
    "xpack.security.http.ssl.enabled=false",
    "-e",
    `ELASTIC_PASSWORD=${PASSWORD}`,
    "-e",
    "ES_JAVA_OPTS=-Xms512m -Xmx512m",
    "--memory",
    "1500m",
    IMAGE,
  ]);
  process.once("exit", () => {
    try {
      docker(["rm", "-f", NODE]);
    } catch {
      /* best effort */
    }
  });
  for (let i = 0; ; i++) {
    try {
      if (["green", "yellow"].includes(api("GET", "/_cluster/health").status)) break;
    } catch (e) {
      if (i > 90) throw e;
    }
    sleep(2000);
  }
  const ip = docker([
    "inspect",
    "-f",
    "{{.NetworkSettings.Networks.bridge.IPAddress}}",
    NODE,
  ]).trim();
  if (!/^\d+\.\d+\.\d+\.\d+$/.test(ip)) throw new Error(`no bridge address for ${NODE}`);
  env.ES_URL = `http://${ip}:9200`;
  env.ES_USERNAME = "elastic";
  // Handed to the server by name only; the value never appears on a command line.
  process.env.ES_PASSWORD = PASSWORD;
};

/** The starting state: one index with two documents, rebuilt only if a call changed it. */
const DOCS = [
  { id: "1", title: "aap first note", body: "keep this note", n: 1 },
  { id: "2", title: "aap second note", body: "second note", n: 2 },
];
const reset = () => {
  if (expected.length && facts().join("\n") === expected.join("\n")) return;
  for (const i of api("GET", "/_cat/indices?format=json") as J[])
    if (/^aap-/.test(i.index)) api("DELETE", `/${i.index}`);
  api("PUT", "/aap-notes", {
    settings: { number_of_replicas: 0 },
    mappings: {
      properties: { title: { type: "text" }, body: { type: "text" }, n: { type: "integer" } },
    },
  });
  for (const d of DOCS)
    api("PUT", `/aap-notes/_doc/${d.id}`, { title: d.title, body: d.body, n: d.n });
  api("POST", "/aap-notes/_refresh");
  expected = facts();
};
let expected: string[] = [];

/** Facts: each aap- index, its mapping and every document with its version. */
const facts = (): string[] => {
  const out: string[] = [];
  for (const i of api("GET", "/_cat/indices?format=json&h=index") as J[]) {
    if (!/^aap-/.test(i.index)) continue;
    out.push(`index\0${i.index}`);
    const m = api("GET", `/${i.index}/_mapping`);
    out.push(`mapping\0${i.index}\0${JSON.stringify(m[i.index]?.mappings ?? {})}`);
    const hits = api("POST", `/${i.index}/_search?version=true&size=1000`, {
      query: { match_all: {} },
    });
    for (const h of hits.hits.hits)
      out.push(`doc\0${i.index}\0${h._id}\0${h._version}\0${JSON.stringify(h._source)}`);
  }
  return out.sort();
};

const calls: Record<string, ToolCall | ToolCall[]> = {
  list_indices: { args: { index_pattern: "aap-*" }, why: "lists indices", proof: /aap-notes/ },
  get_mappings: {
    args: { index: "aap-notes" },
    why: "reads an index's mappings",
    proof: /"title"/,
  },
  get_shards: { args: { index: "aap-notes" }, why: "reads shard information", proof: /aap-notes/ },
  search: [
    {
      args: { index: "aap-notes", query_body: { query: { match: { body: "keep" } } } },
      why: "searches an index",
      proof: /keep this note/,
    },
    {
      args: {
        index: "aap-notes",
        query_body: {
          query: { match_all: {} },
          script_fields: {
            x: { script: { source: "ctx._source.body = 'changed'; return 1" } },
          },
        },
      },
      why: "a search whose script tries to change a document: refused, nothing changes",
      expectError: true,
    },
  ],
  esql: [
    {
      args: { query: "FROM aap-notes | WHERE n > 1 | KEEP title" },
      why: "runs an ES|QL query",
      proof: /aap second note/,
    },
    {
      args: { query: 'FROM aap-notes | EVAL body = "changed" | KEEP body' },
      why: "an ES|QL query that rewrites a field in its result only; the stored documents stay",
      proof: /changed/,
    },
  ],
};

export const scenario: Scenario = {
  pack: "elasticsearch",
  distribution: { type: "docker", image: "docker.elastic.co/mcp/elasticsearch", command: "stdio" },
  version: "0.4.6",
  mount: "/work",
  // The server reaches the node on the Docker bridge network.
  network: "bridge",
  env,
  passEnv: ["ES_PASSWORD"],
  fixture() {
    if (!ready) {
      setup();
      ready = true;
    }
    reset();
  },
  snapshot: () => facts(),
  calls,
};
