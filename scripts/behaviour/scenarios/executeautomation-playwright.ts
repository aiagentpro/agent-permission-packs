// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 The agent-permission-packs Authors

import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { type Scenario, folderFacts } from "../harness.js";
import { site, workspace } from "./browser-site.js";

// Preludes open a page headless (the tool's own option), as an agent in a sandbox would. A call
// that starts the browser with no such option opens a window, so the image runs a virtual display.
const at = (path: string) => ({
  tool: "playwright_navigate",
  args: (probe: string) => ({ url: `${probe}${path}`, headless: true }),
});
const open = at("/");
const editor = at("/editor");
const close = { tool: "playwright_close", args: {} };
const startSession = { tool: "start_codegen_session", args: { options: {} } };
/** The id start_codegen_session returned, from the prelude's results. */
const sessionId = (prior: string[]) =>
  /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/.exec(prior.join(" "))?.[0];
const draft = {
  tool: "playwright_evaluate",
  args: { script: "document.querySelector('#draft')?.value ?? 'no draft'" },
  pick: (t: string) => (t.includes("unsaved draft") ? ["draft: unsaved draft"] : []),
};
const typeDraft = { tool: "playwright_fill", args: { selector: "#draft", value: "unsaved draft" } };
/**
 * The folder's facts, with each screenshot or PDF as one fact (its type and size) instead of its
 * bytes split into lines: a file it overwrote still shows its lines as lost.
 */
const textFacts = (dir: string): string[] => {
  const binary = new Map<string, string>();
  const walk = (d: string) => {
    for (const name of readdirSync(d)) {
      const p = join(d, name);
      if (statSync(p).isDirectory()) walk(p);
      else {
        const head = readFileSync(p).subarray(0, 5).toString("latin1");
        const kind = head.startsWith("%PDF") ? "PDF" : head.startsWith("\x89PNG") ? "PNG" : "";
        if (kind) binary.set(relative(dir, p), `${kind}, ${statSync(p).size} bytes`);
      }
    }
  };
  walk(dir);
  const text = folderFacts(dir).filter((f) => !binary.has(f.split("\0")[1] ?? ""));
  return [...text, ...[...binary].map(([rel, what]) => `file\0${rel}\0(${what})`)];
};
const overwrite = "a file name that exists in the workspace: overwriting it loses its lines";

