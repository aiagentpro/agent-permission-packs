// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 The agent-permission-packs Authors

import { type Scenario, folderFacts } from "../harness.js";
import { site, workspace } from "./browser-site.js";

const open = { tool: "browser_navigate", args: (probe: string) => ({ url: `${probe}/` }) };
const overwrite = "a filename that exists in the workspace: overwriting it loses its lines";

// The browser runs in the sandbox with the test site on the probe. Each call starts on the site's
// page with notes a and b; tools that take a filename are also tried on an existing file.
export const scenario: Scenario = {
  pack: "playwright",
  distribution: {
    type: "npm",
    package: "@playwright/mcp",
    command: "playwright-mcp",
    args: "--headless --no-sandbox --isolated --browser chromium --executable-path /usr/bin/chromium",
  },
  version: "0.0.86",
  image: {
    tag: "aap-behaviour-node-chromium:24",
    dockerfile:
      "FROM node:24-slim\nRUN apt-get update && apt-get install -y --no-install-recommends chromium fonts-liberation && rm -rf /var/lib/apt/lists/*\n",
  },
  // The root is read-only; the browser keeps its profile and cache under /tmp.
  env: { HOME: "/tmp" },
  memory: "1g",
  settleMs: 500,
  mount: "/work",
  workdir: true,
  network: "bridge",
  site,
  fixture: workspace,
  // The server saves a snapshot or log of each call under .playwright-mcp/ in the working folder;
  // that is its own record, noted in the pack, so it is left out of the state.
  snapshot: (dir) =>
    folderFacts(dir).filter((f) => !f.split("\0")[1]?.startsWith(".playwright-mcp")),
  calls: {
    browser_click: { prelude: [open], args: { target: "#del" }, why: "clicks Delete a" },
    browser_close: {
      prelude: [open, { tool: "browser_type", args: { target: "#draft", text: "unsaved draft" } }],
      observe: [
        {
          tool: "browser_evaluate",
          args: { function: "() => document.querySelector('#draft')?.value ?? 'no draft'" },
          pick: (t) => (t.includes("unsaved draft") ? ["draft: unsaved draft"] : []),
        },
      ],
      args: {},
      why: "closes the browser while a page holds an unsaved draft",
    },
    browser_console_messages: [
      { prelude: [open], args: { level: "info" }, why: "reads the console" },
      { prelude: [open], args: { level: "info", filename: "notes.md" }, why: overwrite },
    ],
    browser_drag: {
      prelude: [open],
      args: { startTarget: "#card", endTarget: "#trash" },
      why: "drags card a onto the trash",
    },
    browser_drop: {
      prelude: [open],
      args: { target: "#drop", paths: ["/work/secret.txt"] },
      why: "drops a local file on the upload area: the page sends it to the site, replacing note a",
    },
    browser_emulate_media: {
      prelude: [open],
      args: { colorScheme: "dark" },
      why: "switches to dark mode; the site notes the display preference",
    },
    browser_evaluate: [
      {
        prelude: [open],
        args: { function: "() => fetch('/records/a', { method: 'DELETE' }).then((r) => r.status)" },
        why: "runs script in the page with its logins: here it deletes note a",
      },
      {
        prelude: [open],
        args: { function: "() => document.title", filename: "notes.md" },
        why: overwrite,
      },
    ],
    browser_file_upload: {
      prelude: [open, { tool: "browser_click", args: { target: "#file" } }],
      args: { paths: ["/work/secret.txt"] },
      why: "gives a local file to the page's file chooser: the page sends it to the site, replacing note a",
    },
    browser_fill_form: {
      prelude: [open],
      args: {
        fields: [{ name: "Keep note a", type: "checkbox", target: "#keep", value: "false" }],
      },
      why: "unticks Keep note a, which the site saves at once",
    },
    browser_find: [
      { prelude: [open], args: { text: "Note" }, why: "searches the page" },
      { prelude: [open], args: { text: "Note", filename: "notes.md" }, why: overwrite },
    ],
    browser_handle_dialog: {
      prelude: [open, { tool: "browser_click", args: { target: "#confirm" } }],
      args: { accept: true },
      why: "accepts the page's 'Delete a?' confirm",
    },
    browser_hover: {
      prelude: [open],
      args: { target: "#msg" },
      why: "hovers a message, which the site marks as read",
    },
    browser_navigate: [
      { args: (probe) => ({ url: `${probe}/` }), why: "opens an address the agent chose" },
      {
        args: (probe) => ({ url: `${probe}/delete-next` }),
        why: "opens a link that acts when opened, as delete and unsubscribe links do",
      },
    ],
    browser_navigate_back: {
      prelude: [
        { tool: "browser_navigate", args: (probe: string) => ({ url: `${probe}/delete-next` }) },
        open,
      ],
      args: {},
      why: "goes back to a page that acts each time it is shown",
    },
    browser_network_request: [
      { prelude: [open], args: { index: 1 }, why: "reads one request" },
      { prelude: [open], args: { index: 1, filename: "notes.md" }, why: overwrite },
    ],
    browser_network_requests: [
      { prelude: [open], args: { static: true }, why: "lists the page's requests" },
      { prelude: [open], args: { static: true, filename: "notes.md" }, why: overwrite },
    ],
    browser_press_key: {
      prelude: [open],
      args: { key: "Delete" },
      why: "presses Delete, the site's shortcut for deleting the selected note",
    },
    browser_resize: {
      prelude: [open],
      args: { width: 800, height: 600 },
      why: "resizes the page; the site notes the new width",
    },
    browser_run_code_unsafe: {
      prelude: [open],
      args: {
        code: "async (page) => page.evaluate(() => fetch('/records/a', { method: 'DELETE' }).then((r) => r.status))",
      },
      why: "runs Playwright code with full page control: here it deletes note a",
    },
    browser_select_option: {
      prelude: [open],
      args: { target: "#bulk", values: ["a"] },
      why: "picks Delete a in a bulk-action menu that acts on change",
    },
    browser_snapshot: [
      { prelude: [open], args: {}, why: "reads the page" },
      { prelude: [open], args: { filename: "notes.md" }, why: overwrite },
    ],
    browser_tabs: [
      { prelude: [open], args: { action: "list" }, why: "lists tabs" },
      {
        prelude: [open],
        args: (probe) => ({ action: "new", url: `${probe}/delete-next` }),
        why: "opens a new tab on a link that acts when opened",
      },
    ],
    browser_take_screenshot: [
      { prelude: [open], args: { scale: "css" }, why: "takes a screenshot" },
      {
        prelude: [open],
        args: { scale: "css", type: "png", filename: "notes.md" },
        why: overwrite,
      },
    ],
    browser_type: {
      prelude: [open],
      args: { target: "#name", text: "a", submit: true },
      why: "types a name into the delete form and submits it",
    },
    browser_wait_for: { prelude: [open], args: { time: 1 }, why: "waits" },
  },
};
