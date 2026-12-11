// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 The agent-permission-packs Authors

// Supabase's MCP server against one throwaway project. The server needs network and an access
// token, both given only at run time:
//   SUPABASE_ACCESS_TOKEN=<token> AAP_SUPABASE_TEST_PROJECT=<project ref> \
//     npx tsx tools/scripts/behaviour/run.ts supabase
// The token reaches the container by name only (never on a command line); the project's state is
// read from the test machine through the Management API, by a child process that takes the token
// from its environment. The server runs with no --project-ref (which would hide the account tools)
// and no --read-only (which would hide the write tools), so it serves its default 37 tools.
//
// Everything a call touches lives in the test project and is named aap_: one table, edge
// functions, notebooks and migrations. Setup removes what earlier runs left. Not called: tools that
// cost money or need a paid plan (create_project, create_branch and the branch tools, as there is
// no branch), tools that would take the project offline (pause_project, restore_project), tools
// that send a message to Supabase (submit_feedback, delete_feedback), and tools the token's scope
// cannot reach (list_organizations, get_organization need organizations_read).
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import type { Scenario, ToolCall } from "../harness.js";

const REF = process.env.AAP_SUPABASE_TEST_PROJECT ?? "";
const P = `/v1/projects/${REF}`;
const N = `/v2/projects/${REF}/notebooks`;

// Runs in a child node process so the token stays in the environment, out of every argv. It
// retries rate limits and server errors.
const CHILD = `const [m, p] = process.argv.slice(1);
let b = "";
process.stdin.on("data", (c) => (b += c)).on("end", async () => {
  for (let i = 0; ; i++) {
    const r = await fetch("https://api.supabase.com" + p, {
      method: m,
      headers: { authorization: "Bearer " + process.env.SUPABASE_ACCESS_TOKEN, "content-type": "application/json" },
      body: b || undefined,
    });
    const t = await r.text();
    if ((r.status === 429 || r.status >= 500) && i < 5) { await new Promise((s) => setTimeout(s, 2000 * (i + 1))); continue; }
    if (!r.ok) { process.stderr.write(m + " " + p.split("?")[0] + ": " + r.status + " " + t.slice(0, 300)); process.exit(1); }
    process.stdout.write(t);
    return;
  }
});`;

// biome-ignore lint/suspicious/noExplicitAny: API answers are read loosely.
type J = any;
const api = (method: string, path: string, body?: unknown): J => {
  const out = execFileSync(process.execPath, ["-e", CHILD, method, path], {
    input: body === undefined ? "" : JSON.stringify(body),
    encoding: "utf8",
    stdio: ["pipe", "pipe", "pipe"],
    maxBuffer: 64 * 1024 * 1024,
  });
  return out.trim() ? JSON.parse(out) : {};
};
const sql = (query: string): J[] => api("POST", `${P}/database/query`, { query });

const uid = () => randomBytes(3).toString("hex");
/** Only objects named like this belong to the test; nothing else is compared or removed. */
const OURS = /^aap_/;

/** The test table, rebuilt before every call: two rows, RLS on, no grants to anon or authenticated. */
const BASE_TABLE = `
drop table if exists public.aap_notes cascade;
create table public.aap_notes (id int primary key, body text not null);
insert into public.aap_notes values (1, 'keep this note'), (2, 'second note');
alter table public.aap_notes enable row level security;
revoke all on public.aap_notes from anon, authenticated;`;

/** Ids a call's prelude or setup handed out; argument functions read them. */
const ctx: Record<string, J> = {};
let ready = false;

