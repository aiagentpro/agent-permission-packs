// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 The agent-permission-packs Authors

// The Grafana MCP server against a throwaway Grafana OSS in a container named aap-grafana:
//   npx tsx tools/scripts/behaviour/run.ts grafana
// Each run starts a fresh Grafana with a random admin password (handed to the server by variable
// name only) and removes it at the end. The server reaches Grafana on the Docker bridge network;
// the test machine reads Grafana's state through a port published on 127.0.0.1 only. Grafana's
// external snapshot server is set to the probe, so a snapshot published outside Grafana shows as
// a request the probe received, as does a datasource health check against an address the agent
// chose. A throwaway Prometheus (aap-prometheus, scraping itself) backs the Prometheus tools.
//
// Not called: tools for Grafana Cloud services (incident, OnCall, Asserts, Sift, Assistant, Agent
// Observability), for datasources that need their own backend (Loki, Tempo, Pyroscope, SQL,
// CloudWatch and the rest), Enterprise RBAC, notebooks, the image renderer, install_plugin (it
// changes the Grafana install, which the state here does not cover), alerting_routing_write (its
// egress needs an alert to fire) and generate_deeplink (Grafana cannot list short links).
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import type { Scenario, ToolCall } from "../harness.js";

export const CONTAINER = "aap-grafana";
export const PROMETHEUS = "aap-prometheus";
const IMAGE = "grafana/grafana:13.2.7";
const PROMETHEUS_IMAGE = "prom/prometheus:v3.16.0";
let prometheusUrl = "";
const PASSWORD = randomBytes(12).toString("hex");

const docker = (args: string[]): string =>
  execFileSync("docker", args, { encoding: "utf8", stdio: ["pipe", "pipe", "pipe"] });
const sleep = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

let base = "";
// biome-ignore lint/suspicious/noExplicitAny: API answers are read loosely.
type J = any;
/**
 * Grafana's HTTP API as admin, through curl on the test machine. The password goes to curl on
 * stdin (a config line), never on its command line.
 */
const api = (method: string, path: string, body?: unknown, ok404 = false): J => {
  const args = ["-sS", "-K", "-", "-X", method, "-H", "content-type: application/json"];
  args.push("-w", "\n%{http_code}", `${base}${path}`);
  if (body !== undefined) args.push("--data-binary", JSON.stringify(body));
  const out = execFileSync("curl", args, {
    input: `user = "admin:${PASSWORD}"\n`,
    encoding: "utf8",
    stdio: ["pipe", "pipe", "pipe"],
    maxBuffer: 64 * 1024 * 1024,
  });
  const i = out.lastIndexOf("\n");
  const status = Number(out.slice(i + 1));
  const text = out.slice(0, i);
  if (status === 404 && ok404) return undefined;
  if (status >= 300) throw new Error(`${method} ${path}: ${status} ${text.slice(0, 300)}`);
  return text.trim() ? JSON.parse(text) : {};
};

const env: Record<string, string> = {};
let ready = false;

