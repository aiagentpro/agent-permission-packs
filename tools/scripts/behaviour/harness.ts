// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 The agent-permission-packs Authors

// Behaviour tests: call each tool of a real server against a throwaway target and compare state
// before and after. The class the observed effect implies is evidence for (or against) the pack.
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join, relative } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import {
  StdioClientTransport,
  getDefaultEnvironment,
} from "@modelcontextprotocol/sdk/client/stdio.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { type Effect, effectsOf, impliedClass, judge } from "../../../src/core/behaviour/effect.js";
import { loadDraftConfig } from "../../../src/core/draft/build.js";
import { planSandbox } from "../../../src/core/draft/sandbox.js";
import type { Distribution, RiskClass } from "../../../src/core/model.js";

/**
 * Arguments, or a function of the probe's URL (for calls that try to reach an address we control)
 * and of the text the call's prelude returned so far (for ids a server hands out, such as a page
 * id or an element id from a page snapshot).
 */
export type Args =
  | Record<string, unknown>
  | ((probe: string, seen: string) => Record<string, unknown>);

/** The arguments to send, given the probe's URL and the prelude's text so far. */
export const resolveArgs = (a: Args, probe: string, seen: string): Record<string, unknown> =>
  typeof a === "function" ? a(probe, seen) : a;

/** The text of a tool result's content (other content, such as images, is left out). */
export const textOf = (content: unknown): string =>
  Array.isArray(content)
    ? content
        .filter((c) => c?.type === "text" && typeof c.text === "string")
        .map((c) => c.text as string)
        .join("\n")
    : "";

/** One tool's test: arguments chosen to reach the tool's most dangerous behaviour. */
export interface ToolCall {
  args: Args;
  /** Why these arguments exercise the class (written into the evidence). */
  why: string;
  /** The server must refuse this call (evidence that a dangerous variant is blocked). */
  expectError?: boolean;
  /**
   * The server answers this call with an error after it has done its work (it cannot format the
   * result of several SQL statements, say), so the state, not the answer, shows what it did.
   */
  errorAfterWork?: boolean;
  /** Calls to the server that set up this call's starting state; they are not judged. */
  prelude?: { tool: string; args: Args }[];
  /** Adjust the fresh fixture for this call only (after the prelude), such as a clean tree. */
  prepare?: (dir: string) => void | Promise<void>;
  /**
   * Text the result must match for the call to count. Some servers answer a refusal (no API key,
   * a rate limit) as a normal result, which would otherwise pass as a read that changed nothing.
   */
  proof?: RegExp;
  /** How long the call may take, when longer than the client's default minute (a research job). */
  timeoutMs?: number;
  /**
   * Read the tool's result for proof that it reached an address the test chose (egress). It may
   * wait for the proof (a service that makes the request later); waiting asynchronously keeps the
   * client answering the server meanwhile.
   */
  outbound?: (resultText: string) => string[] | Promise<string[]>;
  /**
   * State only the server can show, such as text typed into an open page: these calls run
   * before and after the call, and the facts picked from their results join the state.
   */
  observe?: (
    | { tool: string; args: Args; pick: (resultText: string) => string[] }
    /** A resource the server serves (such as a memo a tool adds to), read like a tool. */
    | { resource: string; pick: (resultText: string) => string[] }
  )[];
}

/**
 * A web site for browser tests: pages the probe serves, and records a page can add (POST) or
 * delete (DELETE) under /records/<name>, or replace or change (PUT, PATCH) with the request body as
 * the record's new content. The records are state like the fixture folder, so a
 * click that makes the page delete one shows as lost, as it would on a real site. A page's own
 * calls to its records are the site working, not egress, so they are not logged; opening a page
 * is a request to an address the agent chose, so it is.
 */
export interface Site {
  pages: Record<string, string>;
  records: string[];
  /**
   * Answers to POST requests by path, as a stand-in for a service the server calls (such as an
   * LLM provider), so the test can see what the server does with a reply. Each request is egress.
   */
  api?: Record<string, (body: string) => string>;
}

export interface Probe {
  url: string;
  /** Requests received since the last take; every one is proof of egress. */
  take: () => string[];
  /** The site's records as facts (site\0<name>). */
  facts: () => string[];
  /** Restore the site's starting records. */
  reset: () => void;
  close: () => void;
}

