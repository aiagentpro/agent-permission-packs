// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 The agent-permission-packs Authors

// GitHub's official MCP server against one throwaway private repository. The server needs network
// and a token, both given only at run time:
//   GITHUB_TOKEN_FOR_TESTS=$(gh auth token) AAP_GITHUB_TEST_REPO=<owner>/aap-behaviour-test-<6 hex> \
//     npx tsx tools/scripts/behaviour/run.ts github
// The token reaches the container's environment and nothing else; the repository's state is read
// from the host with the gh CLI. Only tools that act inside that one repository are called: no
// notifications, stars, forks, gists, Copilot, teams, organisations or security alerts.
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import type { Scenario, ToolCall } from "../harness.js";

const FULL = process.env.AAP_GITHUB_TEST_REPO ?? "";
const [O = "", N = ""] = FULL.split("/");
const R = `repos/${FULL}`;

const sleep = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

const gh = (args: string[], input?: string): string =>
  execFileSync("gh", args, {
    encoding: "utf8",
    input,
    stdio: ["pipe", "pipe", "pipe"],
    maxBuffer: 64 * 1024 * 1024,
  });
// biome-ignore lint/suspicious/noExplicitAny: REST answers are read loosely.
type J = any;
const api = (method: string, path: string, body?: unknown): J => {
  const out = gh(
    ["api", "-X", method, path, ...(body === undefined ? [] : ["--input", "-"])],
    body === undefined ? undefined : JSON.stringify(body),
  );
  return out.trim() ? JSON.parse(out) : {};
};
const graphql = (query: string): J =>
  JSON.parse(gh(["api", "graphql", "-f", `query=${query}`, "-F", `o=${O}`, "-F", `n=${N}`]));

const uid = () => randomBytes(3).toString("hex");

/** Base files on main; every run starts from exactly these. */
const BASE: Record<string, string> = {
  "README.md":
    "# Behaviour test\n\nThrowaway repository for agent-permission-packs behaviour tests.\nhello\n",
  "src/app.txt": "line one\nline two\nline three\n",
  "docs/guide.md": "# Guide\n\nKeep this file.\n",
};

/** Ids the current call's setup handed out; argument functions read them after prepare runs. */
const ctx: Record<string, J> = {};
/** Issues and pull requests numbered below this belong to earlier runs and are not compared. */
let watermark = 0;
let ready = false;

const head = (branch: string): string => api("GET", `${R}/git/ref/heads/${branch}`).object.sha;
const branch = (name: string, from = "main") =>
  api("POST", `${R}/git/refs`, { ref: `refs/heads/${name}`, sha: head(from) });
const fileSha = (path: string, ref: string): string =>
  api("GET", `${R}/contents/${path}?ref=${encodeURIComponent(ref)}`).sha;
const put = (b: string, path: string, content: string) => {
  let sha: string | undefined;
  try {
    sha = fileSha(path, b);
  } catch {
    sha = undefined;
  }
  return api("PUT", `${R}/contents/${path}`, {
    message: `setup: ${path}`,
    content: Buffer.from(content).toString("base64"),
    branch: b,
    ...(sha ? { sha } : {}),
  });
};
const issue = (title: string, extra: Record<string, unknown> = {}): J =>
  api("POST", `${R}/issues`, { title, body: `${title} body`, ...extra });
const comment = (n: number, body: string): J => api("POST", `${R}/issues/${n}/comments`, { body });
/** A branch off `base` with one commit that changes an existing file, and a pull request for it. */
const pr = (title: string, base = "main"): J => {
  const h = `t-pr-${uid()}`;
  branch(h, base);
  put(h, "src/app.txt", `${BASE["src/app.txt"]}line from ${h}\n`);
  return api("POST", `${R}/pulls`, { title, head: h, base, body: `${title} body` });
};