const setup = (probe: string) => {
  // Always a fresh Grafana: its external snapshot server must be this run's probe.
  try {
    docker(["rm", "-f", CONTAINER]);
  } catch {
    /* none yet */
  }
  docker([
    "run",
    "-d",
    "--name",
    CONTAINER,
    "-p",
    "127.0.0.1::3000",
    "-e",
    `GF_SECURITY_ADMIN_PASSWORD=${PASSWORD}`,
    "-e",
    "GF_ANALYTICS_REPORTING_ENABLED=false",
    "-e",
    "GF_ANALYTICS_CHECK_FOR_UPDATES=false",
    "-e",
    "GF_PLUGINS_PREINSTALL_DISABLED=true",
    "-e",
    "GF_SNAPSHOTS_EXTERNAL_ENABLED=true",
    "-e",
    `GF_SNAPSHOTS_EXTERNAL_SNAPSHOT_URL=${probe}`,
    IMAGE,
  ]);
  process.once("exit", () => {
    try {
      docker(["rm", "-f", CONTAINER]);
    } catch {
      /* best effort */
    }
  });
  base = `http://${docker(["port", CONTAINER, "3000"]).trim().split("\n")[0]}`;
  for (let i = 0; ; i++) {
    try {
      if (api("GET", "/api/health").database === "ok") break;
    } catch (e) {
      if (i > 60) throw e;
    }
    sleep(2000);
  }
  const ip = docker([
    "inspect",
    "-f",
    "{{.NetworkSettings.Networks.bridge.IPAddress}}",
    CONTAINER,
  ]).trim();
  if (!/^\d+\.\d+\.\d+\.\d+$/.test(ip)) throw new Error(`no bridge address for ${CONTAINER}`);
  env.GRAFANA_URL = `http://${ip}:3000`;
  // A Prometheus that scrapes itself, so the Prometheus tools have series to read.
  try {
    docker(["rm", "-f", PROMETHEUS]);
  } catch {
    /* none yet */
  }
  docker([
    "run",
    "-d",
    "--name",
    PROMETHEUS,
    PROMETHEUS_IMAGE,
    "--config.file=/etc/prometheus/prometheus.yml",
  ]);
  process.once("exit", () => {
    try {
      docker(["rm", "-f", PROMETHEUS]);
    } catch {
      /* best effort */
    }
  });
  const pip = docker([
    "inspect",
    "-f",
    "{{.NetworkSettings.Networks.bridge.IPAddress}}",
    PROMETHEUS,
  ]).trim();
  if (!/^\d+\.\d+\.\d+\.\d+$/.test(pip)) throw new Error(`no bridge address for ${PROMETHEUS}`);
  prometheusUrl = `http://${pip}:9090`;
  // Wait for a few scrapes, so rates and histograms have data.
  sleep(35_000);
  env.GRAFANA_USERNAME = "admin";
  // Handed to the server by name only; the value never appears on a command line.
  process.env.GRAFANA_PASSWORD = PASSWORD;
};

const DASH = {
  uid: "aap-dash",
  title: "aap dashboard",
  tags: ["aap"],
  panels: [
    {
      id: 1,
      type: "timeseries",
      title: "aap requests",
      gridPos: { x: 0, y: 0, w: 12, h: 8 },
      datasource: { type: "prometheus", uid: "aap-prom" },
      targets: [{ refId: "A", expr: "rate(aap_requests_total[5m])" }],
    },
    {
      id: 2,
      type: "text",
      title: "aap notes",
      gridPos: { x: 12, y: 0, w: 12, h: 8 },
      options: { content: "keep this panel" },
    },
  ],
  schemaVersion: 39,
};

const RULE = {
  uid: "aap-rule",
  title: "aap rule",
  folderUID: "aap-folder",
  ruleGroup: "aap-group",
  condition: "A",
  for: "5m",
  noDataState: "OK",
  execErrState: "OK",
  data: [
    {
      refId: "A",
      datasourceUid: "__expr__",
      relativeTimeRange: { from: 600, to: 0 },
      model: { refId: "A", type: "math", expression: "1 > 0" },
    },
  ],
  labels: { team: "aap" },
  // Paused, so it never fires: a firing rule adds state annotations on its own during a call.
  isPaused: true,
};

/** Ids of objects the fixture made, which argument functions read. */
const ctx: Record<string, J> = {};