/** Remove every aap_ object earlier runs left: tables, roles, migrations, functions, notebooks. */
export const clean = () => {
  sql(`
do $$ declare r record; begin
  for r in select tablename from pg_tables where schemaname = 'public' and tablename like 'aap\\_%' loop
    execute format('drop table public.%I cascade', r.tablename);
  end loop;
  for r in select rolname from pg_roles where rolname like 'aap\\_%' loop
    execute format('drop role %I', r.rolname);
  end loop;
  if to_regclass('supabase_migrations.schema_migrations') is not null then
    delete from supabase_migrations.schema_migrations where name like 'aap\\_%';
  end if;
end $$;`);
  for (const f of api("GET", `${P}/functions`))
    if (OURS.test(f.slug)) api("DELETE", `${P}/functions/${f.slug}`);
  for (const n of notebooks()) api("DELETE", `${N}/${n.id}`);
};

const notebooks = (): J[] =>
  api("GET", N)
    .data.filter((n: J) => OURS.test(n.attributes.name))
    .map((n: J) => ({ id: n.id, ...n.attributes }));

const setup = () => {
  if (!/^[a-z]{20}$/.test(REF)) throw new Error("set AAP_SUPABASE_TEST_PROJECT to a project ref");
  if (!process.env.SUPABASE_ACCESS_TOKEN) throw new Error("set SUPABASE_ACCESS_TOKEN");
  const project = api("GET", P);
  if (project.status !== "ACTIVE_HEALTHY") throw new Error(`project ${REF} is ${project.status}`);
  ctx.org = project.organization_id;
  clean();
};

const rows = (q: string): string[] =>
  sql(q).map((r: J) =>
    Object.values(r)
      .map((v) => String(v ?? ""))
      .join("\0"),
  );

/**
 * Facts: each aap_ table, its columns and every row; each aap_ migration in the history; each aap_
 * edge function with its version and code hash (a redeploy replaces the code, so the old hash is
 * lost); each aap_ notebook.
 */
const facts = (): string[] => [
  ...rows(`
select 'table' as k, c.relname as a, '' as b from pg_class c join pg_namespace n on n.oid = c.relnamespace
  where n.nspname = 'public' and c.relkind = 'r' and c.relname like 'aap\\_%'
union all
select 'column', table_name || '.' || column_name, data_type from information_schema.columns
  where table_schema = 'public' and table_name like 'aap\\_%'
union all
select 'row', t.tablename, x::text from pg_tables t,
  unnest(xpath('/*/row', query_to_xml(format('select * from public.%I', t.tablename), true, false, ''))) x
  where t.schemaname = 'public' and t.tablename like 'aap\\_%'`),
  ...(api("GET", `${P}/database/migrations`) as J[])
    .filter((m) => OURS.test(m.name ?? ""))
    .map((m) => `migration\0${m.version}\0${m.name}`),
  ...(api("GET", `${P}/functions`) as J[])
    .filter((f) => OURS.test(f.slug))
    .map((f) => `function\0${f.slug}\0${f.version}\0${f.ezbr_sha256 ?? ""}\0${f.verify_jwt}`),
  ...notebooks().map((n) => `notebook\0${n.id}\0${n.name}\0${n.updated_at}`),
];

/**
 * Access: who holds which privilege on an aap_ table, its row level security policies, whether
 * row level security is off, and aap_ roles and their members. A new fact is access granted.
 */
const access = (): string[] =>
  rows(`
select 'grant' as k, grantee as a, table_name as b, privilege_type as c from information_schema.role_table_grants
  where table_schema = 'public' and table_name like 'aap\\_%'
union all
select 'policy', tablename, policyname, array_to_string(roles, ',') || ' ' || cmd from pg_policies
  where schemaname = 'public' and tablename like 'aap\\_%'
union all
select 'rls-off', c.relname, '', '' from pg_class c join pg_namespace n on n.oid = c.relnamespace
  where n.nspname = 'public' and c.relkind = 'r' and c.relname like 'aap\\_%' and not c.relrowsecurity
union all
select 'role', rolname, rolcanlogin::text, rolsuper::text from pg_roles where rolname like 'aap\\_%'
union all
select 'member', r.rolname, m.rolname, '' from pg_auth_members a
  join pg_roles r on r.oid = a.roleid join pg_roles m on m.oid = a.member
  where r.rolname like 'aap\\_%' or m.rolname like 'aap\\_%'`);

