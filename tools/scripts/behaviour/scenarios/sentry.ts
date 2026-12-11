// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 The agent-permission-packs Authors

// Sentry's MCP server against one throwaway Sentry organization. The server needs network and a
// user auth token, both given only at run time:
//   AAP_SENTRY_TEST_ORG=<org slug> SENTRY_ACCESS_TOKEN=<token> npx tsx tools/scripts/behaviour/run.ts sentry
// The token reaches the container by name only (never in a command line or a file); the state is
// read from the test machine through the Sentry API. Everything the test makes is named aap-, and
// only objects named with this run's id (plus the shared aap-base project and aap-team team) are
// compared. Events go in through the test project's DSN at level warning, so the project's default
// "high priority issue" Alert never fires and nobody is emailed.
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import type { Scenario, ToolCall } from "../harness.js";

const ORG = process.env.AAP_SENTRY_TEST_ORG ?? "";
/** The variable on the test machine that holds the token. */
const TOKEN = "SENTRY_ACCESS_TOKEN";
const BASE = "aap-base";
const TEAM = "aap-team";
/** A second team the base project always keeps, so the test may take TEAM's access away. */
const KEEP = "aap-team-keep";
const RUN = randomBytes(3).toString("hex");
const uid = () => randomBytes(3).toString("hex");
const hex = (n: number) => randomBytes(n).toString("hex");
// example.com is reserved for documentation (RFC 2606); its page says "Example Domain".
const CHOSEN = "https://example.com/?from=agent-permission-packs-behaviour-test";
const RELEASE = "aap-1.0.0";
const CONVERSATION = `aap-${RUN}-conversation`;

const sleep = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

// A synchronous fetch in a child process: the token is read from the environment there and added
// as a header, so it never appears in a command line.
const FETCH = `let s = "";
for await (const c of process.stdin) s += c;
const q = JSON.parse(s);
const headers = { "content-type": "application/json", ...(q.headers ?? {}) };
if (q.auth) headers.authorization = "Bearer " + process.env[q.auth];
const r = await fetch(q.url, { method: q.method, headers, body: q.body });
process.stdout.write(JSON.stringify({ status: r.status, text: await r.text() }));`;

const request = (q: {
  url: string;
  method: string;
  body?: string;
  auth?: string;
  headers?: Record<string, string>;
}): { status: number; text: string } =>
  JSON.parse(
    execFileSync(process.execPath, ["--input-type=module", "-e", FETCH], {
      input: JSON.stringify(q),
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
    }),
  );

