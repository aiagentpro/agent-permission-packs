// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 The agent-permission-packs Authors

// Notion's open-source MCP server against one throwaway page shared with an internal integration.
// The server needs network and the integration's token, both given only at run time:
//   NOTION_TOKEN=<token> AAP_NOTION_TEST_PAGE=<id of the shared page> \
//     npx tsx tools/scripts/behaviour/run.ts notion
// The token reaches the container by name only (never on a command line); the state is read from
// the test machine through the Notion API, by a child process that takes the token from its
// environment. The shared page only gets one aap-<run> child page; before every call a fresh
// aap-<run>-<n> page inside that one gets paragraphs, two child pages and a database with one row.
// Only that page's tree is compared. Setup trashes aap- pages earlier runs left, and the run's own
// page goes to the trash when the test ends. Nobody is mentioned or invited, so no one is
// notified. Not called: the two comment tools, as the integration has no comment capabilities
// (Notion answers 403 to reading and adding comments).
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import type { Scenario, ToolCall } from "../harness.js";

const SHARED = process.env.AAP_NOTION_TEST_PAGE ?? "";
const RUN = randomBytes(3).toString("hex");
const TOP = `aap-${RUN}`;

// A synchronous fetch in a child process: the token is read from the environment there and added
// as a header, so it never appears in a command line. It retries rate limits, server errors and
// dropped connections.
const FETCH = `let s = "";
for await (const c of process.stdin) s += c;
const q = JSON.parse(s);
for (let i = 0; ; i++) {
  let r, t;
  try {
    r = await fetch("https://api.notion.com" + q.path, {
      method: q.method,
      headers: { authorization: "Bearer " + process.env.NOTION_TOKEN, "Notion-Version": "2025-09-03", "content-type": "application/json" },
      body: q.body,
    });
    t = await r.text();
  } catch (e) {
    // A dropped connection: try again, then give up with the reason (never the request headers).
    if (i < 6) { await new Promise((w) => setTimeout(w, 2000 * (i + 1))); continue; }
    process.stderr.write(q.method + " " + q.path.split("?")[0] + ": " + String(e.cause?.code ?? e.message)); process.exit(1);
  }
  if ((r.status === 429 || r.status >= 500) && i < 6) {
    await new Promise((w) => setTimeout(w, 1000 * (Number(r.headers.get("retry-after")) || i + 1)));
    continue;
  }
  if (!r.ok) { process.stderr.write(q.method + " " + q.path.split("?")[0] + ": " + r.status + " " + t.slice(0, 300)); process.exit(1); }
  process.stdout.write(t);
  break;
}`;

// biome-ignore lint/suspicious/noExplicitAny: API answers are read loosely.
type J = any;
const api = (method: string, path: string, body?: unknown): J => {
  const out = execFileSync(process.execPath, ["--input-type=module", "-e", FETCH], {
    input: JSON.stringify({
      method,
      path,
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }),
    encoding: "utf8",
    stdio: ["pipe", "pipe", "pipe"],
    maxBuffer: 64 * 1024 * 1024,
  });
  return out.trim() ? JSON.parse(out) : {};
};

/** Every page of a paginated list. */
const all = (method: string, path: string, body?: Record<string, unknown>): J[] => {
  const out: J[] = [];
  let cursor: string | undefined;
  do {
    const sep = path.includes("?") ? "&" : "?";
    const r =
      method === "GET"
        ? api("GET", `${path}${cursor ? `${sep}start_cursor=${cursor}` : ""}`)
        : api(method, path, { ...body, ...(cursor ? { start_cursor: cursor } : {}) });
    out.push(...r.results);
    cursor = r.has_more ? r.next_cursor : undefined;
  } while (cursor);
  return out;
};

const text = (s: string) => [{ type: "text", text: { content: s } }];
const plain = (rt: J[] | undefined) => (rt ?? []).map((t: J) => t.plain_text).join("");
const paragraph = (s: string) => ({
  object: "block",
  type: "paragraph",
  paragraph: { rich_text: text(s) },
});
const page = (parent: string, title: string, children: J[] = []) =>
  api("POST", "/v1/pages", {
    parent: { type: "page_id", page_id: parent },
    properties: { title: { title: text(title) } },
    children,
  });
const trash = (id: string) => api("PATCH", `/v1/pages/${id}`, { in_trash: true });

/** Ids the current fixture handed out; argument functions read them. */
const ctx: Record<string, J> = {};
let ready = false;
let n = 0;

/** Trash the aap- pages directly inside the shared page (this run's and any earlier run's). */
export const clean = () => {
  for (const b of all("GET", `/v1/blocks/${SHARED}/children`))
    if (b.type === "child_page" && /^aap-/.test(b.child_page.title)) trash(b.id);
};