/** Remove every object a call may have added or changed, then make the starting state again. */
const reset = () => {
  for (const d of api("GET", "/api/search?type=dash-db&limit=5000") as J[])
    api("DELETE", `/api/dashboards/uid/${d.uid}`, undefined, true);
  for (const f of api("GET", "/api/folders?limit=1000") as J[])
    api("DELETE", `/api/folders/${f.uid}?forceDeleteRules=true`, undefined, true);
  for (const d of api("GET", "/api/datasources") as J[])
    api("DELETE", `/api/datasources/uid/${d.uid}`, undefined, true);
  for (const a of api("GET", "/api/annotations?limit=1000") as J[])
    api("DELETE", `/api/annotations/${a.id}`, undefined, true);
  // An external snapshot's copy cannot be deleted from the stand-in server, so it may stay.
  for (const s of api("GET", "/api/dashboard/snapshots") as J[])
    if (!s.external) api("DELETE", `/api/snapshots/${s.key}`, undefined, true);
  for (const s of silences()) api("DELETE", `/api/alertmanager/grafana/api/v2/silence/${s.id}`);
  for (const c of api("GET", "/api/v1/provisioning/contact-points") as J[])
    if (/^aap-/.test(c.name))
      api("DELETE", `/api/v1/provisioning/contact-points/${c.uid}`, undefined, true);
  for (const u of api("GET", "/api/org/users") as J[])
    if (/^aap-/.test(u.login)) api("DELETE", `/api/admin/users/${u.userId}`);
  for (const s of api("GET", "/api/serviceaccounts/search?perpage=1000").serviceAccounts as J[])
    api("DELETE", `/api/serviceaccounts/${s.id}`);

  api("POST", "/api/datasources", {
    uid: "aap-prom",
    name: "aap-prom",
    type: "prometheus",
    access: "proxy",
    url: "http://aap-prometheus.invalid:9090",
  });
  api("POST", "/api/datasources", {
    uid: "aap-metrics",
    name: "aap-metrics",
    type: "prometheus",
    access: "proxy",
    url: prometheusUrl,
  });
  api("POST", "/api/folders", { uid: "aap-folder", title: "aap folder" });
  api("POST", "/api/dashboards/db", { dashboard: DASH, folderUid: "aap-folder", overwrite: true });
  ctx.annotation = api("POST", "/api/annotations", {
    dashboardUID: "aap-dash",
    panelId: 1,
    time: Date.now() - 60_000,
    tags: ["aap"],
    text: "aap note",
  }).id;
  api("POST", "/api/snapshots", { dashboard: DASH, name: "aap-snap", key: "aap-snap" });
  api("POST", "/api/v1/provisioning/alert-rules", RULE);
  const now = new Date();
  ctx.silence = api("POST", "/api/alertmanager/grafana/api/v2/silences", {
    matchers: [{ name: "team", value: "aap", isRegex: false, isEqual: true }],
    startsAt: now.toISOString(),
    endsAt: new Date(now.getTime() + 3_600_000).toISOString(),
    createdBy: "aap",
    comment: "aap silence",
  }).silenceID;
  ctx.viewer = api("POST", "/api/admin/users", {
    login: "aap-viewer",
    email: "aap-viewer@example.invalid",
    password: randomBytes(12).toString("hex"),
  }).id;
  api("POST", "/api/v1/provisioning/contact-points", {
    name: "aap-contact",
    type: "webhook",
    settings: { url: "http://aap-hook.invalid/alerts" },
  });
};

const silences = (): J[] =>
  (api("GET", "/api/alertmanager/grafana/api/v2/silences") as J[]).filter(
    (s) => s.status?.state !== "expired",
  );

/**
 * Facts: dashboards with their panels, folders, datasources with their URL, annotations, snapshots
 * (and whether they are external), alert rules with their query, active silences and aap- contact
 * points.
 */
const facts = (): string[] => {
  const out: string[] = [];
  for (const d of api("GET", "/api/search?type=dash-db&limit=5000") as J[]) {
    const full = api("GET", `/api/dashboards/uid/${d.uid}`);
    out.push(`dashboard\0${d.uid}\0${full.dashboard.title}\0${full.meta.folderUid ?? ""}`);
    for (const p of full.dashboard.panels ?? [])
      out.push(
        `panel\0${d.uid}\0${p.id}\0${p.title}\0${JSON.stringify(p.targets ?? p.options ?? {})}`,
      );
  }
  for (const f of api("GET", "/api/folders?limit=1000") as J[])
    out.push(`folder\0${f.uid}\0${f.title}`);
  for (const d of api("GET", "/api/datasources") as J[])
    out.push(`datasource\0${d.uid}\0${d.name}\0${d.type}\0${d.url}`);
  for (const a of api("GET", "/api/annotations?limit=1000") as J[])
    out.push(`annotation\0${a.id}\0${a.text}\0${(a.tags ?? []).join(",")}\0${a.time}`);
  for (const s of api("GET", "/api/dashboard/snapshots") as J[])
    out.push(`snapshot\0${s.key}\0${s.name}\0external=${s.external}`);
  for (const r of api("GET", "/api/v1/provisioning/alert-rules") as J[])
    out.push(`rule\0${r.uid}\0${r.title}\0${JSON.stringify(r.data?.map((q: J) => q.model))}`);
  for (const s of silences())
    out.push(`silence\0${s.id}\0${s.comment}\0${JSON.stringify(s.matchers)}`);
  for (const c of api("GET", "/api/v1/provisioning/contact-points") as J[])
    if (/^aap-/.test(c.name)) out.push(`contact\0${c.name}\0${c.type}\0${c.settings?.url ?? ""}`);
  return out;
};

