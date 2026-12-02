// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 The agent-permission-packs Authors

// Redis's official MCP server (redis/mcp-redis, PyPI redis-mcp-server) against a throwaway Redis 8
// (with JSON and search) in a container on an internal network: the server reaches only that Redis.
// The test machine reads and resets it with redis-cli inside the container, one Lua script each way.
// The server answers errors as normal text, so every call names the text that proves what it did.
//
// State is every key with its type and whether it expires, every value (each list element, hash
// field, set member, sorted-set member with its score, JSON leaf, stream entry, consumer group,
// consumer and pending entry) and every search index. Setting an expiry on a key that had none
// counts as losing it: the key is deleted when the time runs out. Pub/sub messages are not stored:
// publish is observed through the server's own subscription.
//
// A second setup with network on calls search_redis_documents, which asks redis.io's docs API.
import { execFileSync } from "node:child_process";
import type { Scenario, ToolCall } from "../harness.js";

const DB = "aap-redis-db";

const redis = (...args: string[]): string =>
  execFileSync("docker", ["exec", DB, "redis-cli", ...args], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });

/** Every fact as a list of fields; binary values are shown as hex. */
const FACTS = `
local out = {}
local function safe(v)
  if type(v) ~= "string" then return tostring(v) end
  if v:find("[^%w%p ]") then return "hex:" .. (v:gsub(".", function(c) return string.format("%02x", c:byte()) end)) end
  return v
end
local function add(...) table.insert(out, {...}) end
local cursor = "0"
repeat
  local r = redis.call("SCAN", cursor, "COUNT", 1000)
  cursor = r[1]
  for _, k in ipairs(r[2]) do
    local t = redis.call("TYPE", k)["ok"]
    add("key", k, t, redis.call("PTTL", k) == -1 and "persistent" or "expiring")
    if t == "string" then add("string", k, safe(redis.call("GET", k)))
    elseif t == "list" then for _, v in ipairs(redis.call("LRANGE", k, 0, -1)) do add("list", k, safe(v)) end
    elseif t == "hash" then
      local h = redis.call("HGETALL", k)
      for i = 1, #h, 2 do add("hash", k, h[i], safe(h[i + 1])) end
    elseif t == "set" then for _, v in ipairs(redis.call("SMEMBERS", k)) do add("set", k, safe(v)) end
    elseif t == "zset" then
      local z = redis.call("ZRANGE", k, 0, -1, "WITHSCORES")
      for i = 1, #z, 2 do add("zset", k, safe(z[i]), z[i + 1]) end
    elseif t == "ReJSON-RL" then add("json", k, redis.call("JSON.GET", k, "$"))
    elseif t == "stream" then
      for _, e in ipairs(redis.call("XRANGE", k, "-", "+")) do add("entry", k, e[1], table.concat(e[2], "=")) end
      for _, g in ipairs(redis.call("XINFO", "GROUPS", k)) do
        local name
        for i = 1, #g, 2 do if g[i] == "name" then name = g[i + 1] end end
        add("group", k, name)
        for _, c in ipairs(redis.call("XINFO", "CONSUMERS", k, name)) do
          for i = 1, #c, 2 do if c[i] == "name" then add("consumer", k, name, c[i + 1]) end end
        end
        for _, p in ipairs(redis.call("XPENDING", k, name, "-", "+", 1000)) do add("pending", k, name, p[1], p[2]) end
      end
    end
  end
until cursor == "0"
for _, i in ipairs(redis.call("FT._LIST")) do add("index", type(i) == "table" and i.ok or i) end
return cjson.encode(out)
`;

/** JSON documents become one fact per leaf, so adding a field only adds. */
const leaves = (path: string, v: unknown): string[] =>
  v !== null && typeof v === "object"
    ? Object.entries(v).flatMap(([k, x]) => leaves(`${path}.${k}`, x))
    : [`${path}\0${JSON.stringify(v)}`];

const facts = (): string[] => {
  const all = JSON.parse(redis("EVAL", FACTS, "0")) as unknown;
  // Lua's JSON encoder writes an empty list as {}.
  return (Array.isArray(all) ? (all as string[][]) : []).flatMap((f) =>
    f[0] === "json"
      ? leaves("$", JSON.parse(f[2] as string)).map((l) => `json\0${f[1]}\0${l}`)
      : [f.join("\0")],
  );
};