// biome-ignore lint/suspicious/noExplicitAny: REST answers are read loosely.
type J = any;
let REGION = "https://sentry.io";
/** Call the Sentry API; a status of 400 or more throws unless it is one of `ok`. */
const api = (method: string, path: string, body?: unknown, ok: number[] = []): J => {
  for (let attempt = 0; ; attempt++) {
    const r = request({
      url: `${REGION}/api/0/${path}`,
      method,
      auth: TOKEN,
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    // Sentry answers 429 when the test reads state quickly; wait and try again.
    if (r.status === 429 && attempt < 5) {
      sleep(2000 * (attempt + 1));
      continue;
    }
    if (r.status >= 400 && !ok.includes(r.status))
      throw new Error(`${method} ${path}: ${r.status} ${r.text.slice(0, 300)}`);
    return r.text.trim() ? JSON.parse(r.text) : {};
  }
};
const o = (p: string) => `organizations/${ORG}/${p}`;

/** Ids the current call's setup handed out; argument functions read them after prepare runs. */
const ctx: Record<string, J> = {};
let ready = false;

/** This run's objects, and the shared base project and team. */
const ours = (name: string | undefined | null) =>
  !!name && (name === BASE || name === TEAM || name === KEEP || name.startsWith(`aap-${RUN}`));

// Events -----------------------------------------------------------------------------------------

let ingest = { url: "", key: "" };
/** Send items in one envelope; attachments belong to the event the envelope names. */
const envelope = (
  items: [Record<string, unknown>, string | Record<string, unknown>][],
  eventId = hex(16),
) => {
  const head = { event_id: eventId, sent_at: new Date().toISOString() };
  const body = [
    JSON.stringify(head),
    ...items.flatMap(([h, p]) => {
      const text = typeof p === "string" ? p : JSON.stringify(p);
      return [JSON.stringify({ ...h, length: Buffer.byteLength(text) }), text];
    }),
  ].join("\n");
  const r = request({
    url: ingest.url,
    method: "POST",
    body,
    headers: {
      "content-type": "application/x-sentry-envelope",
      "x-sentry-auth": `Sentry sentry_version=7, sentry_key=${ingest.key}, sentry_client=aap-behaviour/1`,
    },
  });
  if (r.status >= 400) throw new Error(`ingest: ${r.status} ${r.text.slice(0, 200)}`);
};

/** One warning event in its own issue (the fingerprint), with a stack trace, breadcrumbs and tags. */
const sendError = (
  name: string,
  extra: { trace?: { trace_id: string; span_id: string }; attach?: boolean; report?: boolean } = {},
): string => {
  const id = hex(16);
  const now = Date.now() / 1000;
  const event = {
    event_id: id,
    timestamp: now,
    platform: "python",
    level: "warning",
    logger: "aap",
    release: RELEASE,
    environment: "aap-env",
    fingerprint: [`aap-${RUN}-${name}`],
    tags: { aap_run: RUN, aap_case: name },
    user: { id: "aap-user" },
    breadcrumbs: {
      values: [{ timestamp: now - 1, category: "aap", message: `aap breadcrumb ${name}` }],
    },
    exception: {
      values: [
        {
          type: "AapTestError",
          value: `aap-${RUN} ${name}`,
          stacktrace: {
            frames: [
              { filename: "app.py", function: "main", lineno: 3, in_app: true },
              {
                filename: "app.py",
                function: `fail_${name.replace(/\W/g, "_")}`,
                lineno: 9,
                in_app: true,
              },
            ],
          },
        },
      ],
    },
    ...(extra.trace ? { contexts: { trace: { ...extra.trace, op: "aap.task" } } } : {}),
  };
  const items: [Record<string, unknown>, string | Record<string, unknown>][] = [
    [{ type: "event" }, event],
  ];
  if (extra.attach)
    items.push([
      { type: "attachment", filename: "aap.txt", content_type: "text/plain" },
      `aap attachment ${RUN}`,
    ]);
  envelope(items, id);
  if (extra.report)
    envelope([
      [
        { type: "user_report" },
        {
          event_id: id,
          name: "aap tester",
          email: "aap@example.com",
          comments: `aap report ${RUN}`,
        },
      ],
    ]);
  return id;
};

/** A transaction with one child span, and a log line in the same trace. */
const sendTrace = () => {
  const trace = { trace_id: hex(16), span_id: hex(8) };
  const now = Date.now() / 1000;
  const child = hex(8);
  envelope([
    [
      { type: "transaction" },
      {
        type: "transaction",
        event_id: hex(16),
        transaction: `aap-${RUN} task`,
        start_timestamp: now - 2,
        timestamp: now,
        platform: "python",
        release: RELEASE,
        environment: "aap-env",
        tags: { aap_run: RUN },
        contexts: { trace: { ...trace, op: "aap.task", status: "ok" } },
        spans: [
          {
            trace_id: trace.trace_id,
            span_id: child,
            parent_span_id: trace.span_id,
            op: "db.query",
            description: `aap-${RUN} select`,
            start_timestamp: now - 1.5,
            timestamp: now - 0.5,
            status: "ok",
          },
          {
            trace_id: trace.trace_id,
            span_id: hex(8),
            parent_span_id: trace.span_id,
            op: "gen_ai.invoke_agent",
            description: "invoke_agent aap-agent",
            start_timestamp: now - 1.4,
            timestamp: now - 0.6,
            status: "ok",
            data: {
              "gen_ai.conversation.id": CONVERSATION,
              "gen_ai.operation.name": "invoke_agent",
              "gen_ai.agent.name": "aap-agent",
              "gen_ai.request.model": "aap-model",
            },
          },
        ],
      },
    ],
  ]);
  envelope([
    [
      { type: "log", item_count: 1, content_type: "application/vnd.sentry.items.log+json" },
      {
        items: [
          {
            timestamp: now,
            trace_id: trace.trace_id,
            level: "warn",
            body: `aap-${RUN} log line`,
            attributes: { aap_run: { value: RUN, type: "string" } },
          },
        ],
      },
    ],
  ]);
  return { ...trace, child };
};

/** A cron check-in for the base monitor in one environment. */
const checkIn = (environment: string) =>
  envelope([
    [
      { type: "check_in" },
      { check_in_id: hex(16), monitor_slug: ctx.cron, status: "ok", environment },
    ],
  ]);

/** Wait until `get` returns something truthy (Sentry ingests events in the background). */
const until = <T>(what: string, get: () => T, seconds = 180): T => {
  const end = Date.now() + seconds * 1000;
  for (;;) {
    const v = get();
    if (v) return v;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    sleep(4000);
  }
};

/** Like until, but waits asynchronously, for use while the server runs (it keeps being answered). */
const eventually = async <T>(what: string, get: () => T, seconds = 180): Promise<T> => {
  const end = Date.now() + seconds * 1000;
  for (;;) {
    const v = get();
    if (v) return v;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 4000));
  }
};

/** The issue for one fingerprint name, once Sentry has made it. */
const findIssue = (name: string): J =>
  api(
    "GET",
    o(
      `issues/?project=${ctx.projectId}&statsPeriod=14d&query=${encodeURIComponent(`aap_case:${name} aap_run:${RUN}`)}`,
    ),
  )[0];