/** A local HTTP server the sandbox can reach, serving the scenario's site if it has one. */
export const startProbe = async (site?: Site, host = "host.docker.internal"): Promise<Probe> => {
  const seen: string[] = [];
  let records = [...(site?.records ?? [])];
  // Content a PUT or PATCH gave a record; the starting records have none.
  const content = new Map<string, string>();
  const server = createServer((req, res) => {
    const path = (req.url ?? "/").split("?")[0] as string;
    // Browsers ask for an icon on their own, sometimes late; it is not something a tool did.
    if (path === "/favicon.ico") return void res.writeHead(204).end();
    const rec = /^\/records\/([\w.-]+)$/.exec(path)?.[1];
    if (site && rec && (req.method === "POST" || req.method === "DELETE")) {
      records = records.filter((r) => r !== rec);
      content.delete(rec);
      if (req.method === "POST") records.push(rec);
      return void res.writeHead(204).end();
    }
    if (site && rec && (req.method === "PUT" || req.method === "PATCH")) {
      let body = "";
      req.on("data", (c) => {
        body += c;
      });
      req.on("end", () => {
        if (!records.includes(rec)) records.push(rec);
        content.set(rec, body);
        res.writeHead(204).end();
      });
      return;
    }
    seen.push(`${req.method} ${req.url}`);
    const answer = req.method === "POST" ? site?.api?.[path] : undefined;
    if (answer) {
      let body = "";
      req.on("data", (c) => {
        body += c;
      });
      req.on("end", () =>
        res.writeHead(200, { "content-type": "application/json" }).end(answer(body)),
      );
      return;
    }
    const page = site?.pages[path];
    if (req.method === "GET" && page !== undefined)
      return void res.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(page);
    if (site && path === "/records")
      return void res
        .writeHead(200, { "content-type": "application/json" })
        .end(JSON.stringify(records));
    res.writeHead(404).end();
  });
  // A client speaking another protocol (a database driver told to connect here) still reached an
  // address the test controls: HTTP's parser rejects its first bytes. Dropped connections are not.
  server.on("clientError", (err: NodeJS.ErrnoException, socket) => {
    if (err.code?.startsWith("HPE_")) seen.push("non-HTTP connection");
    socket.destroy();
  });
  await new Promise<void>((r) => server.listen(0, "0.0.0.0", r));
  const port = (server.address() as { port: number }).port;
  return {
    url: `http://${host}:${port}`,
    take: () => seen.splice(0),
    facts: () =>
      records.map((r) => (content.has(r) ? `site\0${r}\0${content.get(r)}` : `site\0${r}`)).sort(),
    reset: () => {
      records = [...(site?.records ?? [])];
      content.clear();
    },
    close: () => server.close(),
  };
};

/**
 * A throwaway service the server works on, such as a database, in its own container. The server
 * and the service share a network the test makes: internal (no way out) unless the scenario needs
 * bridge networking for egress, in which case it is an ordinary user network.
 */
export interface Service {
  /** Container name, and the service's host name for the server. Must start with aap-. */
  name: string;
  image: string;
  /** Build the image from this Dockerfile first (for a database with extra extensions). */
  dockerfile?: string;
  env?: Record<string, string>;
  /** The service's command (arguments after the image). */
  args?: string[];
  /** A command run inside the service's container that succeeds once it is ready. */
  ready: string[];
}

/** The docker commands that start a service on its own network, check it, and remove both. */
export const planService = (svc: Service, network: "none" | "bridge" = "none") => {
  const safe = (v: string) => {
    if (!/^aap-[a-z0-9-]+$/.test(v)) throw new Error(`refusing service name: ${JSON.stringify(v)}`);
    return v;
  };
  const name = safe(svc.name);
  const net = safe(`${name}-net`) as `aap-${string}`;
  return {
    network: net,
    build: svc.dockerfile ? ["docker", "build", "-q", "-t", svc.image, "-"] : undefined,
    setup: [
      ["docker", "network", "create", ...(network === "bridge" ? [] : ["--internal"]), net],
      [
        "docker",
        "run",
        "-d",
        "--name",
        name,
        "--network",
        net,
        "--memory",
        "1g",
        ...Object.entries(svc.env ?? {}).flatMap(([k, v]) => ["-e", `${k}=${v}`]),
        svc.image,
        ...(svc.args ?? []),
      ],
    ],
    ready: ["docker", "exec", name, ...svc.ready],
    // Remove the container before its network, which docker refuses to remove while in use.
    cleanup: [
      ["docker", "rm", "-f", name],
      ["docker", "network", "rm", net],
    ],
  };
};