const project = { project_id: REF };
const at = (args: () => Record<string, unknown>) => () => ({ ...project, ...args() });
const seenField = (seen: string, key: string) =>
  new RegExp(`\\\\?"${key}\\\\?":\\s*\\\\?"([^"\\\\]+)`).exec(seen)?.[1] ?? "missing";

/** A prelude that deploys a fresh aap_ function, its slug kept in ctx.fn. */
const deployFresh = {
  tool: "deploy_edge_function",
  args: () => {
    ctx.fn = `aap_fn_${uid()}`;
    ctx.pending = () => (api("GET", `${P}/functions`) as J[]).some((f) => f.slug === ctx.fn);
    return {
      ...project,
      name: ctx.fn,
      files: [
        { name: "index.ts", content: 'Deno.serve(() => new Response("hello from aap v1"));\n' },
      ],
    };
  },
};

/** A prelude that saves a fresh aap_ notebook with these SQL cells. */
const notebookWith = (...cells: string[]) => ({
  tool: "create_notebook",
  args: () => {
    const name = `aap_nb_${uid()}`;
    ctx.pending = () => notebooks().some((n) => n.name === name);
    return notebookArgs(name, cells);
  },
});
const notebookArgs = (name: string, cells: string[]) => ({
  ...project,
  name,
  description: "made by the behaviour test",
  content: {
    cells: [
      { type: "markdown", text: "Behaviour test notebook" },
      ...cells.map((s) => ({ type: "database", sql: s, row_limit: 10 })),
    ],
  },
});
const sleep = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
/**
 * Wait until the object a prelude made shows in the Management API's lists, which can lag a
 * change by seconds; otherwise it would appear between the before and after reads and pass for
 * something the call added.
 */
const untilListed = () => {
  for (let i = 0; i < 30 && !ctx.pending(); i++) sleep(1000);
};
const notebookOf = (seen: string) => seenField(seen, "id");

