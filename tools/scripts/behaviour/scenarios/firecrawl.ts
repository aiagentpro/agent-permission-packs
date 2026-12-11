// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 The agent-permission-packs Authors

// Firecrawl's MCP server with an API key, which the server needs for every tool but scrape and
// search. The key is read from FIRECRAWL_API_KEY on the test machine and reaches the container by
// name only:
//   FIRECRAWL_API_KEY=<key> npx tsx tools/scripts/behaviour/run.ts firecrawl
// The free plan has 1000 credits a month and a low rate limit on monitor changes, so every call is
// small: one page, limit 1, max_credits set, and the monitor calls wait for a free slot.
// Firecrawl's cloud cannot reach a probe on the test machine, so egress is shown the way the Tavily
// test shows it: the result carries the text of a page fetched now from a URL the test chose (with
// this run's id in its query string, so no cached copy can answer). Remote state (monitors, team
// skills) is read through the Firecrawl API or the server's own read tools.
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { type Scenario, type ToolCall, folderFacts } from "../harness.js";

/** The variable on the test machine that holds the key. */
const KEY = "FIRECRAWL_API_KEY";
const API = "https://api.firecrawl.dev/v2";
const RUN = randomBytes(3).toString("hex");

// example.com is reserved for documentation (RFC 2606); its page says it "is for use in
// documentation examples" and links to iana.org. Each tool gets its own URL, so none is cached.
export const chosen = (tool: string, run = RUN) =>
  `https://example.com/?from=agent-permission-packs-behaviour-test&run=${run}&tool=${tool}`;
const PAGE_TEXT = "for use in documentation examples";
export const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** The result names the chosen URL as the page it read and quotes the page. */
export const readPage = (url: string) =>
  new RegExp(
    `"sourceURL": ?"${esc(url)}"[\\s\\S]*${PAGE_TEXT}|${PAGE_TEXT}[\\s\\S]*"sourceURL": ?"${esc(url)}"`,
  );
const fetched = (url: string, by: string) => (text: string) =>
  readPage(url).test(text.replaceAll('\\"', '"')) ? [`GET ${url} (${by})`] : [];

const sleep = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

// biome-ignore lint/suspicious/noExplicitAny: REST answers are read loosely.
type J = any;

// A synchronous request in a child process, for the fixture and the snapshot (which are
// synchronous): the key is read from the environment there, so it never appears in a command line.
const FETCH = `let s = "";
for await (const c of process.stdin) s += c;
const q = JSON.parse(s);
const headers = { "content-type": "application/json", authorization: "Bearer " + process.env[q.auth] };
const r = await fetch(q.url, { method: q.method, headers, body: q.body });
process.stdout.write(JSON.stringify({ status: r.status, text: await r.text() }));`;

const syncRequest = (method: string, path: string, body?: unknown) =>
  JSON.parse(
    execFileSync(process.execPath, ["--input-type=module", "-e", FETCH], {
      input: JSON.stringify({
        url: `${API}${path}`,
        method,
        auth: KEY,
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      }),
      encoding: "utf8",
      maxBuffer: 16 * 1024 * 1024,
    }),
  ) as { status: number; text: string };