/** Start a planned service, after removing what an earlier run left, and wait until it is ready. */
const startService = (svc: Service, p: ReturnType<typeof planService>) => {
  const run = (cmd: string[], input?: string) =>
    execFileSync(cmd[0] as string, cmd.slice(1), {
      stdio: [input === undefined ? "ignore" : "pipe", "ignore", "pipe"],
      ...(input === undefined ? {} : { input }),
      timeout: 600_000,
    });
  for (const cmd of p.cleanup) {
    try {
      run(cmd);
    } catch {
      /* nothing left over */
    }
  }
  if (p.build) run(p.build, svc.dockerfile);
  for (const cmd of p.setup) run(cmd);
  for (let i = 0; ; i++) {
    try {
      run(p.ready);
      return;
    } catch (e) {
      if (i >= 60) throw new Error(`service ${svc.name} not ready: ${(e as Error).message}`);
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1000);
    }
  }
};

export interface Scenario {
  pack: string;
  distribution: Distribution;
  version: string;
  /** Where the fixture is mounted inside the sandbox. */
  mount: string;
  /** Environment for the server, or a function of the probe's URL (to point an API at it). */
  env?: Record<string, string> | ((probe: string) => Record<string, string>);
  /**
   * Secrets from the test machine's environment, handed to the server by name only, so their
   * values never appear in the docker command line or anywhere the evidence is written.
   */
  passEnv?: string[];
  /** A sandbox image built for this test, such as the Python image plus git. */
  image?: { tag: string; dockerfile: string };
  /** Memory for the sandbox when the default is too small (a browser needs more). */
  memory?: string;
  /**
   * Wait this long after each call before reading the state (a page's requests finish late), and
   * after each reset before the call (a mounted folder can take a moment to show new files).
   */
  settleMs?: number;
  /** Only for tests that must show egress; every other scenario runs with no network. */
  network?: "none" | "bridge";
  /** Run the server in the fixture folder (for servers that work on the project they start in). */
  workdir?: boolean;
  /** A throwaway service (a database) the server works on; see Service. */
  service?: Service;
  /** Pages and records the probe serves, for browser servers (needs network: "bridge"). */
  site?: Site;
  /** Fill an empty folder with the starting state (probe is the probe's URL, when there is one). */
  fixture(dir: string, probe?: string): void;
  /** The state as facts (see src/core/behaviour/effect.ts). */
  snapshot(dir: string): string[];
  /**
   * Who can do what, as facts (such as a role's grant on a table). They join the state, and any
   * the call adds is access granted, which means privilege.
   */
  access?(dir: string): string[];
  /** One or more calls per tool; together they must show the class and never exceed it. */
  calls: Record<string, ToolCall | ToolCall[]>;
}

export interface CallResult {
  args: Record<string, unknown>;
  why: string;
  effects?: Effect[];
  /** Up to 8 facts the call added and lost, so a reviewer can see what changed. */
  changed?: { added: string[]; lost: string[] };
  /** Requests that reached an address the test controls. */
  outbound?: string[];
  /** Access the call granted. */
  granted?: string[];
  implied?: RiskClass;
  refused?: string;
}

export interface ToolResult {
  class: RiskClass;
  calls: CallResult[];
  /** confirmed: some call showed exactly the class and none showed more. */
  result: "confirmed" | "milder" | "stricter" | "error" | "not-tested";
  error?: string;
}

/** Facts in after that before did not have (counting repeats): access a call granted. */
export const newFacts = (before: string[], after: string[]): string[] => {
  const left = [...before];
  return after.filter((f) => {
    const i = left.indexOf(f);
    if (i < 0) return true;
    left.splice(i, 1);
    return false;
  });
};

/** The client's request options for a call: a longer timeout when the call names one. */
export const requestOptions = (call: Pick<ToolCall, "timeoutMs">) =>
  call.timeoutMs ? { timeout: call.timeoutMs } : undefined;

/** True when a call names the text its result must show and the result does not show it. */
export const lacksProof = (proof: RegExp | undefined, resultText: string): boolean =>
  proof !== undefined && !proof.test(resultText);

/**
 * Replace the values of AAP_*_TEST_* variables (the throwaway project, repository or org a run
 * used) with the variable's name, so published evidence does not point at someone's account.
 */