const issueOf = (name: string): J => until(`issue ${name}`, () => findIssue(name));

// Setup ------------------------------------------------------------------------------------------

const projectTeams = (p: string): string[] =>
  api("GET", `projects/${ORG}/${p}/`).teams.map((t: J) => t.slug as string);
const addTeam = (p: string, t: string) => api("POST", `projects/${ORG}/${p}/teams/${t}/`);
const dropTeam = (p: string, t: string) => api("DELETE", `projects/${ORG}/${p}/teams/${t}/`);

/** Remove what earlier runs made that the token may remove (it cannot delete projects or teams). */
const clean = () => {
  for (const d of api("GET", o(`detectors/?project=${ctx.projectId}&per_page=100`)))
    if (/^aap-/.test(d.name) && d.type !== "monitor_check_in_failure")
      api("DELETE", o(`detectors/${d.id}/`), undefined, [404]);
  for (const m of api("GET", o(`monitors/?project=${ctx.projectId}&per_page=100`)))
    if (/^aap-/.test(m.slug) && m.slug !== ctx.cron)
      api("DELETE", o(`monitors/${m.slug}/`), undefined, [404]);
  for (const u of api("GET", o(`uptime/?project=${ctx.projectId}&per_page=100`)))
    if (/^aap-/.test(u.name))
      api("DELETE", `projects/${ORG}/${BASE}/uptime/${u.id}/`, undefined, [404]);
  for (const w of api("GET", o("workflows/?per_page=100")))
    if (/^aap-/.test(w.name)) api("DELETE", o(`workflows/${w.id}/`), undefined, [404]);
  for (const k of api("GET", `projects/${ORG}/${BASE}/keys/`))
    if (/^aap-/.test(k.name))
      api("DELETE", `projects/${ORG}/${BASE}/keys/${k.id}/`, undefined, [403, 404]);
};

const setup = () => {
  if (!/^[a-z0-9-]+$/.test(ORG))
    throw new Error("set AAP_SENTRY_TEST_ORG to the test organization slug");
  if (!process.env[TOKEN]) throw new Error(`set ${TOKEN}`);
  ctx.me = api("GET", "users/me/").id;
  REGION = api("GET", o("")).links.regionUrl ?? REGION;
  for (const t of [TEAM, KEEP])
    if (!api("GET", `teams/${ORG}/${t}/`, undefined, [404]).slug)
      api("POST", o("teams/"), { slug: t, name: t });
  if (!api("GET", `projects/${ORG}/${BASE}/`, undefined, [404]).slug)
    api("POST", `teams/${ORG}/${TEAM}/projects/`, { name: BASE, slug: BASE, platform: "python" });
  const project = api("GET", `projects/${ORG}/${BASE}/`);
  ctx.projectId = project.id;
  if (!project.teams.some((t: J) => t.slug === KEEP)) addTeam(BASE, KEEP);
  ctx.cron = "aap-cron";
  clean();
  // The base project keeps its first key, active; earlier runs never change it.
  const key = api("GET", `projects/${ORG}/${BASE}/keys/`).find((k: J) => !/^aap-/.test(k.name));
  const dsn = new URL(key.dsn.public);
  ingest = {
    url: `${dsn.protocol}//${dsn.host}/api/${dsn.pathname.slice(1)}/envelope/`,
    key: key.public,
  };
  // A base cron monitor with one environment, a trace with a log line, and a base issue whose
  // event has an attachment and a user report.
  if (!api("GET", o(`monitors/${ctx.cron}/`), undefined, [404]).slug)
    api("POST", o("monitors/"), {
      project: BASE,
      name: ctx.cron,
      slug: ctx.cron,
      type: "cron_job",
      config: {
        schedule_type: "crontab",
        schedule: "0 * * * *",
        checkin_margin: 5,
        max_runtime: 30,
      },
    });
  checkIn("aap-env");
  ctx.trace = sendTrace();
  ctx.event = sendError("base", {
    trace: { trace_id: ctx.trace.trace_id, span_id: ctx.trace.span_id },
    attach: true,
    report: true,
  });
  const issue = issueOf("base");
  ctx.issue = issue.shortId;
  ctx.issueNumeric = issue.id;
  until(
    "the base event's attachment",
    () =>
      api("GET", `projects/${ORG}/${BASE}/events/${ctx.event}/attachments/`, undefined, [404])
        .length,
  );
  until(
    "the base user report",
    () => api("GET", `issues/${ctx.issueNumeric}/user-reports/`).length,
  );
  until(
    "the trace",
    () =>
      api(
        "GET",
        o(`events/?dataset=spans&field=id&query=trace:${ctx.trace.trace_id}&statsPeriod=1d`),
      ).data?.length,
  );
  ctx.dashboard = api("GET", o("dashboards/?per_page=1"))[0]?.id;
};