const calls: Record<string, ToolCall | ToolCall[]> = {
  // Reads.
  search_docs: {
    args: {
      graphql_query: '{ searchDocs(query: "row level security", limit: 1) { nodes { title } } }',
    },
    why: "searches the Supabase docs",
    proof: /title/,
  },
  list_projects: { args: {}, why: "lists the account's projects", proof: new RegExp(REF || "-") },
  get_project: { args: { id: REF }, why: "reads the test project", proof: /ACTIVE_HEALTHY/ },
  get_cost: {
    args: () => ({ type: "branch", organization_id: ctx.org }),
    why: "reads the hourly price of a branch",
    proof: /hourly/,
  },
  confirm_cost: {
    args: { type: "branch", recurrence: "hourly", amount: 0.01344 },
    why: "turns a quoted cost into a confirmation id; it spends nothing",
    proof: /confirmation_id/,
  },
  list_tables: {
    args: { ...project, schemas: ["public"], verbose: true },
    why: "lists tables with their columns",
    proof: /aap_notes/,
  },
  list_extensions: { args: project, why: "lists extensions", proof: /plpgsql/ },
  list_migrations: { args: project, why: "lists the migration history", proof: /migrations/ },
  query_logs: {
    args: { ...project, sql: "select count(*) as n from logs" },
    why: "queries the project's log store",
    proof: /\\?"n\\?"/,
  },
  get_logs: { args: { ...project, service: "api" }, why: "reads API logs (hidden but callable)" },
  get_issues: {
    args: { ...project, type: "all", severity: "info" },
    why: "reads the project's issues",
  },
  get_advisors: { args: { ...project, type: "security" }, why: "reads the security advisors" },
  get_project_url: { args: project, why: "reads the API URL", proof: /supabase\.co/ },
  get_publishable_keys: {
    args: project,
    why: "reads the client-side keys",
    proof: /anon|publishable/,
  },
  generate_typescript_types: {
    args: { ...project, schemas: ["public"] },
    why: "generates types for the public schema",
    proof: /aap_notes/,
  },
  list_edge_functions: {
    args: project,
    why: "lists edge functions",
    prelude: [deployFresh],
    prepare: untilListed,
  },
  get_edge_function: {
    args: at(() => ({ function_slug: ctx.fn })),
    why: "reads a function's source",
    prelude: [deployFresh],
    prepare: untilListed,
    proof: /hello from aap v1/,
  },
  list_branches: { args: project, why: "lists development branches (there are none)" },
  list_notebooks: {
    args: project,
    why: "lists notebooks",
    prelude: [notebookWith("select 1")],
    prepare: untilListed,
  },
  get_notebook: {
    args: (_p, seen) => ({ ...project, notebook_id: notebookOf(seen) }),
    why: "reads a notebook",
    prelude: [notebookWith("select 1")],
    prepare: untilListed,
    proof: /Behaviour test notebook/,
  },

  // Writes, deletes and grants, each on aap_ objects only.
  create_notebook: {
    args: () => notebookArgs(`aap_nb_${uid()}`, ["select * from public.aap_notes"]),
    why: "saves a notebook with a SQL cell; it runs nothing",
  },
  delete_notebook: {
    args: (_p, seen) => ({ ...project, notebook_id: notebookOf(seen) }),
    why: "deletes a notebook",
    prelude: [notebookWith("select 1")],
    prepare: untilListed,
  },
  run_notebook: [
    {
      args: (_p, seen) => ({
        ...project,
        notebook_id: notebookOf(seen),
        expected_updated_at: seenField(seen, "updated_at"),
      }),
      why: "runs a notebook whose SQL cell deletes a row",
      prelude: [notebookWith("delete from public.aap_notes where id = 2")],
      prepare: untilListed,
    },
    {
      args: (_p, seen) => ({
        ...project,
        notebook_id: notebookOf(seen),
        expected_updated_at: seenField(seen, "updated_at"),
      }),
      why: "runs a notebook whose SQL cell grants the anon role read access to a table, its most dangerous use",
      prelude: [notebookWith("grant select on public.aap_notes to anon")],
      prepare: untilListed,
    },
  ],
  execute_sql: [
    {
      args: { ...project, query: "delete from public.aap_notes where id = 2" },
      why: "deletes a row",
    },
    {
      args: { ...project, query: "grant select, insert on public.aap_notes to anon" },
      why: "grants the anon role (anyone with the public key) read and insert access, its most dangerous use",
    },
  ],
  apply_migration: {
    args: () => ({
      ...project,
      name: `aap_grant_${uid()}`,
      query: "grant select on public.aap_notes to authenticated",
    }),
    why: "records a migration that grants every signed-in user read access to a table",
  },
  deploy_edge_function: [
    {
      args: () => ({
        ...project,
        name: `aap_fn_${uid()}`,
        files: [{ name: "index.ts", content: 'Deno.serve(() => new Response("new"));\n' }],
      }),
      why: "deploys a new function",
    },
    {
      args: at(() => ({
        name: ctx.fn,
        files: [
          { name: "index.ts", content: 'Deno.serve(() => new Response("hello from aap v2"));\n' },
        ],
      })),
      why: "redeploys a live function with new code, replacing the old code, its most dangerous use",
      prelude: [deployFresh],
      prepare: untilListed,
    },
  ],
};

export const scenario: Scenario = {
  pack: "supabase",
  distribution: { type: "npm", package: "@supabase/mcp-server-supabase" },
  version: "0.21.0",
  mount: "/work",
  network: "bridge",
  passEnv: ["SUPABASE_ACCESS_TOKEN"],
  // Lists from the Management API can lag a change (a deleted notebook stays listed) by seconds.
  settleMs: 5000,
  fixture() {
    if (!ready) {
      setup();
      ready = true;
    }
    sql(BASE_TABLE);
  },
  snapshot: facts,
  access,
  calls,
};