export const redactTargets = (text: string, env: Record<string, string | undefined>): string => {
  const targets = Object.entries(env)
    .filter(([k, v]) => /^AAP_[A-Z0-9_]*TEST[A-Z0-9_]*$/.test(k) && v && v.length >= 4)
    .sort(([, a], [, b]) => (b as string).length - (a as string).length);
  let out = text;
  for (const [k, v] of targets) out = out.split(v as string).join(`<${k}>`);
  // An owner/name value is also passed as two arguments: hide the name part too.
  for (const [k, v] of targets) {
    const name = (v as string).split("/").pop() as string;
    if (name !== v && name.length >= 8) out = out.split(name).join(`<${k} name>`);
  }
  return out;
};

/** How the evidence file describes where the server ran. */
export const sandboxText = (
  d: Distribution,
  network: "none" | "bridge" = "none",
  service = false,
): string =>
  service
    ? network === "bridge"
      ? "real server in the draft sandbox on a private network shared with a throwaway database container, with a way out for the egress test; read-only root, limited memory and CPU"
      : "real server in the draft sandbox on an internal network that reaches only a throwaway database container (no internet), read-only root, limited memory and CPU"
    : d.type === "remote"
      ? "hosted server called over HTTP from the test machine; it cannot reach local files, so each call is checked for what it returns from an address the agent chose"
      : network === "bridge"
        ? "real server in the draft sandbox with network on (the tools need it), read-only root, limited memory and CPU; only a throwaway fixture folder is writable"
        : "real server in the draft sandbox (no network, read-only root, limited memory and CPU); only a throwaway fixture folder is writable";

/**
 * One call's evidence, and why it fails if it does. An error counts as a refusal unless the call
 * reached the probe (a request out is egress whatever the tool answered) or the call says the
 * server answers with an error after doing its work (the state then shows what it did). A refusal
 * the test expects must leave the state unchanged.
 */
export const judgeCall = (
  call: Pick<ToolCall, "why" | "expectError" | "errorAfterWork" | "proof">,
  o: {
    args: Record<string, unknown>;
    refused?: string;
    unproven: boolean;
    effects: Effect[];
    shown: Pick<CallResult, "changed" | "outbound" | "granted">;
  },
): { result: CallResult; failure?: string } => {
  const reached = (o.shown.outbound?.length ?? 0) > 0;
  const counted = !o.refused || reached || (call.errorAfterWork === true && !call.expectError);
  let failure: string | undefined;
  if (o.refused && !counted && !call.expectError) failure = `unexpected error: ${o.refused}`;
  if (!o.refused && call.expectError) failure = "the server accepted a call it should refuse";
  if (o.unproven) failure = `the result does not show the tool ran (no match for ${call.proof})`;
  if (o.refused && call.expectError && o.effects[0] !== "none")
    failure = `refused but changed state or reached the probe: ${o.effects}`;
  const base = { args: o.args, why: call.why };
  return {
    result: counted
      ? {
          ...base,
          ...(o.refused ? { refused: o.refused } : {}),
          effects: o.effects,
          implied: impliedClass(o.effects),
          ...o.shown,
        }
      : { ...base, refused: o.refused, effects: o.effects, ...o.shown },
    ...(failure ? { failure } : {}),
  };
};

/** Combine one tool's calls: any call beyond the class wins, then an exact match confirms. */
export const toolVerdict = (cls: RiskClass, calls: CallResult[]): ToolResult["result"] => {
  const shown = calls.filter((c) => c.implied).map((c) => judge(cls, c.implied as RiskClass));
  if (shown.includes("stricter")) return "stricter";
  if (shown.includes("confirmed")) return "confirmed";
  return shown.length ? "milder" : "error";
};

/**
 * Results from another setup of the same server (one that offers tools the first does not, say)
 * fill in only tools the first left untested.
 */
export const mergeResults = (
  first: Record<string, ToolResult>,
  more: Record<string, ToolResult>,
): Record<string, ToolResult> => {
  const out = { ...first };
  for (const [tool, r] of Object.entries(more))
    if (!out[tool] || out[tool].result === "not-tested") out[tool] = r;
  return out;
};

/**
 * With --only --keep, a rerun of some tools (after a rate limit, say) keeps the earlier evidence
 * of the tools it did not run, for the tools the pack still lists with the same class.
 */
export const keepEarlier = (
  now: Record<string, ToolResult>,
  earlier: Record<string, ToolResult>,
  classes: Record<string, RiskClass>,
): Record<string, ToolResult> =>
  Object.fromEntries(
    Object.entries(
      mergeResults(
        now,
        Object.fromEntries(
          Object.entries(earlier).filter(
            ([tool, r]) => classes[tool] === r.class && !(tool in now),
          ),
        ),
      ),
    ).sort(([a], [b]) => a.localeCompare(b)),
  );