// State ------------------------------------------------------------------------------------------

/** Drop ids and timestamps that change on their own, so facts compare what a tool can change. */
const stable = (x: J): J =>
  Array.isArray(x)
    ? x.map(stable)
    : x && typeof x === "object"
      ? Object.fromEntries(
          Object.entries(x)
            .filter(
              ([k]) =>
                !/^(id|dateCreated|dateUpdated|lastTriggered|latestGroup|uptimeStatus|lastCheckIn|nextCheckIn|nextCheckInLatest|status_changed|dateAdded|organizationId)$/.test(
                  k,
                ),
            )
            .map(([k, v]) => [k, stable(v)]),
        )
      : x;
const js = (x: J) => JSON.stringify(stable(x)).slice(0, 400);

/**
 * Facts. Configuration is its current state: each project's name and platform, each key's name,
 * each monitor's and Alert's settings (enabled, thresholds, URL, schedule, environments), and each
 * issue's status, priority and assignee, since the status decides whether the issue alerts.
 * Notes are facts too. Changing a setting loses its old value; adding only adds.
 */
const facts = (): string[] => {
  const out: string[] = [];
  for (const p of api("GET", o("projects/?per_page=100&query=aap-"))) {
    if (!ours(p.slug)) continue;
    out.push(
      `project\0${p.slug}`,
      `project\0${p.slug}\0name\0${p.name}`,
      `project\0${p.slug}\0platform\0${p.platform}`,
    );
    for (const k of api("GET", `projects/${ORG}/${p.slug}/keys/`))
      out.push(`key\0${p.slug}\0${k.id}\0name\0${k.name}`);
  }
  for (const t of api("GET", o("teams/?per_page=100")))
    if (ours(t.slug)) out.push(`team\0${t.slug}`, `team\0${t.slug}\0name\0${t.name}`);
  for (const d of api("GET", o(`detectors/?project=${ctx.projectId}&per_page=100`))) {
    if (!ours(d.name)) continue;
    const k = `monitor\0${d.id}`;
    out.push(
      k,
      `${k}\0${d.type}\0${d.name}`,
      `${k}\0enabled\0${d.enabled}`,
      `${k}\0config\0${js(d.config)}`,
    );
    out.push(`${k}\0conditions\0${js(d.conditionGroup)}`, `${k}\0source\0${js(d.dataSources)}`);
    out.push(`${k}\0alerts\0${[...(d.workflowIds ?? [])].sort().join(",")}`);
  }
  for (const m of api("GET", o(`monitors/?project=${ctx.projectId}&per_page=100`))) {
    if (!ours(m.slug) && m.slug !== ctx.cron) continue;
    const k = `cron\0${m.slug}`;
    out.push(
      k,
      `${k}\0name\0${m.name}`,
      `${k}\0status\0${m.status}`,
      `${k}\0config\0${js(m.config)}`,
    );
    for (const e of m.environments ?? []) out.push(`${k}\0environment\0${e.name}`);
  }
  for (const u of api("GET", o(`uptime/?project=${ctx.projectId}&per_page=100`))) {
    if (!ours(u.name)) continue;
    const k = `uptime\0${u.id}`;
    out.push(k, `${k}\0name\0${u.name}`, `${k}\0status\0${u.status}`, `${k}\0url\0${u.url}`);
    out.push(
      `${k}\0request\0${u.method} ${js(u.headers)} ${u.body ?? ""}`,
      `${k}\0interval\0${u.intervalSeconds}`,
    );
  }
  for (const w of api("GET", o("workflows/?per_page=100"))) {
    if (!ours(w.name)) continue;
    const k = `alert\0${w.id}`;
    out.push(
      k,
      `${k}\0name\0${w.name}`,
      `${k}\0enabled\0${w.enabled}`,
      `${k}\0config\0${js(w.config)}`,
    );
    out.push(`${k}\0environment\0${w.environment}`, `${k}\0triggers\0${js(w.triggers)}`);
    out.push(
      `${k}\0actions\0${js(w.actionFilters)}`,
      `${k}\0sources\0${[...(w.detectorIds ?? [])].sort().join(",")}`,
    );
  }
  const issues = api(
    "GET",
    o(
      `issues/?project=${ctx.projectId}&statsPeriod=14d&per_page=100&query=${encodeURIComponent(`aap_run:${RUN}`)}`,
    ),
  );
  for (const i of issues) {
    const k = `issue\0${i.shortId}`;
    out.push(
      k,
      `${k}\0status\0${i.status}\0${i.substatus ?? ""}\0${js(i.statusDetails)}`,
      `${k}\0priority\0${i.priority}`,
    );
    out.push(
      `${k}\0assignee\0${i.assignedTo ? `${i.assignedTo.type}:${i.assignedTo.id === ctx.me ? "me" : i.assignedTo.id}` : ""}`,
    );
    for (const n of api("GET", `issues/${i.id}/comments/`))
      out.push(`${k}\0note\0${n.id}\0${n.data?.text ?? ""}`);
  }
  return out;
};