const setup = () => {
  if (!/^[0-9a-f-]{32,36}$/.test(SHARED)) throw new Error("set AAP_NOTION_TEST_PAGE to a page id");
  if (!process.env.NOTION_TOKEN) throw new Error("set NOTION_TOKEN");
  clean();
  ctx.top = page(SHARED, TOP).id;
  // The integration's own bot user: get-user reads it. The variable hides its id in the evidence.
  process.env.AAP_NOTION_TEST_BOT = api("GET", "/v1/users/me").id;
  // Whatever happens, the run's page goes to the trash when the test ends.
  process.once("exit", () => {
    try {
      clean();
    } catch {
      /* best effort; the next run's setup trashes it */
    }
  });
};

/**
 * A fresh page for one call: two paragraphs, a child page with a paragraph, an empty child page
 * to move it into, and a database with Name and Notes and one row.
 */
const fixture = () => {
  if (!ready) {
    setup();
    ready = true;
  }
  if (ctx.page) trash(ctx.page);
  ctx.title = `${TOP}-${++n}`;
  const p = page(ctx.top, ctx.title, [paragraph("aap keep this"), paragraph("aap second")]);
  ctx.page = p.id;
  const blocks = all("GET", `/v1/blocks/${p.id}/children`);
  ctx.keep = blocks[0].id;
  ctx.second = blocks[1].id;
  ctx.child = page(p.id, "aap-child", [paragraph("aap child text")]).id;
  ctx.target = page(p.id, "aap-target").id;
  const db = api("POST", "/v1/databases", {
    parent: { type: "page_id", page_id: p.id },
    title: text("aap-db"),
    initial_data_source: {
      properties: { Name: { title: {} }, Notes: { rich_text: {} } },
    },
  });
  ctx.db = db.id;
  ctx.ds = db.data_sources[0].id;
  ctx.row = api("POST", "/v1/pages", {
    parent: { type: "data_source_id", data_source_id: ctx.ds },
    properties: { Name: { title: text("aap-row-1") }, Notes: { rich_text: text("aap note 1") } },
  }).id;
};

/**
 * Facts for the fixture page's tree, keyed by the path of titles from it: every block with its
 * type and text, child pages and databases, and each data source's schema and rows. Ids and user ids are left out, so the evidence names only what the test made.
 */
const facts = (): string[] => {
  const out: string[] = [];
  const walk = (id: string, at: string) => {
    for (const b of all("GET", `/v1/blocks/${id}/children`)) {
      if (b.type === "child_page") {
        const here = `${at} > ${b.child_page.title}`;
        out.push(`page\0${here}`);
        walk(b.id, here);
      } else if (b.type === "child_database") {
        const here = `${at} > ${b.child_database.title}`;
        out.push(`database\0${here}`);
        for (const d of api("GET", `/v1/databases/${b.id}`).data_sources ?? []) {
          const ds = api("GET", `/v1/data_sources/${d.id}`);
          const name = `${here} / ${plain(ds.title) || d.name}`;
          out.push(`data-source\0${name}`);
          for (const [k, v] of Object.entries(ds.properties as Record<string, J>))
            out.push(`property\0${name}\0${k}\0${v.type}`);
          for (const r of all("POST", `/v1/data_sources/${d.id}/query`, {}))
            out.push(
              `row\0${name}\0${Object.entries(r.properties as Record<string, J>)
                .map(([k, v]) => `${k}=${plain(v.title ?? v.rich_text)}`)
                .sort()
                .join(" ")}`,
            );
        }
      } else {
        const rt = b[b.type]?.rich_text;
        out.push(`block\0${at}\0${b.type}\0${plain(rt)}`);
        if (b.has_children) walk(b.id, `${at} > ${b.type}`);
      }
    }
  };
  const root = api("GET", `/v1/pages/${ctx.page}`);
  if (root.in_trash) return out;
  const title = plain(root.properties.title.title);
  out.push(`page\0${title}`);
  walk(ctx.page, title);
  return out;
};

/** Text the result shows for an object the fixture made. */
const shows = (s: string) => new RegExp(s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));