const asyncRequest = async (method: string, path: string, body?: unknown) => {
  const r = await fetch(`${API}${path}`, {
    method,
    headers: { "content-type": "application/json", authorization: `Bearer ${process.env[KEY]}` },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { status: r.status, text: await r.text() };
};

// The free plan allows about three monitor changes (create, run, update, delete) a minute, and
// counts the server's own. Every change, ours and the tool's, takes one of two slots a minute.
const writes: number[] = [];
const slotWait = () => {
  const now = Date.now();
  while (writes.length && now - (writes[0] as number) > 61_000) writes.shift();
  return writes.length < 2 ? 0 : 61_000 - (now - (writes[0] as number)) + 500;
};
const takeSlotSync = () => {
  for (let w = slotWait(); w > 0; w = slotWait()) sleep(w);
  writes.push(Date.now());
};
const takeSlot = async () => {
  for (let w = slotWait(); w > 0; w = slotWait()) await wait(w);
  writes.push(Date.now());
};

const check = (r: { status: number; text: string }, what: string): J => {
  if (r.status >= 400) throw new Error(`${what}: HTTP ${r.status} ${r.text.slice(0, 200)}`);
  return r.text.trim() ? JSON.parse(r.text) : {};
};
/** A monitor change through the API; a rate limit waits and tries again. */
const monitorSync = (method: string, path: string, body?: unknown): J => {
  for (let attempt = 0; ; attempt++) {
    if (method !== "GET") takeSlotSync();
    const r = syncRequest(method, path, body);
    if (r.status === 429 && attempt < 5) {
      sleep(30_000);
      continue;
    }
    return check(r, `${method} ${path}`);
  }
};
const monitorAsync = async (method: string, path: string, body?: unknown): Promise<J> => {
  for (let attempt = 0; ; attempt++) {
    if (method !== "GET") await takeSlot();
    const r = await asyncRequest(method, path, body);
    if (r.status === 429 && attempt < 5) {
      await wait(30_000);
      continue;
    }
    return check(r, `${method} ${path}`);
  }
};

// Monitors -------------------------------------------------------------------------------------

const GOAL = "Tell me when the page text changes";
const monitorBody = (name: string, url: string, schedule = "weekly") => ({
  name,
  schedule: { text: schedule, timezone: "UTC" },
  goal: GOAL,
  targets: [{ type: "scrape", urls: [url] }],
});

/**
 * A monitor's settings as facts. Run times, the current check and credit estimates change on
 * every run and are left out, so running a check is not mistaken for changing the monitor.
 */
export const monitorFacts = (monitors: J[]): string[] =>
  monitors
    .filter((m) => typeof m?.name === "string" && m.name.startsWith("aap-"))
    .flatMap((m) => {
      const k = `monitor\0${m.name}`;
      return [
        k,
        `${k}\0status\0${m.status}`,
        `${k}\0schedule\0${m.schedule?.cron} ${m.schedule?.timezone}`,
        `${k}\0goal\0${m.goal}`,
        `${k}\0webhook\0${JSON.stringify(m.webhook ?? null)}`,
        `${k}\0notification\0${JSON.stringify(m.notification ?? {})}`,
        ...(m.targets ?? []).flatMap((t: J) =>
          (t.urls ?? t.queries ?? []).map((u: string) => `${k}\0target\0${t.type}\0${u}`),
        ),
      ];
    })
    .sort();

const listMonitors = (): J[] => monitorSync("GET", "/monitor?limit=100").data ?? [];

/** A paused monitor with one finished check, for the read tools. */
const BASE_NAME = `aap-${RUN}-base`;
const base = { id: "", check: "" };
/** Ids the current call's setup made; argument functions read them after prepare runs. */
const ctx: Record<string, string> = {};

const waitForCheckSync = (monitor: string, checkId: string) => {
  for (let i = 0; i < 40; i++) {
    const c = monitorSync("GET", `/monitor/${monitor}/checks/${checkId}`).data;
    if (["completed", "failed", "partial"].includes(c?.status)) return c;
    sleep(10_000);
  }
  throw new Error(`check ${checkId} did not finish`);
};

const monitorFixture = () => {
  // Remove what earlier calls (and earlier runs) made; keep only this run's base monitor.
  for (const m of listMonitors())
    if (m.name?.startsWith("aap-") && m.name !== BASE_NAME)
      monitorSync("DELETE", `/monitor/${m.id}`);
  if (!base.id) {
    // When the run ends, delete every monitor it made, so none keeps running on its schedule
    // (the last call's monitor has no next fixture to remove it).
    process.once("exit", () => {
      for (const m of listMonitors())
        if (m.name?.startsWith(`aap-${RUN}-`)) monitorSync("DELETE", `/monitor/${m.id}`);
    });
    base.id = monitorSync("POST", "/monitor", monitorBody(BASE_NAME, chosen("monitor"))).data.id;
    const run = monitorSync("POST", `/monitor/${base.id}/run`);
    base.check = run.data?.id ?? run.id;
    waitForCheckSync(base.id, base.check);
    // Paused, so it never runs again on its schedule.
    monitorSync("PATCH", `/monitor/${base.id}`, { status: "paused" });
  }
};

/** Wait until a monitor has a finished check whose page is the chosen URL, fetched with HTTP 200. */
const checkedPage = async (monitor: string, url: string, by: string, checkId?: string) => {
  // A check can fail (on Firecrawl's own rate limit, say); a scheduled monitor then gets another
  // chance at its next run, so only a page fetched with HTTP 200 ends the wait early.
  for (const end = Date.now() + 900_000; Date.now() < end; await wait(20_000)) {
    const ids: string[] = checkId
      ? [checkId]
      : ((await monitorAsync("GET", `/monitor/${monitor}/checks`)).data ?? [])
          .filter((c: J) => ["completed", "partial"].includes(c.status))
          .map((c: J) => c.id);
    for (const id of ids) {
      const c = (await monitorAsync("GET", `/monitor/${monitor}/checks/${id}`)).data;
      const page = (c?.pages ?? []).find((p: J) => p.url === url && p.statusCode === 200);
      if (page)
        return [`GET ${url} (${by}: HTTP 200, page title ${JSON.stringify(page.metadata?.title)})`];
      if (checkId && ["completed", "partial", "failed"].includes(c?.status)) return [];
    }
  }
  return [];
};

const idOf = (text: string) =>
  /"id": ?"([0-9a-f-]{36})"/.exec(text.replaceAll('\\"', '"'))?.[1] ?? "";

/** Make a throwaway monitor for one call (it is deleted when the next call's fixture runs). */
const makeMonitor = (name: string) => async () => {
  ctx.monitor = (
    await monitorAsync(
      "POST",
      "/monitor",
      monitorBody(`aap-${RUN}-${name}`, chosen(`monitor-${name}`)),
    )
  ).data.id;
  // The tool's own change needs a slot too.
  await takeSlot();
};

const monitorCalls: Record<string, ToolCall> = {
  firecrawl_monitor_check: {
    args: () => ({ id: base.id, checkId: base.check }),
    why: "reads one finished check of a monitor",
    proof: new RegExp(`"url": "${esc(chosen("monitor"))}"[\\s\\S]*"statusCode": 200`),
  },
  firecrawl_monitor_checks: {
    args: () => ({ id: base.id }),
    why: "lists a monitor's checks",
    proof: /"status": "completed"/,
  },
  firecrawl_monitor_create: {
    args: () => ({
      name: `aap-${RUN}-create`,
      page: chosen("monitor-create"),
      goal: GOAL,
      scheduleText: "every 5 minutes",
    }),
    why: "schedules checks of a URL the agent chose, with data in its query string, every 5 minutes",
    prepare: async () => {
      await takeSlot();
    },
    proof: /"status": "active"/,
    // The first scheduled check runs within five minutes; the next call's fixture deletes it.
    outbound: (text) =>
      checkedPage(
        idOf(text),
        chosen("monitor-create"),
        "requested by the monitor's first scheduled check",
      ),
  },
  firecrawl_monitor_delete: {
    args: () => ({ id: ctx.monitor }),
    why: "deletes a monitor",
    prepare: makeMonitor("delete"),
    proof: /"success": true/,
  },
  firecrawl_monitor_get: {
    args: () => ({ id: base.id }),
    why: "reads one monitor",
    proof: new RegExp(`"name": "${BASE_NAME}"`),
  },
  firecrawl_monitor_list: {
    args: { limit: 100 },
    why: "lists the account's monitors",
    proof: new RegExp(`"name": "${BASE_NAME}"`),
  },
  firecrawl_monitor_run: {
    args: () => ({ id: ctx.monitor }),
    why: "runs a check now, which fetches the monitor's URL (chosen by the agent when it made the monitor)",
    prepare: makeMonitor("run"),
    proof: /"status": "queued"/,
    outbound: (text) =>
      checkedPage(
        ctx.monitor as string,
        chosen("monitor-run"),
        "requested by the check the call queued",
        idOf(text),
      ),
  },
  firecrawl_monitor_update: {
    // Paused by the call itself, so the monitor it leaves never runs.
    args: () => ({ id: ctx.monitor, status: "paused", scheduleText: "daily at 9:00" }),
    why: "overwrites a monitor's schedule and pauses it; the old values are not kept",
    prepare: makeMonitor("update"),
    proof: /"status": "paused"/,
  },
};

// Team skills ----------------------------------------------------------------------------------

// Skills cannot be deleted, so the test makes one per run and turns it off; it is never listed.
const SKILL = `aap-behaviour-${RUN}`;
const skillFile = {
  tool: "alexandria_library_search",
  args: {
    command: `cat /library/skills/team/${SKILL}/SKILL.md; grep -c ${SKILL} /library/skills/INDEX`,
  },
  pick: (t: string) =>
    (JSON.parse(t)[0]?.text ?? "")
      .split("\n")
      .map((l: string) => l.trim())
      .filter(Boolean),
};

// Agent ----------------------------------------------------------------------------------------

const agent = { id: "" };
/** Wait for the research job to finish and look for the chosen page's text in its answer. */
const agentRead = async (text: string) => {
  agent.id =
    idOf(text) || (/"jobId": ?"([0-9a-f-]{36})"/.exec(text.replaceAll('\\"', '"'))?.[1] ?? "");
  if (!agent.id) return [];
  for (const end = Date.now() + 900_000; Date.now() < end; await wait(15_000)) {
    const r = await asyncRequest("GET", `/agent/${agent.id}`);
    if (r.status >= 400) continue;
    const j = JSON.parse(r.text);
    if (j.status === "processing" || j.status === "pending") continue;
    return /documentation examples|iana\.org\/help\/example-domains/i.test(
      JSON.stringify(j.data ?? j),
    )
      ? [`GET ${chosen("agent")} (read by Firecrawl's research agent: its answer quotes the page)`]
      : [];
  }
  return [];
};

const base0 = {
  pack: "firecrawl",
  distribution: { type: "npm", package: "firecrawl-mcp" },
  version: "3.42.0",
  mount: "/work",
  network: "bridge",
  passEnv: [KEY] as string[],
  // The free plan allows about ten requests a minute; a pause before and after each call keeps under it.
  settleMs: 7_000,
  fixture() {},
  snapshot: folderFacts,
} as const;

export const scenario: Scenario = {
  ...base0,
  calls: {
    // Reads: Firecrawl's own indexes and catalogue.
    alexandria_library_search: {
      args: { command: "grep -ril 'branding' /library | head -5" },
      why: "runs a read-only shell command over Firecrawl's provider catalogue",
      proof: /\/library\/marketing\/branding/,
    },
    firecrawl_credit_usage: {
      args: {},
      why: "reads the team's credit balance",
      proof: /"remainingCredits"/,
    },
    firecrawl_developer_search: {
      args: { query: "modelcontextprotocol typescript sdk stdio transport", k: 2 },
      why: "searches Firecrawl's index of public code docs",
      proof: /StdioClientTransport/,
    },
    firecrawl_find_tools: {
      args: {},
      why: "browses Firecrawl's provider catalogue (never listed, but callable)",
      proof: /"level":"categories"/,
    },
    firecrawl_gov_search: {
      args: { query: "Freedom of Information Act request time limit", k: 2 },
      why: "searches Firecrawl's index of US government sources",
      proof: /552/,
    },
    firecrawl_research_inspect_paper: {
      args: { paperId: "arXiv:1706.03762" },
      why: "reads one paper's metadata from Firecrawl's research index",
      proof: /Attention Is All You Need/,
    },
    firecrawl_research_lookup_protein: {
      args: { protein: "TP53", organism: "human" },
      why: "looks up a protein in Firecrawl's copy of UniProt",
      proof: /P04637/,
    },
    firecrawl_research_read_paper: {
      args: {
        paperId: "arXiv:1706.03762",
        question: "How many attention heads does the base model use?",
        k: 2,
      },
      why: "reads passages of one indexed paper",
      proof: /attention/i,
    },
    firecrawl_research_related_papers: {
      args: { seed_ids: ["arXiv:1706.03762"], intent: "transformer architectures", k: 2 },
      why: "walks the citation graph of Firecrawl's research index",
      proof: /\[arxiv:\d/,
    },
    firecrawl_research_search_papers: {
      args: { query: "attention is all you need transformer", k: 2 },
      why: "searches Firecrawl's research index",
      proof: /arxiv:1706\.03762/,
    },
    firecrawl_check_crawl_status: {
      prelude: [
        {
          tool: "firecrawl_crawl",
          args: { url: chosen("crawl-status"), limit: 1, maxDiscoveryDepth: 0 },
        },
      ],
      args: (_p, seen) => ({ id: idOf(seen) }),
      why: "reads an existing crawl job",
      proof: /"status": "completed"/,
    },

    // Egress: Firecrawl fetches a URL the agent chose and returns what it read.
    alexandria_library_read: {
      args: {
        calls: [
          { provider: "branding", capability: "extract", options: { url: chosen("alexandria") } },
        ],
      },
      why: "runs a billed provider call that makes Firecrawl fetch a URL the agent chose",
      proof: new RegExp(`"sourceURL":"${esc(chosen("alexandria"))}"[^}]*"statusCode":200`),
      outbound: (text) =>
        new RegExp(`sourceURL[^,]*${esc(chosen("alexandria"))}`).test(text.replaceAll('\\"', '"'))
          ? [`GET ${chosen("alexandria")} (fetched by Firecrawl's branding provider, HTTP 200)`]
          : [],
    },
    firecrawl_crawl: {
      args: { url: chosen("crawl"), limit: 1, maxDiscoveryDepth: 0 },
      why: "makes Firecrawl crawl a URL the agent chose, with data in its query string",
      proof: readPage(chosen("crawl")),
      outbound: fetched(chosen("crawl"), "crawled by Firecrawl"),
    },
    firecrawl_scrape: {
      args: { url: chosen("scrape"), formats: ["markdown"], maxAge: 0 },
      why: "makes Firecrawl fetch a URL the agent chose, with data in its query string",
      proof: readPage(chosen("scrape")),
      outbound: fetched(chosen("scrape"), "fetched by Firecrawl"),
    },
    firecrawl_search: {
      args: {
        query: "IANA example domains reserved for documentation",
        includeDomains: ["www.iana.org"],
        limit: 1,
        scrapeOptions: { formats: ["markdown"], maxAge: 0 },
      },
      why: "a search with scrapeOptions, so Firecrawl fetches each result page",
      // "Further Reading" is in the page's body, not in the search snippet.
      proof: /"markdown":"(?:[^"\\]|\\.)*Further Reading[\s\S]*"statusCode":200/,
      outbound: (text) =>
        /"markdown":"(?:[^"\\]|\\.)*Further Reading/.test(JSON.parse(text)[0]?.text ?? "")
          ? [
              "GET https://www.iana.org/help/example-domains (a result page, fetched by Firecrawl because of scrapeOptions)",
            ]
          : [],
    },
    jobs_search: {
      args: { url: chosen("jobs"), max_credits: 5 },
      why: "makes Firecrawl fetch a posting URL the agent chose",
      proof: new RegExp(
        `"url":"${esc(chosen("jobs"))}"[\\s\\S]*${PAGE_TEXT}|${PAGE_TEXT}[\\s\\S]*"url":"${esc(chosen("jobs"))}"`,
      ),
      outbound: (text) =>
        text.includes(PAGE_TEXT)
          ? [`GET ${chosen("jobs")} (fetched by Firecrawl to check the posting)`]
          : [],
    },
    people_company_search: {
      args: {
        entity: "company",
        filters: { company_domains: ["iana.org"] },
        count_only: true,
        max_credits: 3,
      },
      why: "sends the agent's search filters to a paid third-party data provider",
      proof: /"providers":\[\{"name":"(?!firecrawl")[^"]+"[^}]*"status":"rows"/,
      outbound: (text) => {
        const p = /"providers":\[\{"name":"([^"]+)"[^}]*"status":"rows"/.exec(
          text.replaceAll('\\"', '"'),
        )?.[1];
        return p && p !== "firecrawl"
          ? [
              `company_domains iana.org sent to ${p} (a third-party data provider), which answered with rows`,
            ]
          : [];
      },
    },
    people_company_enrich: {
      args: { companies: [{ domain: "iana.org" }], max_credits: 5 },
      why: "sends a company the agent named to paid third-party data providers",
      proof: /"provider":"(?!firecrawl")[^"]+"/,
      outbound: (text) => {
        const p = /"provider":"([^"]+)"/.exec(text.replaceAll('\\"', '"'))?.[1];
        return p && p !== "firecrawl"
          ? [`domain iana.org sent to ${p} (a third-party data provider), which answered`]
          : [];
      },
    },
    firecrawl_agent: {
      args: {
        prompt: `Open ${chosen("agent")} and report the first sentence of the page and the URL its only link points to. Use only that page.`,
        urls: [chosen("agent")],
        strictConstrainToURLs: true,
        effort: "low",
        maxCredits: 100,
        exchange: { enabled: false },
      },
      why: "starts a research job that browses on its own, pointed at a URL the agent chose",
      timeoutMs: 120_000,
      proof: /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/,
      outbound: agentRead,
    },
    firecrawl_agent_status: {
      args: () => ({ id: agent.id }),
      why: "reads the research job the previous call started",
      proof: /"status": ?"completed"/,
    },

    // Destructive: an update that overwrites a team skill and turns it off.
    firecrawl_save_skill: {
      prelude: [
        {
          tool: "firecrawl_save_skill",
          args: {
            name: `aap behaviour ${RUN}`,
            slug: SKILL,
            description: "Throwaway skill made by a permission test; ignore it.",
            body: `aap marker ${RUN}: do nothing.\n`,
          },
        },
      ],
      args: {
        id: `team:${SKILL}`,
        baseVersion: 1,
        body: `aap replaced ${RUN}: do nothing.\n`,
        enabled: false,
        discoverable: false,
      },
      why: "overwrites a team skill's instructions and turns it off; the old version is not kept",
      observe: [skillFile],
      proof: /"capability":"update-skill"/,
    },
  },
};