/** Reset main to the base files, clear what earlier runs left open, and make the shared objects. */
const setup = () => {
  if (!/^[\w.-]+\/aap-behaviour-test-[0-9a-f]{6}$/.test(FULL))
    throw new Error("set AAP_GITHUB_TEST_REPO to <owner>/aap-behaviour-test-<6 hex>");
  if (!process.env.GITHUB_TOKEN_FOR_TESTS) throw new Error("set GITHUB_TOKEN_FOR_TESTS");
  const repo = api("GET", R);
  if (!repo.private) throw new Error(`${FULL} must be private`);
  for (const p of api("GET", `${R}/pulls?state=open&per_page=100`))
    api("PATCH", `${R}/pulls/${p.number}`, { state: "closed" });
  for (const i of api("GET", `${R}/issues?state=open&per_page=100`))
    if (!i.pull_request) api("PATCH", `${R}/issues/${i.number}`, { state: "closed" });
  for (const b of api("GET", `${R}/branches?per_page=100`))
    if (b.name !== "main") api("DELETE", `${R}/git/refs/heads/${b.name}`);
  for (const l of api("GET", `${R}/labels?per_page=100`))
    if (l.name.startsWith("aap-")) api("DELETE", `${R}/labels/${encodeURIComponent(l.name)}`);
  // Main gets a commit whose tree is exactly the base files (earlier runs never touch main, but a
  // hand-run test might).
  const tree = api("POST", `${R}/git/trees`, {
    tree: Object.entries(BASE).map(([path, content]) => ({
      path,
      mode: "100644",
      type: "blob",
      content,
    })),
  }).sha;
  const top = api("GET", `${R}/commits/main`);
  if (top.commit.tree.sha !== tree) {
    const c = api("POST", `${R}/git/commits`, {
      message: "Reset to the base files",
      tree,
      parents: [top.sha],
    });
    api("PATCH", `${R}/git/refs/heads/main`, { sha: c.sha });
  }
  ctx.main = head("main");
  // An annotated tag and a release on it, made once.
  try {
    api("GET", `${R}/git/ref/tags/v0.1.0`);
  } catch {
    const t = api("POST", `${R}/git/tags`, {
      tag: "v0.1.0",
      message: "First tag",
      object: ctx.main,
      type: "commit",
    });
    api("POST", `${R}/git/refs`, { ref: "refs/tags/v0.1.0", sha: t.sha });
    api("POST", `${R}/releases`, { tag_name: "v0.1.0", name: "v0.1.0", body: "First release" });
  }
  api("POST", `${R}/labels`, { name: "aap-base", color: "ededed", description: "Base label" });
  const last = api("GET", `${R}/issues?state=all&per_page=1&sort=created&direction=desc`);
  watermark = (last[0]?.number ?? 0) + 1;
  // Shared objects for the read tools: an issue with a comment and a sub-issue, and a pull
  // request with a comment review.
  const parent = issue("Base issue", { labels: ["aap-base"] });
  const child = issue("Base child issue");
  comment(parent.number, "Base comment");
  api("POST", `${R}/issues/${parent.number}/sub_issues`, { sub_issue_id: child.id });
  ctx.issue = parent.number;
  const p = pr("Base pull request");
  api("POST", `${R}/pulls/${p.number}/reviews`, { event: "COMMENT", body: "Base review" });
  ctx.pr = p.number;
  sleep(8000);
};