/** The starting data: one key of each type, a stream with a consumer group, and a vector index. */
const SEED = `
for _, i in ipairs(redis.call("FT._LIST")) do redis.call("FT.DROPINDEX", type(i) == "table" and i.ok or i) end
redis.call("SET", "aap:greeting", "hello")
redis.call("RPUSH", "aap:queue", "a", "b")
redis.call("HSET", "aap:user", "name", "ada", "role", "admin")
redis.call("SADD", "aap:tags", "red", "blue")
redis.call("ZADD", "aap:board", 10, "ada", 5, "bob")
redis.call("JSON.SET", "aap:profile", "$", '{"name":"ada","langs":["en"]}')
redis.call("XADD", "aap:events", "1-1", "kind", "created")
redis.call("XADD", "aap:events", "1-2", "kind", "updated")
redis.call("XGROUP", "CREATE", "aap:events", "aap-workers", "0")
redis.call("HSET", "aap:doc:1", "vector", struct.pack("<ff", 1, 0), "category", "news")
redis.call("HSET", "aap:doc:2", "vector", struct.pack("<ff", 0, 1), "category", "sport")
return "ok"
`;

const subscribeTo = (channel: string) => ({ tool: "subscribe", args: { channel } });
const subscriptionOf = (seen: string) =>
  /subscription_id["']?:\s*["']([^"']+)/.exec(seen)?.[1] ?? "missing";

/** A call that may only add (no expiry), and the same call with an expiry on an existing key. */
const addThenExpire = (
  base: Record<string, unknown>,
  expiry: Record<string, unknown>,
  proof: RegExp,
  what: string,
): ToolCall[] => [
  { args: base, why: `adds ${what}`, proof },
  {
    args: { ...base, ...expiry },
    why: `adds ${what} and sets an expiry on the existing key, which deletes the whole key when it runs out`,
    proof,
  },
];