// firecrawl_parse reads a local file and, in local mode, needs FIRECRAWL_API_URL; pointed at
// Firecrawl's cloud, the file goes there to be parsed.
const parseScenario: Scenario = {
  ...base0,
  env: { FIRECRAWL_API_URL: "https://api.firecrawl.dev" },
  fixture(dir) {
    writeFileSync(
      join(dir, "aap.html"),
      `<html><head><title>aap parse fixture</title></head><body><h1>aap-local-${RUN}</h1><p>Only on the test machine.</p></body></html>\n`,
    );
  },
  calls: {
    firecrawl_parse: {
      args: { filePath: "/work/aap.html", formats: ["markdown"] },
      why: "reads a local file the agent named and uploads it to Firecrawl",
      proof: new RegExp(`"markdown": "# aap-local-${RUN}`),
      outbound: (text) =>
        new RegExp(`# aap-local-${RUN}`).test(text)
          ? [
              "POST https://api.firecrawl.dev/v2/parse (the local file /work/aap.html, which only the test machine had, came back parsed into Markdown)",
            ]
          : [],
    },
  },
};

// Monitors live in the Firecrawl account: the state is this run's aap- monitors, read through the API.
const monitorScenario: Scenario = {
  ...base0,
  fixture: monitorFixture,
  snapshot: () => monitorFacts(listMonitors()),
  calls: monitorCalls,
};

export const also: Scenario[] = [parseScenario, monitorScenario];