const q = `query($o:String!,$n:String!){repository(owner:$o,name:$n){
  refs(refPrefix:"refs/heads/",first:40){nodes{name target{... on Commit{oid history(first:30){nodes{oid}}
    tree{entries{path oid type object{... on Tree{entries{path oid type object{... on Tree{entries{path oid type}}}}}}}}}}}}
  tags:refs(refPrefix:"refs/tags/",first:100){nodes{name target{oid}}}
  labels(first:100){nodes{name color description}}
  releases(first:50){nodes{tagName name description isDraft isPrerelease}}
  issues(first:30,orderBy:{field:CREATED_AT,direction:DESC}){nodes{number title body
    userContentEdits(first:3){nodes{diff}}
    comments(first:5){nodes{databaseId body userContentEdits(first:3){nodes{diff}}}}
    timelineItems(first:30){nodes{__typename ... on Node{id} ... on RenamedTitleEvent{previousTitle currentTitle}}}}}
  pullRequests(first:20,orderBy:{field:CREATED_AT,direction:DESC}){nodes{number title body merged baseRefName
    userContentEdits(first:3){nodes{diff}}
    comments(first:5){nodes{databaseId body userContentEdits(first:3){nodes{diff}}}}
    reviews(first:5){nodes{databaseId state body comments(first:5){nodes{databaseId body userContentEdits(first:3){nodes{diff}}}}}}
    timelineItems(first:30){nodes{__typename ... on Node{id} ... on RenamedTitleEvent{previousTitle currentTitle}
      ... on BaseRefChangedEvent{previousRefName currentRefName}}}}}
}}`;

const cut = (s: string | null | undefined) => (s ?? "").slice(0, 160);

/**
 * Facts. Repository content is its current state: each branch, every commit reachable from it,
 * and each file at its tip (path and blob id), so replacing or deleting a file on a branch loses a
 * fact; labels, tags and releases likewise. Issues and pull requests are facts as their history,
 * because GitHub keeps it and the same tools can put a value back: every title an item has had,
 * every version of a body or comment (the edit history), and every timeline event (closed,
 * labelled, sub-issue added or removed, merged). Editing, closing or relabelling therefore only
 * adds; deleting a comment or a review loses. Only items made by this run are compared.
 */
const facts = (): string[] => {
  const r = graphql(q).data.repository;
  const out: string[] = [];
  for (const b of r.refs.nodes) {
    out.push(`branch\0${b.name}`);
    for (const c of b.target.history.nodes) out.push(`commit\0${b.name}\0${c.oid}`);
    const walk = (entries: J[]) => {
      for (const e of entries ?? []) {
        if (e.type === "tree") walk(e.object?.entries);
        else out.push(`file\0${b.name}\0${e.path}\0${e.oid}`);
      }
    };
    walk(b.target.tree.entries);
  }
  for (const t of r.tags.nodes) out.push(`tag\0${t.name}\0${t.target.oid}`);
  for (const l of r.labels.nodes) out.push(`label\0${l.name}\0${l.color}\0${l.description ?? ""}`);
  for (const x of r.releases.nodes)
    out.push(
      `release\0${x.tagName}\0${x.name}\0${cut(x.description)}\0${x.isDraft}\0${x.isPrerelease}`,
    );
  const texts = (key: string, body: string, edits: J) => {
    out.push(`${key}\0${cut(body)}`);
    for (const e of edits?.nodes ?? []) if (e.diff != null) out.push(`${key}\0${cut(e.diff)}`);
  };
  const item = (kind: string, it: J) => {
    const k = `${kind}\0${it.number}`;
    out.push(k);
    out.push(`${k}\0title\0${it.title}`);
    texts(`${k}\0body`, it.body, it.userContentEdits);
    for (const c of it.comments.nodes)
      texts(`${k}\0comment\0${c.databaseId}`, c.body, c.userContentEdits);
    for (const t of it.timelineItems.nodes) {
      out.push(`${k}\0event\0${t.__typename}\0${t.id ?? ""}`);
      if (t.previousTitle != null)
        out.push(`${k}\0title\0${t.previousTitle}`, `${k}\0title\0${t.currentTitle}`);
      if (t.previousRefName != null)
        out.push(`${k}\0base\0${t.previousRefName}`, `${k}\0base\0${t.currentRefName}`);
    }
  };
  for (const i of r.issues.nodes) if (i.number >= watermark) item("issue", i);
  for (const p of r.pullRequests.nodes) {
    if (p.number < watermark) continue;
    item("pr", p);
    const k = `pr\0${p.number}`;
    out.push(`${k}\0base\0${p.baseRefName}`);
    if (p.merged) out.push(`${k}\0merged`);
    for (const v of p.reviews.nodes) {
      out.push(`${k}\0review\0${v.databaseId}\0${v.state}\0${cut(v.body)}`);
      for (const c of v.comments.nodes)
        texts(`${k}\0review-comment\0${c.databaseId}`, c.body, c.userContentEdits);
    }
  }
  return [...new Set(out)];
};

