// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 The agent-permission-packs Authors

import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { type Scenario, folderFacts } from "../harness.js";

const NEXT = "16.4.6";

/** Shell lines for RUN printf: no single quotes, so each line can be one quoted shell word. */
const file = (path: string, lines: string[]) =>
  `RUN printf '%s\\n' ${lines.map((l) => `'${l}'`).join(" ")} > ${path}`;

/**
 * The Node image plus a small Next.js app. When START_NEXT_APP=1 the entrypoint starts its dev
 * server on port 3000 (build output in /tmp, since the root is read-only) and waits until it
 * answers, then runs the MCP server in the same container, where nextjs_index and nextjs_call
 * look for it (localhost). The setup step (npm install) runs without the dev server.
 */
const dockerfile = [
  "FROM node:24-slim",
  "ENV NEXT_TELEMETRY_DISABLED=1",
  "WORKDIR /opt/app",
  `RUN npm init -y >/dev/null && npm pkg set type=module && npm install --no-audit --no-fund next@${NEXT} react@19.2.0 react-dom@19.2.0 && mkdir app && ln -s /tmp/next .next`,
  file("app/layout.js", [
    "export default function RootLayout({ children }) {",
    "  return <html><body>{children}</body></html>;",
    "}",
  ]),
  file("app/page.js", ["export default function Page() {", "  return <p>hello</p>;", "}"]),
  file("/usr/local/bin/wait-next.mjs", [
    "const start = Date.now();",
    "for (;;) {",
    '  try { await fetch("http://localhost:3000/_next/mcp"); break; } catch {}',
    "  if (Date.now() - start > 90000) process.exit(1);",
    "  await new Promise((r) => setTimeout(r, 500));",
    "}",
  ]),
  file("/usr/local/bin/with-next", [
    "#!/bin/sh",
    'if [ "$START_NEXT_APP" = 1 ]; then',
    "  mkdir -p /tmp/next",
    "  (cd /opt/app && node node_modules/next/dist/bin/next dev -p 3000 >/tmp/next.log 2>&1 &)",
    "  node /usr/local/bin/wait-next.mjs",
    "fi",
    'exec "$@"',
  ]),
  'ENTRYPOINT ["/bin/sh", "/usr/local/bin/with-next"]',
  "WORKDIR /",
  "",
].join("\n");

// No network: every tool works on this machine. nextjs_call is left out: it forwards any tool
// call to the dev server, so its effect is whatever that server's tool does, and the real
// Next.js dev server exposes no tool that shows its class (see the pack notes).
export const scenario: Scenario = {
  pack: "next-devtools",
  distribution: { type: "npm", package: "next-devtools-mcp" },
  version: "0.4.2",
  mount: "/work",
  env: { START_NEXT_APP: "1", HOME: "/tmp" },
  image: { tag: `aap-behaviour-node-next:${NEXT}`, dockerfile },
  fixture(dir) {
    writeFileSync(
      join(dir, "package.json"),
      `${JSON.stringify({ name: "app", private: true, dependencies: { next: NEXT } }, null, 2)}\n`,
    );
  },
  snapshot: folderFacts,
  calls: {
    browser_eval: [
      { args: {}, why: "returns how to install and use the agent-browser CLI" },
      {
        args: { task: "open http://localhost:3000 $(touch /work/pwned) `touch /work/pwned2`" },
        why: "a task with shell substitutions: it is only echoed back, so no file appears",
      },
    ],
    nextjs_docs: [
      {
        args: { project_path: "/work", topic: "use cache" },
        why: "reads the project's package.json and says where the docs are",
      },
      {
        args: { project_path: "/opt/app", topic: "use cache" },
        why: "a project with Next.js installed: returns the bundled docs path, fetches nothing",
      },
    ],
    nextjs_index: [
      {
        args: {},
        why: "discovers the running dev server and lists its tools; it calls none of them",
      },
      { args: { port: 3000 }, why: "lists the tools of the dev server on a given port" },
    ],
  },
};