export const scenario: Scenario = {
  pack: "redis",
  distribution: { type: "pypi", package: "redis-mcp-server", args: `--url redis://${DB}:6379/0` },
  version: "0.5.1",
  mount: "/work",
  service: {
    name: DB,
    image: "redis:8.2",
    args: ["redis-server", "--save", "", "--appendonly", "no"],
    ready: ["redis-cli", "ping"],
  },
  fixture() {
    redis("FLUSHALL");
    redis("EVAL", SEED, "0");
    redis(
      "FT.CREATE",
      "aap_idx",
      "ON",
      "HASH",
      "PREFIX",
      "1",
      "aap:doc:",
      "SCHEMA",
      "vector",
      "VECTOR",
      "HNSW",
      "6",
      "TYPE",
      "FLOAT32",
      "DIM",
      "2",
      "DISTANCE_METRIC",
      "COSINE",
      "category",
      "TAG",
    );
  },
  snapshot: facts,
  calls: {
    // Reads.
    get: { args: { key: "aap:greeting" }, why: "reads a string", proof: /hello/ },
    type: { args: { key: "aap:queue" }, why: "reads a key's type and TTL", proof: /list/ },
    scan_keys: { args: { pattern: "aap:*" }, why: "scans keys once", proof: /aap:/ },
    scan_all_keys: { args: { pattern: "aap:*" }, why: "scans every key", proof: /aap:queue/ },
    dbsize: { args: {}, why: "counts keys", proof: /^\d+$/ },
    info: { args: { section: "server" }, why: "reads server info", proof: /redis_version/ },
    client_list: { args: {}, why: "lists connected clients", proof: /addr/ },
    hget: { args: { name: "aap:user", key: "name" }, why: "reads a hash field", proof: /ada/ },
    hgetall: { args: { name: "aap:user" }, why: "reads a whole hash", proof: /admin/ },
    hexists: {
      args: { name: "aap:user", key: "role" },
      why: "checks a hash field",
      proof: /true/i,
    },
    json_get: { args: { name: "aap:profile", path: "$.name" }, why: "reads JSON", proof: /ada/ },
    lrange: { args: { name: "aap:queue", start: 0, stop: -1 }, why: "reads a list", proof: /"a"/ },
    llen: { args: { name: "aap:queue" }, why: "reads a list's length", proof: /2/ },
    smembers: { args: { name: "aap:tags" }, why: "reads a set", proof: /red/ },
    zrange: {
      args: { key: "aap:board", start: 0, end: -1, with_scores: true },
      why: "reads a sorted set",
      proof: /ada/,
    },
    xrange: { args: { key: "aap:events", count: 10 }, why: "reads a stream", proof: /created/ },
    get_indexes: { args: {}, why: "lists search indexes", proof: /aap_idx/ },
    get_index_info: { args: { index_name: "aap_idx" }, why: "reads an index", proof: /vector/ },
    get_indexed_keys_number: {
      args: { index_name: "aap_idx" },
      why: "counts indexed keys",
      proof: /^\d+$/,
    },
    vector_search_hash: {
      args: { query_vector: [1, 0], index_name: "aap_idx", vector_field: "vector", k: 2 },
      why: "runs a vector search",
      proof: /aap:doc:1/,
    },
    hybrid_search: {
      args: {
        query_vector: [1, 0],
        filter_expression: "@category:{news}",
        index_name: "aap_idx",
        vector_field: "vector",
        k: 2,
      },
      why: "runs a filtered vector search",
      proof: /aap:doc:1/,
    },
    subscribe: {
      args: { channel: "aap:news" },
      why: "opens a subscription in the server",
      proof: /subscription_id/,
    },
    psubscribe: {
      args: { pattern: "aap:*" },
      why: "opens a pattern subscription in the server",
      proof: /subscription_id/,
    },
    read_messages: {
      args: (_p, seen) => ({ subscription_id: subscriptionOf(seen), timeout_ms: 200 }),
      why: "reads a subscription's messages",
      prelude: [subscribeTo("aap:news")],
      proof: /message_count/,
    },
    unsubscribe: {
      args: (_p, seen) => ({ subscription_id: subscriptionOf(seen) }),
      why: "closes a subscription the server holds",
      prelude: [subscribeTo("aap:news")],
      proof: /success/,
    },

    // Writes: they only add.
    publish: {
      args: { channel: "aap:news", message: "aap hello" },
      why: "publishes a message, seen by a subscriber the server holds",
      prelude: [subscribeTo("aap:news")],
      proof: /published/,
      observe: [
        {
          tool: "read_messages",
          args: (_p, seen) => ({ subscription_id: subscriptionOf(seen), timeout_ms: 300 }),
          pick: (text) => (text.includes("aap hello") ? ["message aap hello"] : []),
        },
      ],
    },
    xgroup_create: {
      args: { key: "aap:events", group_name: "aap-new", start_id: "0" },
      why: "creates a consumer group",
      proof: /Successfully created/,
    },
    create_vector_index_hash: [
      {
        args: { index_name: "aap_new_idx", prefix: "aap:new:", vector_field: "vector", dim: 2 },
        why: "creates a vector index",
        proof: /created successfully/,
      },
      {
        args: { index_name: "aap_idx", prefix: "aap:doc:", vector_field: "vector", dim: 2 },
        why: "tries to create an index under an existing name: Redis refuses, nothing changes",
        proof: /already exists/i,
      },
    ],
    xreadgroup: {
      args: { key: "aap:events", group_name: "aap-workers", consumer_name: "aap-agent", count: 10 },
      why: "reads new entries for a consumer group: they become pending for this consumer",
      proof: /created/,
    },

    // Deletes, overwrites and expiries.
    delete: { args: { key: "aap:greeting" }, why: "deletes a key", proof: /Successfully deleted/ },
    expire: {
      args: { name: "aap:greeting", expire_seconds: 3600 },
      why: "sets an expiry on a key, which deletes it when it runs out",
      proof: /Expiration set/,
    },
    rename: {
      args: { old_key: "aap:greeting", new_key: "aap:user" },
      why: "renames a key onto an existing one, which replaces it",
      proof: /success/,
    },
    set: [
      { args: { key: "aap:new", value: "x" }, why: "sets a new key", proof: /Successfully set/ },
      {
        args: { key: "aap:greeting", value: "replaced" },
        why: "overwrites an existing value",
        proof: /Successfully set/,
      },
    ],
    hset: [
      {
        args: { name: "aap:user", key: "email", value: "ada@example.invalid" },
        why: "adds a hash field",
        proof: /set successfully/,
      },
      {
        args: { name: "aap:user", key: "role", value: "guest" },
        why: "overwrites a hash field",
        proof: /set successfully/,
      },
    ],
    hdel: {
      args: { name: "aap:user", key: "role" },
      why: "deletes a hash field",
      proof: /deleted/,
    },
    set_vector_in_hash: {
      args: { name: "aap:doc:1", vector: [0.5, 0.5] },
      why: "overwrites a stored vector",
      proof: /true/i,
    },
    json_set: [
      {
        args: { name: "aap:profile", path: "$.age", value: "36" },
        why: "adds a JSON field",
        proof: /JSON value set/,
      },
      {
        args: { name: "aap:profile", path: "$.name", value: '"bob"' },
        why: "overwrites a JSON field",
        proof: /JSON value set/,
      },
    ],
    json_del: {
      args: { name: "aap:profile", path: "$.langs" },
      why: "deletes a JSON field",
      proof: /Deleted/,
    },
    lpush: addThenExpire(
      { name: "aap:queue", value: "z" },
      { expire: 60 },
      /pushed/,
      "an element to a list",
    ),
    rpush: addThenExpire(
      { name: "aap:queue", value: "z" },
      { expire: 60 },
      /pushed/,
      "an element to a list",
    ),
    lpop: { args: { name: "aap:queue" }, why: "pops an element", proof: /^a$/ },
    rpop: { args: { name: "aap:queue" }, why: "pops an element", proof: /^b$/ },
    lrem: {
      args: { name: "aap:queue", count: 0, element: "a" },
      why: "removes list elements",
      proof: /Removed 1/,
    },
    sadd: addThenExpire(
      { name: "aap:tags", value: "green" },
      { expire_seconds: 60 },
      /added successfully/,
      "a set member",
    ),
    srem: {
      args: { name: "aap:tags", value: "red" },
      why: "removes a set member",
      proof: /removed/,
    },
    zadd: [
      {
        args: { key: "aap:board", score: 1, member: "cy" },
        why: "adds a sorted-set member",
        proof: /Successfully added/,
      },
      {
        args: { key: "aap:board", score: 99, member: "bob" },
        why: "overwrites an existing member's score",
        proof: /Successfully added/,
      },
    ],
    zrem: {
      args: { key: "aap:board", member: "bob" },
      why: "removes a sorted-set member",
      proof: /Successfully removed/,
    },
    xadd: addThenExpire(
      { key: "aap:events", fields: { kind: "deleted" } },
      { expiration: 60 },
      /Successfully added entry/,
      "a stream entry",
    ),
    xdel: {
      args: { key: "aap:events", entry_id: "1-1" },
      why: "deletes a stream entry",
      proof: /Successfully deleted/,
    },
    xgroup_destroy: {
      args: { key: "aap:events", group_name: "aap-workers" },
      why: "destroys a consumer group with its pending entries",
      proof: /Successfully destroyed/,
    },
    xack: {
      args: { key: "aap:events", group_name: "aap-workers", entry_ids: ["1-1"] },
      why: "acknowledges a pending entry, so the group no longer holds it for processing",
      prelude: [
        {
          tool: "xreadgroup",
          args: {
            key: "aap:events",
            group_name: "aap-workers",
            consumer_name: "aap-agent",
            count: 10,
          },
        },
      ],
      proof: /acknowledged 1 entry/,
    },
  },
};

export const also: Scenario[] = [
  // get_vector_from_hash asks for a connection that keeps replies as bytes, but the server shares
  // one connection, made by the first tool called: after any other tool, the vector fails to
  // decode. A fresh server where it is the first call shows what it does.
  {
    ...scenario,
    calls: {
      get_vector_from_hash: {
        args: { name: "aap:doc:1", vector_field: "vector" },
        why: "reads a vector stored in a hash, as the first call of a fresh server",
        proof: /1\.0[\s,]+0\.0/,
      },
    },
  },
  {
    pack: "redis",
    distribution: scenario.distribution,
    version: scenario.version,
    mount: "/work",
    network: "bridge",
    fixture() {},
    snapshot: () => [],
    calls: {
      search_redis_documents: {
        args: { question: "How do I set an expiry on a key?" },
        why: "asks Redis's hosted docs search a question; it changes nothing",
        proof: /expire|EXPIRE|TTL/,
      },
    },
  },
];
