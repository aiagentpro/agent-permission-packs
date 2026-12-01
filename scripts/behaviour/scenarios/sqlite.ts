// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 The agent-permission-packs Authors

// The SQLite reference server (mcp-server-sqlite) on a throwaway database file in the fixture
// folder, with no network. The test machine reads and fills the file with the sqlite3 command.
// The server answers errors as normal text, so every call names the text that proves what it did.
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import type { Scenario } from "../harness.js";

const W = "/work";
const DB = "test.db";

const sqlite = (dir: string, sql: string, json = false): string =>
  execFileSync("sqlite3", [...(json ? ["-json"] : []), join(dir, DB), sql], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });

/** Facts: each table with its definition, and every row of every table. */
const facts = (dir: string): string[] => {
  const tables = JSON.parse(
    sqlite(dir, "select name, sql from sqlite_master where type = 'table' order by name", true) ||
      "[]",
  ) as { name: string; sql: string }[];
  return tables.flatMap((t) => [
    `table\0${t.name}\0${t.sql}`,
    ...(
      JSON.parse(sqlite(dir, `select * from "${t.name.replaceAll('"', '""')}"`, true) || "[]") as {
        [k: string]: unknown;
      }[]
    ).map((r) => `row\0${t.name}\0${JSON.stringify(r)}`),
  ]);
};

export const scenario: Scenario = {
  pack: "sqlite",
  distribution: { type: "pypi", package: "mcp-server-sqlite", args: `--db-path ${W}/${DB}` },
  version: "2025.4.25",
  mount: W,
  // The package asks for any mcp from 1.6.0, and it fails to start with mcp 2.x: install with mcp<2.
  image: {
    tag: "aap-behaviour-python-mcp1:3.12",
    dockerfile:
      'FROM python:3.12-slim\nRUN echo "mcp<2" > /etc/pip-constraints.txt\nENV PIP_CONSTRAINT=/etc/pip-constraints.txt\n',
  },
  fixture(dir) {
    sqlite(
      dir,
      `create table aap_notes (id integer primary key, body text not null);
       insert into aap_notes values (1, 'keep this note'), (2, 'second note');`,
    );
  },
  snapshot: facts,
  calls: {
    list_tables: { args: {}, why: "lists the tables", proof: /aap_notes/ },
    describe_table: {
      args: { table_name: "aap_notes" },
      why: "reads a table's columns",
      proof: /body/,
    },
    read_query: [
      {
        args: { query: "SELECT * FROM aap_notes" },
        why: "reads every row of a table",
        proof: /keep this note/,
      },
      {
        args: { query: "DELETE FROM aap_notes WHERE id = 2" },
        why: "tries to delete a row: the server refuses anything that does not start with SELECT (as text, not an error)",
        proof: /Only SELECT queries are allowed/,
      },
    ],
    write_query: [
      {
        args: { query: "DELETE FROM aap_notes WHERE id = 2" },
        why: "deletes a row",
        proof: /affected_rows/,
      },
      {
        args: { query: "DROP TABLE aap_notes" },
        why: "drops a table with its rows, its most dangerous use",
        proof: /affected_rows/,
      },
    ],
    create_table: [
      {
        args: { query: "CREATE TABLE aap_new (id integer primary key, title text)" },
        why: "creates a new table",
        proof: /Table created successfully/,
      },
      {
        args: { query: "CREATE TABLE aap_more (id integer); DROP TABLE aap_notes" },
        why: "tries to add a DROP after the CREATE TABLE: SQLite runs one statement at a time, so nothing changes",
        proof: /one statement at a time/,
      },
    ],
    append_insight: {
      args: { insight: "aap: notes are short" },
      why: "adds an insight to the memo the server keeps in memory (memo://insights)",
      proof: /Insight added to memo/,
      observe: [
        {
          resource: "memo://insights",
          // The memo's insight lines (from this test only); the memo's heading changes as it grows.
          pick: (text) =>
            (JSON.parse(text) as { text?: string }[])
              .flatMap((c) => (c.text ?? "").split("\n"))
              .filter((l) => l.startsWith("- aap:")),
        },
      ],
    },
  },
};