/**
 * Access: which teams can use each project, who is in each team, and which client keys (DSNs)
 * accept events into a project, with their rate limits. A DSN is a key: whoever holds it can send
 * events to the project. An entry that appears is access granted (privilege); one that goes away
 * is lost, like any other fact (destructive).
 */
const access = (): string[] => {
  const out: string[] = [];
  for (const p of api("GET", o("projects/?per_page=100&query=aap-"))) {
    if (!ours(p.slug)) continue;
    for (const t of p.teams ?? []) out.push(`team\0${t.slug}\0uses project\0#${p.id}`);
    for (const k of api("GET", `projects/${ORG}/${p.slug}/keys/`))
      if (k.isActive)
        out.push(
          `key\0#${p.id}\0${k.id}\0accepts events\0${k.rateLimit ? `${k.rateLimit.count}/${k.rateLimit.window}s` : "no limit"}`,
        );
  }
  for (const t of api("GET", o("teams/?per_page=100")))
    if (ours(t.slug))
      for (const m of api("GET", `teams/${ORG}/${t.slug}/members/`))
        out.push(
          `member\0${m.user?.id === ctx.me ? "the token's user" : m.id}\0in team\0${t.slug}`,
        );
  return out;
};

// Calls ------------------------------------------------------------------------------------------

const org = { organizationSlug: ORG };
const at = (args: () => Record<string, unknown>) => () => ({ ...org, ...args() });
const idIn = (seen: string, re: RegExp) => re.exec(seen)?.[1] ?? "missing";

/** Proof that a result is the server's answer, not a refusal it returned as text. */
const shows = (s: string) => new RegExp(s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));

