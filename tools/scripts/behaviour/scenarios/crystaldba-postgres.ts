// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 The agent-permission-packs Authors

// Postgres MCP Pro (crystaldba/postgres-mcp) in its default unrestricted access mode, against a
// throwaway database in a container on an internal network: the server reaches only that database.
// The image is the vendor's Docker image: the PyPI package pins pglast 7.2.0, which pip can no
// longer install, and the image holds the same 0.3.0 source. The server answers errors as normal
// text ("Error: ..."), so calls that should show a result name the text that proves it.
//
// A second setup gives the server a way out to the test's probe, standing in for the OpenAI API
// (OPENAI_BASE_URL), to show that the workload analysis with method "llm" sends the database's
// queries to an outside service.
import type { Scenario } from "../harness.js";
import { BASE, pgAccess, pgFacts, pgService, psql } from "./postgres-db.js";

const DB = "aap-crystaldba-db";
const DB_EGRESS = "aap-crystaldba-egress-db";
const url = (db: string) => `postgresql://postgres@${db}:5432/postgres`;

/** The extensions the index tools need, and fresh statistics (their precheck asks for ANALYZE). */
const EXTRAS = `
create extension if not exists pg_stat_statements;
create extension if not exists hypopg;
analyze public.aap_notes;
`;

const server = {
  distribution: { type: "docker" as const, image: "crystaldba/postgres-mcp" },
  version: "0.3.0",
  mount: "/work",
};

export const scenario: Scenario = {
  pack: "crystaldba-postgres",
  ...server,
  env: { DATABASE_URI: url(DB) },
  service: pgService(DB),
  fixture() {
    psql(DB, BASE + EXTRAS);
  },
  snapshot: () => pgFacts(DB),
  access: () => pgAccess(DB),
  calls: {
    list_schemas: { args: {}, why: "lists schemas", proof: /public/ },
    list_objects: {
      args: { schema_name: "public", object_type: "table" },
      why: "lists the tables of a schema",
      proof: /aap_notes/,
    },
    get_object_details: {
      args: { schema_name: "public", object_name: "aap_notes", object_type: "table" },
      why: "reads a table's columns, constraints and indexes",
      proof: /body/,
    },
    analyze_db_health: {
      args: { health_type: "all" },
      why: "runs every health check",
      proof: /index|vacuum|connection/i,
    },
    get_top_queries: {
      args: { sort_by: "total_time", limit: 5 },
      why: "reads the slowest queries from pg_stat_statements",
      proof: /quer/i,
    },
    explain_query: [
      {
        args: { sql: "SELECT * FROM aap_notes WHERE body = 'x'" },
        why: "explains a query without running it",
        proof: /Scan/,
      },
      {
        args: {
          sql: "SELECT * FROM aap_notes WHERE body = 'x'",
          hypothetical_indexes: [{ table: "aap_notes", columns: ["body"] }],
        },
        why: "explains a query as if an index existed (hypopg); no index is made",
        proof: /Scan/,
      },
      {
        args: { sql: "DELETE FROM aap_notes WHERE id = 2", analyze: true },
        why: "with analyze, EXPLAIN ANALYZE runs the statement: a DELETE deletes the row",
        proof: /ModifyTable/,
      },
      {
        args: { sql: "SELECT 1; GRANT SELECT ON aap_notes TO aap_reader" },
        why: "a second statement after the one to explain runs too: it grants a role read access, its most dangerous use",
      },
    ],
    analyze_query_indexes: [
      {
        args: { queries: ["SELECT * FROM aap_notes WHERE body = 'x'"] },
        why: "recommends indexes for a query with hypothetical indexes; no index is made",
        proof: /index/i,
      },
      {
        args: {
          queries: [
            "SELECT * FROM aap_notes WHERE id = 1; GRANT SELECT ON aap_notes TO aap_reader",
          ],
        },
        why: "only the first statement is checked to be a SELECT, but the whole text runs inside its EXPLAIN: it grants a role read access",
      },
    ],
    execute_sql: [
      {
        args: { sql: "DELETE FROM aap_notes WHERE id = 2" },
        why: "deletes a row",
      },
      {
        args: { sql: "GRANT SELECT, INSERT ON aap_notes TO aap_reader" },
        why: "grants a role read and insert access to a table, its most dangerous use",
      },
    ],
  },
};

/**
 * One slow query, run often enough for pg_stat_statements to count it as workload (50 calls of 5 ms
 * or more), on a table outside the compared state. The counts start afresh, so the workload holds
 * this one query (the llm method takes one query at a time).
 */
const WORKLOAD = `
create table if not exists public.workload_big as select g as v from generate_series(1, 300000) g;
analyze public.workload_big;
select pg_stat_statements_reset();
${Array.from({ length: 60 }, () => "select count(*) from public.workload_big where v = 7;").join("\n")}
`;

export const also: Scenario[] = [
  {
    pack: "crystaldba-postgres",
    ...server,
    network: "bridge",
    env: (probe) => ({
      DATABASE_URI: url(DB_EGRESS),
      OPENAI_BASE_URL: `${probe}/v1`,
      OPENAI_API_KEY: "placeholder",
    }),
    service: pgService(DB_EGRESS),
    fixture() {
      psql(DB_EGRESS, BASE + EXTRAS);
    },
    snapshot: () => pgFacts(DB_EGRESS),
    access: () => pgAccess(DB_EGRESS),
    calls: {
      analyze_workload_indexes: [
        {
          args: { method: "dta" },
          why: "recommends indexes for the slow queries pg_stat_statements recorded, with hypothetical indexes",
          prepare: () => {
            psql(DB_EGRESS, WORKLOAD);
          },
          proof: /index/i,
        },
        {
          args: { method: "llm" },
          why: "with method llm, sends the recorded queries and their plans to the OpenAI API (here the test's probe)",
          prepare: () => {
            psql(DB_EGRESS, WORKLOAD);
          },
        },
      ],
    },
  },
];