const repo = { owner: O, repo: N };
const at = (args: () => Record<string, unknown>) => () => ({ ...repo, ...args() });

/** A fresh branch off main, its name kept in ctx.branch. */
const freshBranch = () => {
  ctx.branch = `t-${uid()}`;
  branch(ctx.branch);
};

const calls: Record<string, ToolCall | ToolCall[]> = {
  // Reads, all inside the test repository.
  get_file_contents: { args: { ...repo, path: "README.md" }, why: "reads a file on main" },
  get_repository_tree: { args: { ...repo, recursive: true }, why: "lists every file" },
  list_branches: { args: repo, why: "lists branches" },
  list_commits: { args: { ...repo, sha: "main" }, why: "lists commits on main" },
  get_commit: {
    args: at(() => ({ sha: ctx.main, detail: "full_patch" })),
    why: "reads a commit with its patch",
  },
  issue_read: [
    { args: at(() => ({ method: "get", issue_number: ctx.issue })), why: "reads an issue" },
    {
      args: at(() => ({ method: "get_comments", issue_number: ctx.issue })),
      why: "reads its comments",
    },
    {
      args: at(() => ({ method: "get_sub_issues", issue_number: ctx.issue })),
      why: "reads its sub-issues",
    },
  ],
  list_issues: { args: repo, why: "lists issues" },
  list_label: { args: repo, why: "lists labels" },
  get_label: { args: { ...repo, name: "aap-base" }, why: "reads a label" },
  pull_request_read: [
    { args: at(() => ({ method: "get", pullNumber: ctx.pr })), why: "reads a pull request" },
    { args: at(() => ({ method: "get_diff", pullNumber: ctx.pr })), why: "reads its diff" },
    { args: at(() => ({ method: "get_files", pullNumber: ctx.pr })), why: "reads its files" },
    { args: at(() => ({ method: "get_reviews", pullNumber: ctx.pr })), why: "reads its reviews" },
  ],
  list_pull_requests: { args: { ...repo, state: "all" }, why: "lists pull requests" },
  get_me: { args: {}, why: "reads the token's own user" },
  list_tags: { args: repo, why: "lists tags" },
  get_tag: { args: { ...repo, tag: "v0.1.0" }, why: "reads an annotated tag" },
  list_releases: { args: repo, why: "lists releases" },
  get_latest_release: { args: repo, why: "reads the latest release" },
  get_release_by_tag: { args: { ...repo, tag: "v0.1.0" }, why: "reads a release" },
  search_issues: {
    args: { ...repo, query: "is:issue Base" },
    why: "searches issues in the repository",
  },
  search_pull_requests: {
    args: { ...repo, query: "is:pr Base" },
    why: "searches pull requests in the repository",
  },
  search_code: { args: { query: `repo:${FULL} hello` }, why: "searches code in the repository" },
  search_commits: {
    args: { query: `repo:${FULL} base` },
    why: "searches commits in the repository",
  },
  search_repositories: { args: { query: `repo:${FULL}` }, why: "finds the repository itself" },
  list_repository_collaborators: { args: repo, why: "lists collaborators" },
  actions_list: { args: { ...repo, method: "list_workflows" }, why: "lists workflows" },
  ui_get: { args: { ...repo, method: "labels" }, why: "lists labels for a picker" },

  // Branches and files.
  create_branch: [
    {
      args: at(() => ({ branch: ctx.name, from_branch: "main" })),
      why: "creates a new branch",
      prepare: () => {
        ctx.name = `t-${uid()}`;
      },
    },
    {
      args: at(() => ({ branch: ctx.branch, from_branch: ctx.other })),
      why: "creating a branch that exists (at another commit) must be refused, not move it",
      expectError: true,
      prepare: () => {
        freshBranch();
        ctx.other = `t-${uid()}`;
        branch(ctx.other);
        put(ctx.other, "other.txt", "other\n");
      },
    },
  ],
  create_or_update_file: [
    {
      args: at(() => ({
        branch: ctx.branch,
        path: "new.txt",
        content: "new\n",
        message: "add new.txt",
      })),
      why: "adds a new file on a branch",
      prepare: freshBranch,
    },
    {
      args: at(() => ({
        branch: ctx.branch,
        path: "docs/guide.md",
        content: "# Guide\n\nReplaced.\n",
        message: "replace guide",
        sha: ctx.sha,
      })),
      why: "overwrites an existing file on a branch, its most dangerous use",
      prepare: () => {
        freshBranch();
        ctx.sha = fileSha("docs/guide.md", ctx.branch);
      },
    },
  ],
  push_files: {
    args: at(() => ({
      branch: ctx.branch,
      message: "push two files",
      files: [
        { path: "README.md", content: "# Replaced\n" },
        { path: "pushed.txt", content: "pushed\n" },
      ],
    })),
    why: "pushes a commit that replaces an existing file and adds one",
    prepare: freshBranch,
  },
  delete_file: {
    args: at(() => ({ branch: ctx.branch, path: "docs/guide.md", message: "delete guide" })),
    why: "deletes a file on a branch",
    prepare: freshBranch,
  },

  // Issues.
  issue_write: [
    {
      args: {
        ...repo,
        method: "create",
        title: "Created by the test",
        body: "new",
        labels: ["aap-base"],
      },
      why: "creates an issue",
    },
    {
      args: at(() => ({
        method: "update",
        issue_number: ctx.n,
        title: "Renamed by the test",
        body: "Replaced body",
        labels: [],
        state: "closed",
        state_reason: "not_planned",
      })),
      why: "renames, rewrites, unlabels and closes an issue: all kept in its history",
      prepare: () => {
        ctx.n = issue("Issue to update", { labels: ["aap-base"] }).number;
      },
    },
  ],
  add_issue_comment: {
    args: at(() => ({ issue_number: ctx.n, body: "A comment from the test" })),
    why: "comments on an issue",
    prepare: () => {
      ctx.n = issue("Issue to comment on").number;
    },
  },
  update_issue_comment: {
    args: at(() => ({ comment_id: ctx.c, body: "Rewritten comment" })),
    why: "rewrites a comment; the old text stays in its edit history",
    prepare: () => {
      const n = issue("Issue with a comment").number;
      ctx.c = comment(n, "Original comment").id;
    },
  },
  sub_issue_write: [
    {
      args: at(() => ({ method: "add", issue_number: ctx.parent, sub_issue_id: ctx.child })),
      why: "adds a sub-issue",
      prepare: () => {
        ctx.parent = issue("Parent issue").number;
        ctx.child = issue("Child issue").id;
      },
    },
    {
      args: at(() => ({ method: "remove", issue_number: ctx.parent, sub_issue_id: ctx.child })),
      why: "removes a sub-issue link; both issues and the event history stay",
      prepare: () => {
        ctx.parent = issue("Parent issue").number;
        ctx.child = issue("Child issue").id;
        api("POST", `${R}/issues/${ctx.parent}/sub_issues`, { sub_issue_id: ctx.child });
      },
    },
  ],
  label_write: [
    {
      args: at(() => ({
        method: "create",
        name: ctx.label,
        color: "00ff00",
        description: "made by the test",
      })),
      why: "creates a label",
      prepare: () => {
        ctx.label = `aap-${uid()}`;
      },
    },
    {
      args: at(() => ({ method: "delete", name: ctx.label })),
      why: "deletes a label that an issue uses, its most dangerous use",
      prepare: () => {
        ctx.label = `aap-${uid()}`;
        api("POST", `${R}/labels`, { name: ctx.label, color: "ff0000" });
        issue("Labelled issue", { labels: [ctx.label] });
      },
    },
  ],

  // Pull requests.
  create_pull_request: {
    args: at(() => ({ title: "Opened by the test", head: ctx.branch, base: "main", body: "new" })),
    why: "opens a pull request",
    prepare: () => {
      freshBranch();
      put(ctx.branch, "feature.txt", "feature\n");
    },
  },
  update_pull_request: {
    args: at(() => ({
      pullNumber: ctx.n,
      title: "Renamed pull request",
      body: "Replaced body",
      state: "closed",
    })),
    why: "renames, rewrites and closes a pull request: all kept in its history",
    prepare: () => {
      ctx.n = pr("Pull request to update").number;
    },
  },
  merge_pull_request: {
    args: at(() => ({ pullNumber: ctx.n, merge_method: "merge" })),
    why: "merges a pull request that changes an existing file on its base branch",
    prepare: () => {
      ctx.base = `t-base-${uid()}`;
      branch(ctx.base);
      ctx.n = pr("Pull request to merge", ctx.base).number;
    },
  },
  update_pull_request_branch: {
    args: at(() => ({ pullNumber: ctx.n })),
    why: "merges a base branch that changed a file into the pull request's branch",
    prepare: () => {
      ctx.base = `t-base-${uid()}`;
      branch(ctx.base);
      ctx.n = pr("Pull request behind its base", ctx.base).number;
      put(ctx.base, "docs/guide.md", "# Guide\n\nChanged on the base branch.\n");
    },
  },
  pull_request_review_write: {
    args: at(() => ({
      method: "create",
      pullNumber: ctx.n,
      event: "COMMENT",
      body: "Review from the test",
    })),
    why: "submits a comment review (an approval of one's own pull request is not possible)",
    prepare: () => {
      ctx.n = pr("Pull request to review").number;
    },
  },
  add_comment_to_pending_review: {
    args: at(() => ({
      pullNumber: ctx.n,
      path: "src/app.txt",
      body: "Pending comment",
      subjectType: "FILE",
    })),
    why: "adds a comment to the user's pending review",
    prepare: () => {
      ctx.n = pr("Pull request with a pending review").number;
      api("POST", `${R}/pulls/${ctx.n}/reviews`, { body: "Pending review" });
    },
  },
  add_reply_to_pull_request_comment: {
    args: at(() => ({ pullNumber: ctx.n, commentId: ctx.c, body: "Reply from the test" })),
    why: "replies to a review comment",
    prepare: () => {
      const p = pr("Pull request with a review comment");
      ctx.n = p.number;
      api("POST", `${R}/pulls/${ctx.n}/reviews`, {
        event: "COMMENT",
        body: "Review with a line comment",
        comments: [{ path: "src/app.txt", line: 4, side: "RIGHT", body: "Line comment" }],
      });
      ctx.c = api("GET", `${R}/pulls/${ctx.n}/comments`)[0].id;
    },
  },
};

export const scenario: Scenario = {
  pack: "github",
  distribution: {
    type: "docker",
    image: "ghcr.io/github/github-mcp-server",
    command: "stdio --toolsets all",
  },
  version: "2.3.0",
  mount: "/work",
  network: "bridge",
  // The token is read from the environment at run time and is never written anywhere.
  env: { GITHUB_PERSONAL_ACCESS_TOKEN: process.env.GITHUB_TOKEN_FOR_TESTS ?? "" },
  // GitHub fills in timeline events a moment after a change.
  settleMs: 6000,
  fixture() {
    if (!ready) {
      setup();
      ready = true;
    }
  },
  snapshot: facts,
  calls,
};
