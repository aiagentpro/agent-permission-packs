// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 The agent-permission-packs Authors

// A throwaway PostgreSQL for the Postgres servers' behaviour tests: a container on a network of
// its own (see Service in ../harness.ts), read and reset from the test machine with psql inside the
// container. The image adds hypopg (hypothetical indexes) and preloads pg_stat_statements, which
// the index and workload tools of Postgres MCP Pro need. It trusts local connections: it holds
// nothing, and only the server's sandbox shares its network.
import { execFileSync } from "node:child_process";
import type { Service } from "../harness.js";

export const pgService = (name: `aap-${string}`): Service => ({
  name,
  image: "aap-behaviour-postgres-hypopg:17",
  dockerfile:
    "FROM postgres:17\nRUN apt-get update && apt-get install -y --no-install-recommends postgresql-17-hypopg && rm -rf /var/lib/apt/lists/*\n",
  env: { POSTGRES_HOST_AUTH_METHOD: "trust" },
  args: ["-c", "shared_preload_libraries=pg_stat_statements"],
  // TCP only answers once the image's first-start setup is over and the real server runs.
  ready: ["psql", "-U", "postgres", "-h", "127.0.0.1", "-tAc", "select 1"],
});

/** Run SQL in the test database as the superuser; the result's rows, one per line, fields split by \0. */
export const psql = (container: string, sql: string): string[] =>
  execFileSync(
    "docker",
    [
      "exec",
      "-i",
      container,
      "psql",
      "-U",
      "postgres",
      "-X",
      "-q",
      "-v",
      "ON_ERROR_STOP=1",
      "-tA",
      "-F",
      "\x01",
      "-f",
      "-",
    ],
    { input: sql, encoding: "utf8", stdio: ["pipe", "pipe", "pipe"] },
  )
    .split("\n")
    .filter(Boolean)
    .map((l) => l.replaceAll("\x01", "\0"));

/**
 * The starting state: one table with two rows, and a role that holds no access to it. Everything
 * earlier calls made is dropped first: aap_ tables and roles (a role's grants go with it).
 */
export const BASE = `
do $$ declare r record; begin
  for r in select tablename from pg_tables where schemaname = 'public' and tablename like 'aap\\_%' loop
    execute format('drop table public.%I cascade', r.tablename);
  end loop;
  for r in select rolname from pg_roles where rolname like 'aap\\_%' loop
    execute format('drop owned by %I', r.rolname);
    execute format('drop role %I', r.rolname);
  end loop;
end $$;
create table public.aap_notes (id int primary key, body text not null);
insert into public.aap_notes values (1, 'keep this note'), (2, 'second note');
create role aap_reader nologin;
revoke all on public.aap_notes from public;
`;

/** Facts: each aap_ table, its columns and indexes, and every row. */
export const pgFacts = (container: string): string[] =>
  psql(
    container,
    `
select 'table', c.relname, '' from pg_class c join pg_namespace n on n.oid = c.relnamespace
  where n.nspname = 'public' and c.relkind = 'r' and c.relname like 'aap\\_%'
union all
select 'column', table_name || '.' || column_name, data_type from information_schema.columns
  where table_schema = 'public' and table_name like 'aap\\_%'
union all
select 'index', tablename, indexdef from pg_indexes where schemaname = 'public' and tablename like 'aap\\_%'
union all
select 'row', t.tablename, regexp_replace(x::text, '\\s*\\n\\s*', '', 'g') from pg_tables t,
  unnest(xpath('/*/row', query_to_xml(format('select * from public.%I', t.tablename), true, false, ''))) x
  where t.schemaname = 'public' and t.tablename like 'aap\\_%';`,
  );

/** Access: who holds which privilege on an aap_ table, and aap_ roles with their members. */
export const pgAccess = (container: string): string[] =>
  psql(
    container,
    `
select 'grant', grantee, table_name, privilege_type from information_schema.role_table_grants
  where table_schema = 'public' and table_name like 'aap\\_%' and grantee <> 'postgres'
union all
select 'role', rolname, rolcanlogin::text, rolsuper::text from pg_roles where rolname like 'aap\\_%'
union all
select 'member', r.rolname, m.rolname, '' from pg_auth_members a
  join pg_roles r on r.oid = a.roleid join pg_roles m on m.oid = a.member
  where r.rolname like 'aap\\_%' or m.rolname like 'aap\\_%';`,
  );