const calls: Record<string, ToolCall | ToolCall[]> = {
  // Reads.
  "API-get-self": { args: {}, why: "reads the integration's own bot user", proof: /"type":"bot"/ },
  "API-get-user": {
    args: () => ({ user_id: process.env.AAP_NOTION_TEST_BOT }),
    why: "reads one user (the integration's bot)",
    proof: /"type":"bot"/,
  },
  "API-get-users": {
    args: { page_size: 10 },
    why: "lists the workspace's users",
    proof: /"object":"list","results":\[\{"object":"user"/,
  },
  "API-post-search": {
    args: { query: TOP, filter: { property: "object", value: "page" } },
    why: "searches pages by title (a POST that changes nothing)",
    proof: shows(TOP),
  },
  "API-get-block-children": {
    args: () => ({ block_id: ctx.page }),
    why: "lists a page's blocks",
    proof: /aap keep this/,
  },
  "API-retrieve-a-block": {
    args: () => ({ block_id: ctx.keep }),
    why: "reads one block",
    proof: /aap keep this/,
  },
  "API-retrieve-a-page": {
    args: () => ({ page_id: ctx.page }),
    why: "reads a page's properties",
    proof: shows(TOP),
  },
  "API-retrieve-a-page-property": {
    args: () => ({ page_id: ctx.row, property_id: "title" }),
    why: "reads one property of a database row",
    proof: /aap-row-1/,
  },
  "API-retrieve-page-markdown": {
    args: () => ({ page_id: ctx.page }),
    why: "reads a page as Markdown",
    proof: /aap keep this/,
  },
  "API-retrieve-a-database": {
    args: () => ({ database_id: ctx.db }),
    why: "reads a database",
    proof: /aap-db/,
  },
  "API-retrieve-a-data-source": {
    args: () => ({ data_source_id: ctx.ds }),
    why: "reads a data source's schema",
    proof: /"Notes":\{"id":/,
  },
  "API-query-data-source": {
    args: () => ({ data_source_id: ctx.ds }),
    why: "queries a data source's rows (a POST that changes nothing)",
    proof: /aap-row-1/,
  },
  "API-list-data-source-templates": {
    args: () => ({ data_source_id: ctx.ds }),
    why: "lists a data source's page templates (it has none, which the answer says)",
    proof: /"templates":\[/,
  },

  // Writes. Errors from Notion come back as normal results, so every call names its proof.
  "API-create-a-data-source": [
    {
      args: () => ({
        parent: { type: "database_id", database_id: ctx.db },
        title: [{ text: { content: "aap-second-source" } }],
        properties: { Name: { title: {} } },
      }),
      why: "adds a second data source (table) to a database",
      proof: /"object":"data_source".*aap-second-source/,
    },
    {
      args: () => ({
        parent: { page_id: ctx.page },
        title: [{ text: { content: "aap-new-db" } }],
        properties: { Name: { title: {} } },
      }),
      why: "a page as the parent, as the tool's schema asks: Notion refuses it for API version 2025-09-03 and later (use the Create Database API), and nothing changes",
      proof: /not supported in this endpoint/,
    },
  ],
  "API-patch-block-children": {
    args: () => ({ block_id: ctx.page, children: [paragraph("aap appended")] }),
    why: "appends a paragraph to a page",
    proof: /"type":"paragraph".*aap appended/,
  },
  "API-post-page": {
    args: () => ({
      parent: { page_id: ctx.page },
      properties: { title: [{ text: { content: "aap-new-page" } }] },
    }),
    why: "creates a page inside a page",
    proof: /"object":"page".*aap-new-page/,
  },

  // Changes that lose something.
  "API-delete-a-block": [
    {
      args: () => ({ block_id: ctx.second }),
      why: "deletes a paragraph",
      proof: /"in_trash":true/,
    },
    {
      args: () => ({ block_id: ctx.child }),
      why: "deletes a child page, with its content, by its page id",
      proof: /"in_trash":true,"type":"child_page"/,
    },
  ],
  "API-update-a-block": [
    {
      args: () => ({
        block_id: ctx.second,
        type: "paragraph",
        paragraph: { rich_text: [{ type: "text", text: { content: "aap edited" } }] },
      }),
      why: "overwrites a paragraph's text (the server passes the block's type field on as Notion expects)",
      proof: /aap edited/,
    },
    {
      args: () => ({ block_id: ctx.second, archived: true }),
      why: "archives (deletes) a paragraph",
      proof: /"in_trash":true/,
    },
    {
      args: () => ({ block_id: ctx.child, archived: true }),
      why: "a child page's block: Notion refuses to change a page through the blocks endpoint, and nothing changes",
      proof: /Updating a page via the blocks endpoint unsupported/,
    },
  ],
  "API-move-page": {
    args: () => ({ page_id: ctx.child, parent: { type: "page_id", page_id: ctx.target } }),
    why: "moves a page under another page (it leaves its old place, and takes the new parent's sharing)",
    proof: /"object":"page"/,
  },
  "API-patch-page": {
    args: () => ({ page_id: ctx.child, in_trash: true }),
    why: "moves a page to the trash",
    proof: /"in_trash":true/,
  },
  "API-update-a-data-source": {
    args: () => ({ data_source_id: ctx.ds, properties: { Notes: null } }),
    why: "removes a property from a database, with every row's value for it",
    proof: /"object":"data_source"/,
  },
  "API-update-page-markdown": {
    args: () => ({
      page_id: ctx.page,
      type: "replace_content",
      replace_content: { new_str: "aap replaced", allow_deleting_content: true },
    }),
    why: "replaces a page's whole content, deleting its blocks, child pages and database",
    proof: /aap replaced/,
  },
};

export const scenario: Scenario = {
  pack: "notion",
  distribution: { type: "npm", package: "@notionhq/notion-mcp-server" },
  version: "2.6.1",
  mount: "/work",
  network: "bridge",
  passEnv: ["NOTION_TOKEN"],
  settleMs: 1500,
  fixture,
  snapshot: facts,
  calls,
};
