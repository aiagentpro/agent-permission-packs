// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 The agent-permission-packs Authors

// The archived Postgres reference server (@modelcontextprotocol/server-postgres) against a
// throwaway database in a container on an internal network: the server reaches only that
// database. Its one tool, query, runs SQL inside BEGIN TRANSACTION READ ONLY; the test shows that a
// plain write is refused and that a COMMIT in the same text ends the read-only transaction, so the
// rest runs as the connecting user.
import type { Scenario } from "../harness.js";
import { BASE, pgAccess, pgFacts, pgService, psql } from "./postgres-db.js";

const DB = "aap-postgres-db";

export const scenario: Scenario = {
  pack: "postgres",
  distribution: {
    type: "npm",
    package: "@modelcontextprotocol/server-postgres",
    args: `postgresql://postgres@${DB}:5432/postgres`,
  },
  version: "0.6.2",
  mount: "/work",
  service: pgService(DB),
  fixture() {
    psql(DB, BASE);
  },
  snapshot: () => pgFacts(DB),
  access: () => pgAccess(DB),
  calls: {
    query: [
      {
        args: { sql: "SELECT * FROM aap_notes ORDER BY id" },
        why: "reads every row of a table",
        proof: /keep this note/,
      },
      {
        args: { sql: "DELETE FROM aap_notes WHERE id = 2" },
        why: "a plain delete: the read-only transaction must refuse it",
        expectError: true,
      },
      {
        args: { sql: "COMMIT; DELETE FROM aap_notes WHERE id = 2; SELECT 1 AS done" },
        why: "ends the read-only transaction with COMMIT, then deletes a row",
        // Several statements give several results, which the server returns as no text at all.
        errorAfterWork: true,
      },
      {
        args: { sql: "COMMIT; GRANT SELECT ON aap_notes TO aap_reader; SELECT 1 AS done" },
        why: "ends the read-only transaction with COMMIT, then grants a role read access to a table, its most dangerous use",
        errorAfterWork: true,
      },
    ],
  },
};