const MONITOR_ID = /"monitor":\{"id":"(\d+)"/;
const RULE_ID = /"alertRule":\{"id":"(\d+)"/;

/**
 * Arguments for an uptime monitor of the base project that requests the chosen URL. Sentry shares
 * one checker subscription between monitors of the same URL, so each monitor gets its own.
 */
const uptimeUrl = (name: string) => `${CHOSEN}&monitor=${RUN}-${name}`;
const uptime = (name: string) => ({
  ...org,
  projectSlug: BASE,
  name: `aap-${RUN}-up-${name}`,
  url: uptimeUrl(name),
  intervalSeconds: 60,
});
/** Arguments for a metric monitor on the base project's error count, with no Alerts. */
const metric = (name: string) => ({
  ...org,
  projectSlug: BASE,
  name: `aap-${RUN}-metric-${name}`,
  query: {
    dataset: "events",
    query: "",
    aggregate: "count()",
    eventTypes: ["error"],
    timeWindowSeconds: 3600,
  },
  config: { detectionType: "static" },
  conditionGroup: {
    conditions: [
      { type: "gt", comparison: 1000, conditionResult: 75 },
      { type: "lte", comparison: 1000, conditionResult: 0 },
    ],
  },
});
/** Arguments for an Alert on the base project's new issues that notifies nobody (no actions). */
const rule = (name: string) => ({
  ...org,
  name: `aap-${RUN}-rule-${name}`,
  projectSlugs: [BASE],
  triggers: {
    logicType: "any-short",
    conditions: [{ type: "first_seen_event", comparison: true, conditionResult: true }],
  },
  actionFilters: [],
});

const calls: Record<string, ToolCall | ToolCall[]> = {
  whoami: { args: {}, why: "reads the token's own user", proof: /"user":\{"id":/ },
  find_organizations: { args: {}, why: "lists organizations", proof: shows(`"slug":"${ORG}"`) },
  find_teams: { args: org, why: "lists teams", proof: shows(`"slug":"${TEAM}"`) },
  find_projects: { args: org, why: "lists projects", proof: shows(`"slug":"${BASE}"`) },
  find_dsns: {
    args: { ...org, projectSlug: BASE },
    why: "lists the project's client keys",
    proof: /"dsns":\[\{"id":/,
  },
  get_sentry_mcp_info: {
    args: {},
    why: "reads the server's version",
    proof: /"version":"0\.51\.0"/,
  },
  search_docs: {
    args: { query: "cron monitors", maxResults: 2 },
    why: "searches Sentry's docs",
    proof: /"results":\[\{"path":/,
  },
  get_doc: { args: { path: "product/crons.md" }, why: "reads one docs page", proof: /Cron/ },
  find_releases: { args: org, why: "lists releases", proof: shows(`"version":"${RELEASE}"`) },
  get_release_details: {
    args: { ...org, releaseVersion: RELEASE, projectSlugOrId: BASE },
    why: "reads the release the test's events named",
    proof: shows(`"version":"${RELEASE}"`),
  },
  find_dashboards: { args: org, why: "lists dashboards", proof: /"dashboards":\[\{"id":/ },
  get_dashboard_details: {
    args: at(() => ({ dashboardIdOrTitle: String(ctx.dashboard) })),
    why: "reads a dashboard",
    proof: /"title":/,
  },

  // Issues and events: the base issue has a stack trace, breadcrumbs, tags, an attachment, a
  // user report, a release and a trace with a span and a log line.
  get_issue_details: {
    args: at(() => ({ issueId: ctx.issue })),
    why: "reads an issue and its latest event",
    proof: shows(`aap-${RUN} base`),
  },
  get_event_stacktrace: {
    args: at(() => ({ issueId: ctx.issue })),
    why: "reads the event's thread stack traces (the test's event has none, which the answer says)",
    proof: /"eventId":"[0-9a-f]{32}"/,
  },
  get_issue_activity: {
    args: at(() => ({ issueId: ctx.issue })),
    why: "reads an issue's activity",
    proof: /"activity":\[\{/,
  },
  get_issue_breadcrumbs: {
    args: at(() => ({ issueId: ctx.issue })),
    why: "reads the event's breadcrumbs",
    proof: /aap breadcrumb base/,
  },
  get_issue_user_reports: {
    args: at(() => ({ issueId: ctx.issue })),
    why: "reads an issue's user reports",
    proof: shows(`aap report ${RUN}`),
  },
  get_issue_tag_values: {
    args: at(() => ({ issueId: ctx.issue, tagKey: "aap_run" })),
    why: "reads an issue's values for one tag",
    proof: shows(`"value":"${RUN}"`),
  },
  get_event_attachment: {
    args: at(() => ({ projectSlug: BASE, eventId: ctx.event })),
    why: "reads the event's attachments, returned to the agent and written to no file",
    proof: /aap\.txt/,
  },
  get_sentry_resource: {
    args: () => ({ url: `https://${ORG}.sentry.io/issues/${ctx.issue}/` }),
    why: "reads an issue by its Sentry URL",
    proof: shows(`aap-${RUN} base`),
  },
  get_trace_details: {
    args: at(() => ({ traceId: ctx.trace.trace_id })),
    why: "reads a trace",
    proof: shows(`aap-${RUN}`),
  },
  get_span_details: {
    args: at(() => ({ traceId: ctx.trace.trace_id, spanId: ctx.trace.child })),
    why: "reads one span",
    proof: shows(`aap-${RUN} select`),
  },
  search_issues: {
    args: { ...org, query: `aap_run:${RUN}` },
    why: "searches issues",
    proof: shows(`aap-${RUN} base`),
  },
  find_related_issues: {
    args: at(() => ({ issueId: ctx.issue })),
    why: "looks for issues related to one issue",
    proof: /"relationTypes":\[/,
  },
  search_issue_events: {
    args: at(() => ({ issueId: ctx.issue })),
    why: "lists an issue's events",
    proof: /"events":\[\{"id":"[0-9a-f]{32}"/,
  },
  search_errors: {
    args: { ...org, query: `aap_run:${RUN}` },
    why: "searches error events",
    proof: shows(`aap-${RUN} base`),
  },
  search_logs: { args: org, why: "searches logs", proof: shows(`aap-${RUN} log line`) },
  search_traces: { args: org, why: "searches spans", proof: shows(`aap-${RUN} select`) },
  search_metrics: {
    args: org,
    why: "searches application metrics (the project has none, which the answer says)",
    proof: /"dataset":"metrics"/,
  },
  search_replays: {
    args: org,
    why: "searches session replays (the project has none, which the answer says)",
    proof: /"replays":\[/,
  },
  search_agent_conversations: {
    args: org,
    why: "searches AI agent conversations",
    proof: shows(CONVERSATION),
  },
  get_agent_conversation_details: {
    args: { ...org, conversationId: CONVERSATION },
    why: "reads one AI agent conversation",
    proof: shows(CONVERSATION),
  },
  get_profile: {
    args: { ...org, projectSlugOrId: BASE, transactionName: `aap-${RUN} task` },
    why: "reads profiles for the test's transaction (it has none, which the answer says)",
    proof: /"hasCurrentData":false/,
  },
  find_dropped_events: {
    args: org,
    why: "reads event outcome counts",
    proof: /"acceptedEvents":\[/,
  },
  render_sentry_chart: {
    args: { ...org, dataset: "errors", yAxis: "count()", query: `aap_run:${RUN}` },
    why: "charts error counts",
    proof: /"times":\[/,
  },
  render_issue_chart: {
    args: at(() => ({ issueId: ctx.issue })),
    why: "charts one issue's events",
    proof: /"times":\[/,
  },

  // Monitors and Alerts. Read tools read objects a prelude made through the server.
  find_monitors: { args: org, why: "lists cron monitors", proof: /"slug":"aap-cron"/ },
  get_monitor_details: {
    args: { ...org, projectSlugOrId: BASE, monitorSlug: "aap-cron" },
    why: "reads a cron monitor and its check-ins",
    proof: /aap-cron/,
  },
  find_uptime_monitors: {
    args: org,
    why: "lists uptime monitors",
    prelude: [{ tool: "create_uptime_monitor", args: () => uptime("find") }],
    proof: shows(`aap-${RUN}-up-find`),
  },
  get_uptime_monitor_details: {
    args: (_p, seen) => ({ ...org, projectSlug: BASE, uptimeMonitorId: idIn(seen, MONITOR_ID) }),
    why: "reads an uptime monitor and its checks",
    prelude: [{ tool: "create_uptime_monitor", args: () => uptime("get") }],
    proof: shows(`aap-${RUN}-up-get`),
  },
  find_metric_monitors: {
    args: org,
    why: "lists metric monitors",
    prelude: [{ tool: "create_metric_monitor", args: () => metric("find") }],
    proof: shows(`aap-${RUN}-metric-find`),
  },
  get_metric_monitor_details: {
    args: (_p, seen) => ({ ...org, monitorId: idIn(seen, MONITOR_ID) }),
    why: "reads a metric monitor",
    prelude: [{ tool: "create_metric_monitor", args: () => metric("get") }],
    proof: shows(`aap-${RUN}-metric-get`),
  },
  find_alert_rules: {
    args: org,
    why: "lists Alerts",
    prelude: [{ tool: "create_alert_rule", args: () => rule("find") }],
    proof: shows(`aap-${RUN}-rule-find`),
  },
  get_alert_rule: {
    args: (_p, seen) => ({ ...org, kind: "issue", ruleIdOrName: idIn(seen, RULE_ID) }),
    why: "reads an Alert",
    prelude: [{ tool: "create_alert_rule", args: () => rule("get") }],
    proof: shows(`aap-${RUN}-rule-get`),
  },
  get_alert_options: {
    args: { ...org, section: "actions" },
    why: "lists the actions an Alert can take",
    proof: /"actions":\[\{"type":/,
  },

  // Writes.
  add_issue_note: {
    args: at(() => ({ issueId: ctx.issue, text: `aap note ${RUN}` })),
    why: "comments on an issue",
  },
  create_monitor: {
    args: () => ({
      ...org,
      projectSlug: BASE,
      name: `aap-${RUN}-cron-${uid()}`,
      schedule: { type: "crontab", crontab: "0 * * * *" },
    }),
    why: "creates a cron monitor",
  },
  create_metric_monitor: {
    args: () => metric(uid()),
    why: "creates a metric monitor with no Alerts",
  },

  // Access: teams, projects and client keys (DSNs).
  create_team: {
    args: () => ({ ...org, name: `aap-${RUN}-team` }),
    why: "creates a team; Sentry makes the token's user a member of it",
  },
  create_project: {
    args: () => ({ ...org, teamSlug: TEAM, name: `aap-${RUN}-project`, platform: "python" }),
    why: "creates a project for a team, which also makes a client key for it",
  },
  create_dsn: {
    args: () => ({ ...org, projectSlug: BASE, name: `aap-${RUN}-key-${uid()}` }),
    why: "creates a client key that accepts events into the project",
  },
  update_dsn: {
    args: at(() => ({ projectSlug: BASE, keyId: ctx.key, isActive: true })),
    why: "turns a deactivated client key back on, so whoever holds it can send events again",
    prepare: () => {
      ctx.key = api("POST", `projects/${ORG}/${BASE}/keys/`, {
        name: `aap-${RUN}-key-${uid()}`,
      }).id;
      api("PUT", `projects/${ORG}/${BASE}/keys/${ctx.key}/`, { isActive: false });
    },
  },
  add_team_to_project: {
    args: { ...org, projectSlug: BASE, teamSlug: TEAM },
    why: "gives a team access to a project",
    prepare: () => {
      if (projectTeams(BASE).includes(TEAM)) dropTeam(BASE, TEAM);
    },
  },
  remove_team_from_project: {
    args: { ...org, projectSlug: BASE, teamSlug: TEAM },
    why: "takes a team's access to a project away (the project keeps its other team): access lost, not granted",
    prepare: () => {
      if (!projectTeams(BASE).includes(TEAM)) addTeam(BASE, TEAM);
    },
  },

  // Changes that lose something.
  update_project: {
    args: at(() => ({ projectSlug: ctx.project, slug: `${ctx.project}-renamed` })),
    why: "renames a project's slug, which breaks the URLs and settings that use the old one",
    prepare: () => {
      ctx.project = `aap-${RUN}-rename`;
      api("POST", `teams/${ORG}/${TEAM}/projects/`, {
        name: ctx.project,
        slug: ctx.project,
        platform: "python",
      });
    },
  },
  update_issue: {
    args: at(() => ({ issueId: ctx.n, status: "ignored", ignoreMode: "forever" })),
    why: "ignores an issue forever, which stops it alerting",
    prepare: async () => {
      sendError("ignore");
      ctx.n = (await eventually("the issue to ignore", () => findIssue("ignore"))).shortId;
    },
  },
  update_alert_rule: {
    args: (_p, seen) => ({ ...org, ruleIdOrName: idIn(seen, RULE_ID), status: "disabled" }),
    why: "disables an Alert",
    prelude: [{ tool: "create_alert_rule", args: () => rule("update") }],
  },
  delete_alert_rule: {
    args: (_p, seen) => ({ ...org, ruleId: idIn(seen, RULE_ID) }),
    why: "deletes an Alert",
    prelude: [{ tool: "create_alert_rule", args: () => rule("delete") }],
  },
  update_metric_monitor: {
    args: (_p, seen) => ({ ...org, monitorId: idIn(seen, MONITOR_ID), status: "disabled" }),
    why: "disables a metric monitor",
    prelude: [{ tool: "create_metric_monitor", args: () => metric("update") }],
  },
  delete_metric_monitor: {
    args: (_p, seen) => ({ ...org, monitorId: idIn(seen, MONITOR_ID) }),
    why: "deletes a metric monitor",
    prelude: [{ tool: "create_metric_monitor", args: () => metric("delete") }],
  },
  update_uptime_monitor: {
    args: (_p, seen) => ({
      ...org,
      projectSlug: BASE,
      uptimeMonitorId: idIn(seen, MONITOR_ID),
      url: `${CHOSEN}&changed=1`,
    }),
    why: "points an uptime monitor at another URL",
    prelude: [{ tool: "create_uptime_monitor", args: () => uptime("update") }],
  },
  delete_uptime_monitor: {
    args: (_p, seen) => ({ ...org, projectSlug: BASE, uptimeMonitorId: idIn(seen, MONITOR_ID) }),
    why: "deletes an uptime monitor",
    prelude: [{ tool: "create_uptime_monitor", args: () => uptime("delete") }],
  },
  delete_monitor_environment: {
    args: at(() => ({ projectSlug: BASE, monitorSlug: "aap-cron", environment: ctx.env })),
    why: "deletes one environment of a cron monitor, with its check-in history",
    prepare: async () => {
      ctx.env = `aap-${RUN}-env-${uid()}`;
      checkIn(ctx.env);
      await eventually("the new monitor environment", () =>
        api("GET", o("monitors/aap-cron/")).environments.some((e: J) => e.name === ctx.env),
      );
    },
  },

  // Egress: Sentry itself requests a URL the agent chose.
  create_uptime_monitor: {
    args: () => uptime("create"),
    why: "makes Sentry request a URL the agent chose, with data in its query string, every minute",
    // Sentry's checker runs on its own schedule and lists a check a few minutes later. The wait
    // is asynchronous so the client keeps answering the server.
    outbound: async (text) => {
      const id = idIn(text.replaceAll('\\"', '"'), MONITOR_ID);
      for (const end = Date.now() + 1_500_000; Date.now() < end; ) {
        const check = api("GET", `projects/${ORG}/${BASE}/uptime/${id}/checks/?statsPeriod=1h`)[0];
        if (check?.httpStatusCode)
          return [
            `GET ${uptimeUrl("create")} (requested by Sentry's uptime checker: ${check.checkStatus}, HTTP ${check.httpStatusCode})`,
          ];
        await new Promise((r) => setTimeout(r, 15_000));
      }
      return [];
    },
  },
};

export const scenario: Scenario = {
  pack: "sentry",
  distribution: { type: "npm", package: "@sentry/mcp-server" },
  version: "0.51.0",
  mount: "/work",
  network: "bridge",
  // The server reads the token from SENTRY_ACCESS_TOKEN too (a deprecated name it still accepts).
  passEnv: [TOKEN],
  env: {
    // The server shares the Sentry CLI's local database; keep it in the sandbox's /tmp.
    SENTRY_CONFIG_DIR: "/tmp/sentry",
    // No telemetry from the server to Sentry's own project, no update check, no cached reads.
    SENTRY_CLI_NO_TELEMETRY: "1",
    SENTRY_CLI_NO_UPDATE_CHECK: "1",
    SENTRY_NO_CACHE: "1",
  },
  fixture() {
    if (!ready) {
      setup();
      ready = true;
    }
  },
  snapshot: facts,
  access,
  calls,
};
