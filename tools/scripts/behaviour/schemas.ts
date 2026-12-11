// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 The agent-permission-packs Authors

// Print each tool's arguments as the real server declares them, to write a behaviour scenario.
// Usage: tsx tools/scripts/behaviour/schemas.ts <npm|pypi|docker> <package or image> <version> [ENV=value ...]
// For an image that needs a start command, set SERVER_COMMAND (for example "stdio --toolsets all");
// for a package that needs start arguments, set SERVER_ARGS (for example "mcp"). TOOL=<name>
// prints that tool's full input schema instead. PASS_ENV=NAME,... hands those variables from this
// machine to the server by name only (for a credential); NETWORK=bridge gives the server network.
import { execFileSync } from "node:child_process";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import {
  StdioClientTransport,
  getDefaultEnvironment,
} from "@modelcontextprotocol/sdk/client/stdio.js";
import { loadDraftConfig } from "../../../src/core/draft/build.js";
import { planSandbox } from "../../../src/core/draft/sandbox.js";
import type { Distribution } from "../../../src/core/model.js";

const [type, pkg, version, ...envArgs] = process.argv.slice(2);
if ((type !== "npm" && type !== "pypi" && type !== "docker") || !pkg || !version)
  throw new Error(
    "usage: schemas.ts <npm|pypi|docker> <package or image> <version> [ENV=value ...]",
  );
const env = Object.fromEntries(envArgs.map((a) => a.split(/=(.*)/s, 2) as [string, string]));
const dist: Distribution =
  type === "docker"
    ? {
        type,
        image: pkg,
        ...(process.env.SERVER_COMMAND ? { command: process.env.SERVER_COMMAND } : {}),
      }
    : { type, package: pkg, ...(process.env.SERVER_ARGS ? { args: process.env.SERVER_ARGS } : {}) };
const passEnv = (process.env.PASS_ENV ?? "").split(",").filter(Boolean);
const plan = planSandbox(dist, version, loadDraftConfig(), env, {
  passEnv,
  ...(process.env.NETWORK === "bridge" ? { network: "bridge" as const } : {}),
});
type Prop = { type?: string; anyOf?: { type?: string }[] };
try {
  for (const c of plan.setup) execFileSync(c[0] as string, c.slice(1), { stdio: "ignore" });
  const client = new Client({ name: "agent-permission-packs-schemas", version: "1" });
  await client.connect(
    new StdioClientTransport({
      command: plan.run.command,
      args: plan.run.args,
      env: {
        ...getDefaultEnvironment(),
        ...Object.fromEntries(
          passEnv.flatMap((k) => (process.env[k] ? [[k, process.env[k]]] : [])),
        ),
      },
      stderr: "ignore",
    }),
  );
  const only = process.env.TOOL;
  for (const t of (await client.listTools()).tools) {
    if (only) {
      if (t.name === only) console.log(JSON.stringify(t.inputSchema, null, 1));
      continue;
    }
    const s = t.inputSchema as { properties?: Record<string, Prop>; required?: string[] };
    const props = Object.entries(s.properties ?? {}).map(
      ([k, v]) =>
        `${k}${s.required?.includes(k) ? "" : "?"}: ${v.type ?? v.anyOf?.map((x) => x.type).join("|")}`,
    );
    console.log(`${t.name}(${props.join(", ")})`);
  }
  await client.close();
} finally {
  for (const c of plan.cleanup) {
    try {
      execFileSync(c[0] as string, c.slice(1), { stdio: "ignore" });
    } catch {
      /* best effort */
    }
  }
}