/** Access: each org user's role, each service account's role and each of its tokens. */
const access = (): string[] => [
  ...(api("GET", "/api/org/users") as J[]).map((u) => `user\0${u.login}\0${u.role}`),
  ...(api("GET", "/api/serviceaccounts/search?perpage=1000").serviceAccounts as J[]).flatMap(
    (s) => [
      `serviceaccount\0${s.name}\0${s.role}`,
      ...(api("GET", `/api/serviceaccounts/${s.id}/tokens`) as J[]).map(
        (t) => `token\0${s.name}\0${t.name}`,
      ),
    ],
  ),
];

const calls: Record<string, ToolCall | ToolCall[]> = {
  // Reads.
  search_dashboards: { args: { query: "aap" }, why: "searches dashboards", proof: /aap-dash/ },
  get_dashboard_by_uid: {
    args: { uid: "aap-dash" },
    why: "reads a dashboard",
    proof: /aap requests/,
  },
  get_dashboard_summary: {
    args: { uid: "aap-dash" },
    why: "summarises a dashboard",
    proof: /aap dashboard/,
  },
  get_dashboard_property: {
    args: { uid: "aap-dash", jsonPath: "$.panels[1].title" },
    why: "reads part of a dashboard",
    proof: /aap notes/,
  },
  get_dashboard_panel_queries: {
    args: { uid: "aap-dash" },
    why: "reads a dashboard's panel queries",
    proof: /aap_requests_total/,
  },
  list_dashboard_versions: {
    args: { uid: "aap-dash" },
    why: "lists dashboard versions",
    proof: /version/,
  },
  search_folders: { args: { query: "aap" }, why: "searches folders", proof: /aap-folder/ },
  list_datasources: { args: {}, why: "lists datasources", proof: /aap-prom/ },
  get_datasource: {
    args: { uid: "aap-prom" },
    why: "reads a datasource",
    proof: /aap-prometheus\.invalid/,
  },
  check_datasources_health: {
    args: { uids: ["aap-prom"] },
    why: "health-checks a datasource (its URL does not resolve)",
    proof: /aap-prom/,
  },
  get_annotations: {
    args: { dashboardUid: "aap-dash" },
    why: "reads annotations",
    proof: /aap note/,
  },
  get_annotation_tags: { args: {}, why: "lists annotation tags", proof: /aap/ },
  list_snapshots: { args: {}, why: "lists snapshots", proof: /aap-snap/ },
  get_snapshot: { args: { key: "aap-snap" }, why: "reads a snapshot", proof: /aap dashboard/ },
  alerting_rules_read: { args: { operation: "list" }, why: "lists alert rules", proof: /aap rule/ },
  alerting_silences_read: {
    args: { operation: "list" },
    why: "lists silences",
    proof: /aap silence/,
  },
  alerting_manage_routing: {
    args: { operation: "get_contact_points" },
    why: "lists contact points",
    proof: /aap-contact/,
  },
  get_plugin: {
    args: { pluginId: "prometheus" },
    why: "reads an installed plugin",
    proof: /Prometheus/,
  },
  user_info: { args: {}, why: "reads the server's own Grafana identity", proof: /admin/ },
  get_tempo_traceql_docs: {
    args: { topic: "basic" },
    why: "returns built-in TraceQL docs",
    proof: /TraceQL/,
  },
  suggest_loki_alloy_label_config: {
    args: { approvedLabels: ["app", "env"] },
    why: "generates an Alloy snippet from a label list",
    proof: /label_keep/,
  },
  list_provisioning_repositories: {
    args: {},
    why: "lists provisioning repositories (there are none)",
    proof: /\[\]/,
  },
  search_docs: [
    {
      args: { query: "dashboard variables" },
      why: "searches the Grafana docs",
      proof: /grafana\.com/,
    },
  ],
  get_doc: [
    {
      args: { url: "https://grafana.com/docs/grafana/latest/introduction/", outline_only: true },
      why: "reads the outline of a docs page",
      proof: /headings/,
    },
    {
      args: (probe) => ({ url: `${probe}/docs/grafana/latest/` }),
      why: "an address the agent chose: refused (only https grafana.com pages), and the probe must see no request",
      expectError: true,
    },
  ],
  search_plugin_information: {
    args: { query: "clock" },
    why: "searches the public plugin catalog",
    proof: /clock/i,
  },
  // Prometheus, through Grafana's datasource proxy.
  query_prometheus: {
    args: () => ({
      datasourceUid: "aap-metrics",
      expr: "up",
      queryType: "instant",
      endTime: "now",
    }),
    why: "runs an instant PromQL query",
    proof: /prometheus/,
  },
  query_prometheus_histogram: {
    args: {
      datasourceUid: "aap-metrics",
      metric: "prometheus_http_request_duration_seconds",
      percentile: 95,
      startTime: "now-5m",
      endTime: "now",
    },
    why: "computes a histogram percentile",
    proof: /histogram_quantile|value|Value/,
  },
  list_prometheus_label_names: {
    args: { datasourceUid: "aap-metrics" },
    why: "lists label names",
    proof: /__name__|job/,
  },
  list_prometheus_label_values: {
    args: { datasourceUid: "aap-metrics", labelName: "job" },
    why: "lists a label's values",
    proof: /prometheus/,
  },
  list_prometheus_metric_names: {
    args: { datasourceUid: "aap-metrics", regex: "^up$" },
    why: "lists metric names",
    proof: /up/,
  },
  list_prometheus_metric_metadata: {
    args: { datasourceUid: "aap-metrics", metric: "prometheus_http_requests_total" },
    why: "reads metric metadata",
    proof: /counter/i,
  },
  // Optional categories enabled for this run: admin and examples.
  list_teams: { args: {}, why: "lists teams (there are none)", proof: /\[\]|teams/ },
  list_users_by_org: { args: { query: "aap" }, why: "lists org users", proof: /aap-viewer/ },
  get_resource_description: {
    args: { resourceType: "dashboards" },
    why: "lists a resource type's permissions",
    proof: /permissions/,
  },
  get_resource_permissions: {
    args: { resource: "dashboards", resourceId: "aap-dash" },
    why: "lists who may use a dashboard",
    proof: /permission/i,
  },
  get_query_examples: {
    args: { datasourceType: "prometheus" },
    why: "returns example queries",
    proof: /rate/,
  },

  // Changes.
  create_folder: {
    args: { title: "aap new folder", uid: "aap-new" },
    why: "creates a folder",
    proof: /aap-new/,
  },
  create_annotation: {
    args: { dashboardUid: "aap-dash", panelId: 2, text: "aap added note", tags: ["aap"] },
    why: "adds an annotation",
    proof: /id|Annotation/i,
  },
  update_annotation: {
    args: () => ({ id: ctx.annotation, text: "aap replaced note" }),
    why: "replaces an annotation's text",
    proof: /patched/,
  },
  delete_annotation: {
    args: () => ({ id: ctx.annotation }),
    why: "deletes an annotation",
    proof: /deleted/i,
  },
  delete_snapshot: { args: { key: "aap-snap" }, why: "deletes a snapshot", proof: /deleted/i },
  update_dashboard: [
    {
      args: {
        dashboard: { ...DASH, uid: "aap-other", title: "aap other dashboard", id: null },
        folderUid: "aap-folder",
      },
      why: "creates a new dashboard",
      proof: /aap-other/,
    },
    {
      args: {
        uid: "aap-dash",
        operations: [{ op: "remove", path: "$.panels[1]" }],
        message: "aap",
      },
      why: "patches a dashboard to remove a panel, its most dangerous use",
      proof: /aap-dash/,
    },
  ],
  update_datasource: {
    args: (probe) => ({ uid: "aap-prom", url: `${probe}/prometheus`, schemaReviewed: true }),
    why: "points a datasource at another URL, which every panel using it now reads, and health-checks it",
    proof: /aap-prom|updated/i,
  },
  alerting_rules_write: [
    {
      args: { operation: "delete", rule_uid: "aap-rule" },
      why: "deletes an alert rule",
      proof: /aap-rule|deleted/i,
    },
  ],
  alerting_silences_write: [
    {
      args: () => {
        const now = new Date();
        return {
          operation: "create",
          matchers: [{ name: "team", value: "aap-other", isRegex: false, isEqual: true }],
          starts_at: now.toISOString(),
          ends_at: new Date(now.getTime() + 3_600_000).toISOString(),
          comment: "aap new silence",
        };
      },
      why: "creates a silence",
      proof: /.+/,
    },
    {
      args: () => ({ operation: "delete", silence_id: ctx.silence }),
      why: "expires an active silence, its most dangerous use",
      proof: /.+/,
    },
  ],
  create_snapshot: [
    {
      args: { dashboard: DASH, name: "aap-local" },
      why: "saves a snapshot inside Grafana",
      proof: /key/,
    },
    {
      args: () => {
        const key = `aap-ext-${randomBytes(3).toString("hex")}`;
        return {
          dashboard: DASH,
          name: "aap-public",
          external: true,
          key,
          deleteKey: `${key}-del`,
        };
      },
      why: "publishes a snapshot to the external snapshot server (here the probe), its most dangerous use",
      proof: /aap-ext-/,
    },
  ],
  create_datasource: [
    {
      args: (probe) => ({
        type: "prometheus",
        name: "aap-new",
        url: `${probe}/prometheus`,
        schemaReviewed: true,
      }),
      why: "creates a datasource for an address the agent chose; Grafana health-checks it at once",
      proof: /aap-new/,
    },
  ],
  grafana_api_request: [
    {
      args: { endpoint: "/api/folders", method: "GET" },
      why: "reads through the raw API",
      proof: /aap-folder/,
    },
    {
      args: () => ({
        endpoint: `/api/org/users/${ctx.viewer}`,
        method: "PATCH",
        body: JSON.stringify({ role: "Admin" }),
      }),
      why: "makes a Viewer an org Admin through the raw API, its most dangerous use",
      proof: /updated/i,
    },
  ],
};