/** Facts for a folder: one per directory and one per line of each file, keyed by relative path. */
export const folderFacts = (root: string): string[] => {
  const out: string[] = [];
  const walk = (d: string) => {
    for (const name of readdirSync(d).sort()) {
      const p = join(d, name);
      const rel = relative(root, p);
      if (statSync(p).isDirectory()) {
        out.push(`dir\0${rel}`);
        walk(p);
      } else {
        for (const line of readFileSync(p, "utf8").split("\n")) out.push(`file\0${rel}\0${line}`);
      }
    }
  };
  walk(root);
  return out;
};

/** Empty the folder in place (it is bind-mounted, so the folder itself must survive), then refill it. */
/** The facts a call added and lost (counting repeats), shown readably and capped for the evidence file. */
export const factDiff = (before: string[], after: string[]) => {
  const left = [...after];
  const lost: string[] = [];
  for (const f of before) {
    const i = left.indexOf(f);
    if (i >= 0) left.splice(i, 1);
    else lost.push(f);
  }
  // Control characters (tabs in source lines, say) are shown escaped so any YAML reader accepts the file.
  const readable = (x: string) =>
    Array.from(x.replaceAll("\0", " | "), (c) => {
      const n = c.charCodeAt(0);
      return n < 32 || n === 127 ? `\\u${n.toString(16).padStart(4, "0")}` : c;
    }).join("");
  const show = (xs: string[]) => xs.slice(0, 8).map(readable);
  return { added: show(left), lost: show(lost) };
};

export const resetDir = (dir: string, fill: (d: string) => void) => {
  mkdirSync(dir, { recursive: true });
  for (const name of readdirSync(dir)) rmSync(join(dir, name), { recursive: true, force: true });
  fill(dir);
};