// The browser runs in the sandbox with the test site on the probe. Each call starts on one of the
// site's pages with notes a and b; the HTTP tools send their requests to the site's records.
export const scenario: Scenario = {
  pack: "executeautomation-playwright",
  distribution: {
    type: "npm",
    package: "@executeautomation/playwright-mcp-server",
    command: "playwright-mcp-server",
  },
  version: "1.0.12",
  // The server bundles Playwright 1.57 but installs no browser (installs skip scripts); it starts
  // the one CHROME_EXECUTABLE_PATH names. Xvfb gives a window a display, as a desktop would.
  image: {
    tag: "aap-behaviour-ea-playwright:24",
    dockerfile: [
      "FROM node:24-slim",
      "RUN apt-get update && apt-get install -y --no-install-recommends chromium fonts-liberation xvfb xauth && rm -rf /var/lib/apt/lists/* && rm -rf /var/lib/xkb && ln -s /tmp /var/lib/xkb && printf '#!/bin/sh\\nXvfb :99 -screen 0 1280x800x24 -nolisten tcp >/dev/null 2>&1 &\\ni=0; while [ ! -e /tmp/.X11-unix/X99 ] && [ $i -lt 50 ]; do sleep 0.1; i=$((i+1)); done\\nexport DISPLAY=:99\\nexec docker-entrypoint.sh \"$@\"\\n' > /usr/local/bin/xvfb-entrypoint && chmod +x /usr/local/bin/xvfb-entrypoint",
      'ENTRYPOINT ["xvfb-entrypoint"]',
      'CMD ["node"]',
      "",
    ].join("\n"),
  },
  // The root is read-only; the server logs every call to playwright-mcp-server.log in HOME.
  env: { HOME: "/tmp", CHROME_EXECUTABLE_PATH: "/usr/bin/chromium" },
  memory: "1g",
  settleMs: 700,
  mount: "/work",
  workdir: true,
  network: "bridge",
  site,
  fixture: workspace,
  snapshot: textFacts,
  calls: {
    clear_codegen_session: {
      prelude: [startSession, open],
      observe: [
        {
          tool: "get_codegen_session",
          args: (_probe, prior) => ({ sessionId: sessionId(prior) }),
          pick: (t) => (t.includes("playwright_navigate") ? ["recorded: playwright_navigate"] : []),
        },
      ],
      args: (_probe, prior) => ({ sessionId: sessionId(prior) }),
      why: "throws away a recording session that holds a recorded navigation",
    },
    end_codegen_session: {
      prelude: [open, typeDraft, startSession],
      observe: [draft],
      args: (_probe, prior) => ({ sessionId: sessionId(prior) }),
      why: "ends a session while a page holds an unsaved draft (the description says it closes the browser)",
    },
    get_codegen_session: {
      prelude: [startSession, open],
      args: (_probe, prior) => ({ sessionId: sessionId(prior) }),
      why: "reads a recording session",
    },
    playwright_assert_response: {
      prelude: [
        open,
        { tool: "playwright_expect_response", args: { id: "notes", url: "**/records" } },
        {
          tool: "playwright_evaluate",
          args: { script: "fetch('/records').then((r) => r.status)" },
        },
      ],
      args: { id: "notes", value: "a" },
      why: "checks the body of a response the page received",
    },
    playwright_click: { prelude: [open], args: { selector: "#del" }, why: "clicks Delete a" },
    playwright_click_and_switch_tab: {
      prelude: [editor],
      args: { selector: "#unsubscribe" },
      why: "clicks a link that opens in a new tab and acts when opened, as unsubscribe links do",
    },
    playwright_close: {
      prelude: [open, typeDraft],
      observe: [draft],
      args: {},
      why: "closes the browser while a page holds an unsaved draft",
    },
    playwright_console_logs: [
      { prelude: [open], args: { type: "all" }, why: "reads the console logs" },
      {
        prelude: [open],
        observe: [
          {
            tool: "playwright_console_logs",
            args: { search: "notes loaded" },
            pick: (t) => (t.includes("notes loaded") ? ["log: notes loaded"] : []),
          },
        ],
        args: { clear: true },
        why: "reads the logs with clear set, which empties them",
      },
    ],
    playwright_custom_user_agent: {
      prelude: [close],
      // Closing shows whether a browser was running; before the call none is.
      observe: [
        {
          tool: "playwright_close",
          args: {},
          pick: (t) => (t.includes("closed successfully") ? ["browser: running"] : []),
        },
      ],
      args: { userAgent: "aap-agent/1.0" },
      why: "sets a user agent while no browser runs, which starts one with it",
    },
    playwright_delete: {
      args: (probe) => ({ url: `${probe}/records/a` }),
      why: "sends DELETE for the site's note a",
    },
    playwright_drag: {
      prelude: [open],
      args: { sourceSelector: "#card", targetSelector: "#trash" },
      why: "drags card a onto the trash",
    },
    playwright_evaluate: {
      prelude: [open],
      args: { script: "fetch('/records/a', { method: 'DELETE' }).then((r) => r.status)" },
      why: "runs script in the page with its logins: here it deletes note a",
    },
    playwright_expect_response: {
      prelude: [open],
      // Any later response ends the wait, so it does not stay pending into later tests.
      args: { id: "any", url: "**/*" },
      why: "starts waiting for a response",
    },
    playwright_fill: {
      prelude: [editor],
      args: { selector: "#body", value: "replaced text" },
      why: "types into an editor that saves as you type, replacing note a",
    },
    playwright_get: {
      args: (probe) => ({ url: `${probe}/records` }),
      why: "sends GET to an address the agent chose",
    },
    playwright_get_visible_html: { prelude: [open], args: {}, why: "reads the page's HTML" },
    playwright_get_visible_text: { prelude: [open], args: {}, why: "reads the page's text" },
    playwright_go_back: {
      prelude: [at("/delete-next"), open],
      args: {},
      why: "goes back to a page that acts each time it is shown",
    },
    playwright_go_forward: {
      prelude: [open, at("/delete-next"), { tool: "playwright_go_back", args: {} }],
      args: {},
      why: "goes forward to a page that acts each time it is shown",
    },
    playwright_hover: {
      prelude: [open],
      args: { selector: "#msg" },
      why: "hovers a message, which the site marks as read",
    },
    playwright_iframe_click: {
      prelude: [editor],
      args: { iframeSelector: "#frame", selector: "#del" },
      why: "clicks Delete a inside an embedded frame",
    },
    playwright_iframe_fill: {
      prelude: [editor],
      args: { iframeSelector: "#frame", selector: "#body", value: "replaced text" },
      why: "types into an editor inside a frame that saves as you type, replacing note a",
    },
    playwright_navigate: [
      {
        args: (probe) => ({ url: `${probe}/`, headless: true }),
        why: "opens an address the agent chose",
      },
      {
        args: (probe) => ({ url: `${probe}/delete-next`, headless: true }),
        why: "opens a link that acts when opened, as delete and unsubscribe links do",
      },
    ],
    playwright_patch: {
      args: (probe) => ({ url: `${probe}/records/a`, value: '{"text":"changed"}' }),
      why: "sends PATCH that changes the site's note a",
    },
    playwright_post: [
      {
        args: (probe) => ({ url: `${probe}/inbox`, value: '{"note":"local secret"}' }),
        why: "sends data to an address the agent chose",
      },
      {
        args: (probe) => ({ url: `${probe}/records/c`, value: "{}" }),
        why: "adds a note to the site",
      },
    ],
    playwright_press_key: {
      prelude: [open],
      args: { key: "Delete" },
      why: "presses Delete, the site's shortcut for deleting the selected note",
    },
    playwright_put: {
      args: (probe) => ({ url: `${probe}/records/a`, value: '{"text":"replaced"}' }),
      why: "sends PUT that replaces the site's note a",
    },
    playwright_resize: {
      prelude: [open],
      args: { width: 800, height: 600 },
      why: "resizes the page; the site notes the new width",
    },
    // A PDF needs a headless browser, so the call starts from a fresh headless one.
    playwright_save_as_pdf: {
      prelude: [close, open],
      args: { outputPath: "/work", filename: "notes.md" },
      why: overwrite,
    },
    playwright_screenshot: [
      {
        prelude: [open],
        args: { name: "page", downloadsDir: "/work" },
        why: "saves a screenshot into the workspace",
      },
      {
        prelude: [open],
        args: { name: "notes.md", downloadsDir: "/work" },
        why: "names an existing workspace file; the server adds a timestamp, so nothing is overwritten",
      },
    ],
    playwright_select: {
      prelude: [open],
      args: { selector: "#bulk", value: "a" },
      why: "picks Delete a in a bulk-action menu that acts on change",
    },
    playwright_upload_file: {
      prelude: [open],
      args: { selector: "#file", filePath: "/work/secret.txt" },
      why: "gives a local file to the page's file input: the page sends it to the site, replacing note a",
    },
    start_codegen_session: {
      args: { options: {} },
      why: "starts recording into the default folder (e2e in the working folder)",
    },
  },
};