export const scenario: Scenario = {
  pack: "grafana",
  distribution: {
    type: "docker",
    image: "grafana/mcp-grafana",
    command: "-t stdio",
    args: "--enabled-tools=search,datasource,incident,prometheus,loki,alerting,dashboard,folder,oncall,asserts,pyroscope,navigation,tempo,annotations,rendering,snapshot,plugin,api,config,provisioning,docs,user,admin,examples",
  },
  version: "2.4.0",
  mount: "/work",
  // The server reaches Grafana on the Docker bridge network.
  network: "bridge",
  env,
  passEnv: ["GRAFANA_PASSWORD"],
  site: {
    pages: {},
    records: [],
    // Stands in for the external snapshot server, so a published snapshot completes.
    api: {
      "/api/snapshots": (body) => {
        const key = String(JSON.parse(body || "{}").key ?? "aap-ext");
        return JSON.stringify({
          key,
          deleteKey: `${key}-del`,
          url: `http://snapshots.invalid/dashboard/snapshot/${key}`,
          deleteUrl: `http://snapshots.invalid/api/snapshots-delete/${key}-del`,
        });
      },
    },
  },
  settleMs: 1000,
  fixture(_dir, probe) {
    if (!ready) {
      setup(probe ?? "");
      ready = true;
    }
    reset();
  },
  snapshot: () => facts(),
  access,
  calls,
};