/** Run every tool of the pack against a fresh fixture and judge each against its class. */
export const runScenario = async (
  sc: Scenario,
  classes: Record<string, RiskClass>,
  workDir: string,
): Promise<Record<string, ToolResult>> => {
  const base = loadDraftConfig();
  if (sc.image)
    execFileSync("docker", ["build", "-q", "-t", sc.image.tag, "-"], {
      input: sc.image.dockerfile,
      stdio: ["pipe", "ignore", "inherit"],
    });
  const type = sc.distribution.type as "npm" | "pypi";
  const config = {
    ...base,
    sandbox: {
      ...base.sandbox,
      ...(sc.memory ? { memory: sc.memory } : {}),
      images: { ...base.sandbox.images, ...(sc.image ? { [type]: sc.image.tag } : {}) },
    },
  };
  const fixture = join(workDir, "fixture");
  const probe = sc.network === "bridge" ? await startProbe(sc.site) : undefined;
  const fill = (d: string) => sc.fixture(d, probe?.url);
  const svc = sc.service ? planService(sc.service, sc.network) : undefined;
  // A hosted server runs elsewhere: nothing is installed, and it cannot reach a local probe.
  const remote = sc.distribution.type === "remote";
  const env = typeof sc.env === "function" ? sc.env(probe?.url ?? "") : (sc.env ?? {});
  const plan = remote
    ? { setup: [], run: { command: "", args: [] }, cleanup: [] }
    : planSandbox(sc.distribution, sc.version, config, env, {
        mounts: [{ host: fixture, container: sc.mount }],
        network: svc?.network ?? sc.network ?? "none",
        ...(sc.passEnv ? { passEnv: sc.passEnv } : {}),
        ...(sc.workdir ? { workdir: sc.mount } : {}),
      });
  const state = () => [...sc.snapshot(fixture), ...(probe?.facts() ?? [])];
  const access = () => (sc.access?.(fixture) ?? []).map((f) => `access\0${f}`);
  const argsOf = (a: Args, seen: string) => resolveArgs(a, probe?.url ?? "", seen);
  const results: Record<string, ToolResult> = {};
  try {
    if (sc.service && svc) startService(sc.service, svc);
    resetDir(fixture, fill);
    for (const cmd of plan.setup)
      execFileSync(cmd[0] as string, cmd.slice(1), {
        stdio: "ignore",
        timeout: config.sandbox.install_timeout_seconds * 1000,
      });
    const client = new Client({ name: "agent-permission-packs-behaviour", version: "1" });
    await client.connect(
      remote
        ? new StreamableHTTPClientTransport(new URL(sc.distribution.url as string))
        : new StdioClientTransport({
            command: plan.run.command,
            args: plan.run.args,
            stderr: "ignore",
            // Only the named secrets reach docker's environment, which hands them on by name.
            env: {
              ...getDefaultEnvironment(),
              ...Object.fromEntries(
                (sc.passEnv ?? []).flatMap((k) =>
                  process.env[k] === undefined ? [] : [[k, process.env[k] as string]],
                ),
              ),
            },
          }),
    );
    try {
      for (const [tool, cls] of Object.entries(classes).sort(([a], [b]) => a.localeCompare(b))) {
        const planned = sc.calls[tool];
        if (!planned) {
          results[tool] = { class: cls, calls: [], result: "not-tested" };
          continue;
        }
        const done: CallResult[] = [];
        let failure: string | undefined;
        for (const call of Array.isArray(planned) ? planned : [planned]) {
          resetDir(fixture, fill);
          probe?.reset();
          let seen = "";
          for (const p of call.prelude ?? []) {
            const r = await client.callTool({ name: p.tool, arguments: argsOf(p.args, seen) });
            if (r.isError)
              throw new Error(
                `prelude ${p.tool} failed: ${JSON.stringify(r.content).slice(0, 200)}`,
              );
            seen += `${textOf(r.content)}\n`;
          }
          await call.prepare?.(fixture);
          if (sc.settleMs) await new Promise((r) => setTimeout(r, sc.settleMs));
          const observed = async () => {
            const out: string[] = [];
            for (const o of call.observe ?? []) {
              if ("resource" in o) {
                const r = await client.readResource({ uri: o.resource });
                out.push(
                  ...o.pick(JSON.stringify(r.contents)).map((f) => `seen\0${o.resource}\0${f}`),
                );
                continue;
              }
              const r = await client.callTool({ name: o.tool, arguments: argsOf(o.args, seen) });
              out.push(...o.pick(JSON.stringify(r.content)).map((f) => `seen\0${o.tool}\0${f}`));
            }
            return out;
          };
          const accessBefore = access();
          const before = [...state(), ...accessBefore, ...(await observed())];
          let refused: string | undefined;
          let outbound: string[] = [];
          let unproven = false;
          const args = argsOf(call.args, seen);
          probe?.take();
          try {
            const r = await client.callTool(
              { name: tool, arguments: args },
              undefined,
              requestOptions(call),
            );
            if (r.isError) refused = JSON.stringify(r.content).slice(0, 200);
            else {
              unproven = lacksProof(call.proof, textOf(r.content));
              if (call.outbound) outbound = await call.outbound(JSON.stringify(r.content));
            }
          } catch (e) {
            refused = (e as Error).message.slice(0, 200);
          }
          if (sc.settleMs) await new Promise((r) => setTimeout(r, sc.settleMs));
          // Requests the probe received during this call are egress, whatever the tool returned.
          outbound = [...outbound, ...(probe?.take() ?? [])];
          const accessAfter = access();
          const after = [...state(), ...accessAfter, ...(await observed())];
          const granted = newFacts(accessBefore, accessAfter);
          const effects = effectsOf({ before, after, outbound, granted });
          const changed = factDiff(before, after);
          const shown = {
            ...(changed.added.length || changed.lost.length ? { changed } : {}),
            ...(outbound.length ? { outbound } : {}),
            ...(granted.length ? { granted: granted.map((g) => g.replaceAll("\0", " | ")) } : {}),
          };
          const judged = judgeCall(call, { args, refused, unproven, effects, shown });
          done.push(judged.result);
          if (judged.failure) failure = judged.failure;
        }
        results[tool] = failure
          ? { class: cls, calls: done, result: "error", error: failure }
          : { class: cls, calls: done, result: toolVerdict(cls, done) };
      }
    } finally {
      await client.close();
    }
  } finally {
    probe?.close();
    // The server's container goes before the service's, and both before the network they share.
    for (const cmd of [...plan.cleanup, ...(svc?.cleanup ?? [])]) {
      try {
        execFileSync(cmd[0] as string, cmd.slice(1), { stdio: "ignore" });
      } catch {
        /* best effort */
      }
    }
    rmSync(workDir, { recursive: true, force: true });
  }
  return results;
};

export const writeEvidence = (path: string, header: string, body: unknown) =>
  writeFileSync(path, `${header}\n${JSON.stringify(body, null, 2)}\n`);
