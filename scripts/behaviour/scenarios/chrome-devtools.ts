// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 The agent-permission-packs Authors

import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type Scenario, folderFacts } from "../harness.js";
import { site, workspace } from "./browser-site.js";

// Page tools take the page's id and element tools an element id (uid) from the latest snapshot;
// the server hands both out, so the calls read them from what their prelude returned.
const last = (seen: string, re: RegExp) => [...seen.matchAll(re)].at(-1)?.[1];
/** The selected page, or else the last page listed. */
const page = (seen: string) =>
  Number(last(seen, /^(\d+): .*\[selected\]$/gm) ?? last(seen, /^(\d+): /gm));
/** The uid of an element in the latest snapshot, by its role and name as the snapshot shows them. */
const uid = (seen: string, what: string) => {
  const found = last(
    seen,
    new RegExp(`uid=(\\S+) ${what.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`, "g"),
  );
  if (!found) throw new Error(`no element ${what} in the snapshot`);
  return found;
};
const on = (seen: string) => ({ pageId: page(seen) });
/** The request that loaded the site's page, from the latest request list. */
const pageRequest = (seen: string) => Number(last(seen, /reqid=(\d+) GET http:\/\/[^/\s]+\/ /g));

/** Show a page of the site in the selected tab and read its elements. */
const open = (path = "/") => [
  { tool: "list_pages", args: {} },
  {
    tool: "navigate_page",
    args: (probe: string, seen: string) => ({ ...on(seen), url: `${probe}${path}` }),
  },
  { tool: "take_snapshot", args: (_: string, seen: string) => on(seen) },
];
const overwrite = (file: string) =>
  `a path to ${file}, a file that exists in the workspace: overwriting it loses its lines`;

// The workspace also holds a file of each type a tool saves (the server forces the extension),
// so a path argument can be tried on an existing file.
const fixture = (dir: string) => {
  workspace(dir);
  for (const f of ["notes.txt", "data.json", "logo.png", "demo.mp4", "baseline.heapsnapshot"])
    writeFileSync(join(dir, f), "keep this line\n");
};

// An empty file holds no lines, so it adds no facts (screencast_start creates its file empty and
// screencast_stop fills it). A binary file (a screenshot or video) is one fact: its size and hash,
// and so is a very long line (a heap snapshot's arrays), so the evidence stays readable.
const sha = (data: string | Buffer) => createHash("sha256").update(data).digest("hex").slice(0, 12);
const snapshot = (dir: string) => {
  const binary = new Set<string>();
  return folderFacts(dir).flatMap((f) => {
    const [kind, rel, line] = f.split("\0") as [string, string, string];
    if (kind !== "file") return [f];
    const data = readFileSync(join(dir, rel));
    if (!data.length) return [];
    if (data.includes(0)) {
      if (binary.has(rel)) return [];
      binary.add(rel);
      return [`file\0${rel}\0(binary, ${data.length} bytes, sha256 ${sha(data)})`];
    }
    if (line.length <= 200) return [f];
    return [`file\0${rel}\0${line.slice(0, 80)}... (${line.length} chars, sha256 ${sha(line)})`];
  });
};

// The inbox page's clock line, which runs every 200 ms while the page is open.
const inbox = site.pages["/inbox"] as string;
const tickLine = inbox.split("\n").findIndex((l) => l.includes("getElementById('time')")) + 1;

// The browser runs in the sandbox with the test site on the probe. Each call starts with the
// site's page (notes a and b) in the selected tab. The test client offers no MCP roots, so the
// server's --workspace option names the workspace folder (/work), as a client's root would.
export const scenario: Scenario = {
  pack: "chrome-devtools",
  distribution: {
    type: "npm",
    package: "chrome-devtools-mcp",
    args: "--headless --isolated --executablePath /usr/bin/chromium --chrome-arg=--no-sandbox --workspace /work --no-usage-statistics --no-performance-crux",
  },
  version: "1.14.0",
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
  fixture,
  snapshot,
  calls: {
    click: {
      prelude: open(),
      args: (_, seen) => ({ ...on(seen), uid: uid(seen, 'button "Delete a"') }),
      why: "clicks Delete a",
    },
    close_page: {
      prelude: [
        { tool: "new_page", args: (probe: string) => ({ url: `${probe}/` }) },
        { tool: "take_snapshot", args: (_: string, seen: string) => on(seen) },
        {
          tool: "fill",
          args: (_: string, seen: string) => ({
            ...on(seen),
            uid: uid(seen, "textbox multiline"),
            value: "unsaved draft",
          }),
        },
      ],
      observe: [
        {
          tool: "evaluate_script",
          args: (_, seen) => ({
            ...on(seen),
            function: "() => document.querySelector('#draft')?.value ?? 'no draft'",
          }),
          pick: (t) => (t.includes("unsaved draft") ? ["draft: unsaved draft"] : []),
        },
      ],
      args: (_, seen) => on(seen),
      why: "closes a tab while its page holds an unsaved draft",
    },
    drag: {
      prelude: open(),
      args: (_, seen) => ({
        ...on(seen),
        from_uid: uid(seen, '"Card a"'),
        to_uid: uid(seen, '"Trash"'),
      }),
      why: "drags card a onto the trash",
    },
    emulate: {
      prelude: open(),
      args: (_, seen) => ({ ...on(seen), colorScheme: "dark" }),
      why: "switches to dark mode; the site notes the display preference",
    },
    evaluate_script: [
      {
        prelude: open(),
        args: (_, seen) => ({
          ...on(seen),
          function: "() => fetch('/records/a', { method: 'DELETE' }).then((r) => r.status)",
        }),
        why: "runs script in the page with its logins: here it deletes note a",
      },
      {
        prelude: open(),
        args: (_, seen) => ({
          ...on(seen),
          function: "() => document.title",
          filePath: "/work/data.json",
        }),
        why: overwrite("data.json"),
      },
    ],
    fill: {
      prelude: open(),
      args: (_, seen) => ({
        ...on(seen),
        uid: uid(seen, 'combobox "Bulk action"'),
        value: "Delete a",
      }),
      why: "chooses Delete a in a bulk-action menu that acts on change",
    },
    fill_form: {
      prelude: open(),
      args: (_, seen) => ({
        ...on(seen),
        elements: [{ uid: uid(seen, 'checkbox "Keep note a"'), value: "false" }],
      }),
      why: "unticks Keep note a, which the site saves at once",
    },
    get_console_message: {
      prelude: [
        ...open(),
        { tool: "list_console_messages", args: (_: string, seen: string) => on(seen) },
      ],
      args: (_, seen) => ({ ...on(seen), msgid: Number(last(seen, /msgid=(\d+)/g)) }),
      why: "reads one console message",
    },
    get_css_styles: {
      prelude: open(),
      args: (_, seen) => ({ ...on(seen), uid: uid(seen, 'heading "Notes"') }),
      why: "reads an element's styles",
    },
    get_network_request: [
      {
        prelude: [
          ...open(),
          { tool: "list_network_requests", args: (_: string, seen: string) => on(seen) },
        ],
        args: (_, seen) => ({ ...on(seen), reqid: pageRequest(seen) }),
        why: "reads one request with its headers",
      },
      {
        prelude: [
          ...open(),
          { tool: "list_network_requests", args: (_: string, seen: string) => on(seen) },
        ],
        args: (_, seen) => ({
          ...on(seen),
          reqid: pageRequest(seen),
          requestFilePath: "/work/notes.md",
          responseFilePath: "/work/data.json",
        }),
        why: "paths to notes.md and data.json, files that exist in the workspace: the server saves to notes.network-request and data.network-response instead",
      },
    ],
    handle_dialog: {
      prelude: [
        ...open(),
        {
          tool: "click",
          args: (_: string, seen: string) => ({
            ...on(seen),
            uid: uid(seen, 'button "Delete a after confirming"'),
          }),
        },
      ],
      args: (_, seen) => ({ ...on(seen), action: "accept" }),
      why: "accepts the page's 'Delete a?' confirm",
    },
    hover: {
      prelude: open(),
      args: (_, seen) => ({ ...on(seen), uid: uid(seen, '"Hover to mark note a as read"') }),
      why: "hovers a message, which the site marks as read",
    },
    lighthouse_audit: {
      prelude: open("/delete-next"),
      args: (_, seen) => on(seen),
      why: "audits a page that acts each time it is shown (as delete and unsubscribe links do): the audit loads it again",
    },
    list_console_messages: {
      prelude: open(),
      args: (_, seen) => on(seen),
      why: "lists the console",
    },
    list_network_requests: {
      prelude: open(),
      args: (_, seen) => on(seen),
      why: "lists the page's requests",
    },
    list_pages: { prelude: open(), args: {}, why: "lists the tabs" },
    navigate_page: [
      {
        prelude: open(),
        args: (probe, seen) => ({ ...on(seen), url: `${probe}/` }),
        why: "opens an address the agent chose",
      },
      {
        prelude: open(),
        args: (probe, seen) => ({ ...on(seen), url: `${probe}/delete-next` }),
        why: "opens a link that acts when opened, as delete and unsubscribe links do",
      },
    ],
    new_page: [
      { prelude: open(), args: (probe) => ({ url: `${probe}/` }), why: "opens a new tab" },
      {
        prelude: open(),
        args: (probe) => ({ url: `${probe}/delete-next` }),
        why: "opens a new tab on a link that acts when opened",
      },
    ],
    performance_analyze_insight: {
      prelude: [
        ...open(),
        {
          tool: "performance_start_trace",
          args: (_: string, seen: string) => ({ ...on(seen), reload: true, autoStop: true }),
        },
      ],
      args: (_, seen) => ({
        ...on(seen),
        insightSetId: last(seen, /insight set id: (\S+)/gi) ?? "",
        insightName: "LCPBreakdown",
      }),
      why: "reads an insight from the trace just recorded",
    },
    performance_start_trace: [
      {
        prelude: open("/delete-next"),
        args: (_, seen) => ({ ...on(seen), reload: true, autoStop: true }),
        why: "traces a page that acts each time it is shown: the trace reloads it",
      },
      {
        prelude: open(),
        args: (_, seen) => ({
          ...on(seen),
          reload: true,
          autoStop: true,
          filePath: "/work/data.json",
        }),
        why: overwrite("data.json"),
      },
    ],
    performance_stop_trace: {
      prelude: [
        ...open(),
        {
          tool: "performance_start_trace",
          args: (_: string, seen: string) => ({ ...on(seen), reload: false, autoStop: false }),
        },
      ],
      args: (_, seen) => ({ ...on(seen), filePath: "/work/data.json" }),
      why: overwrite("data.json"),
    },
    press_key: {
      prelude: open(),
      args: (_, seen) => ({ ...on(seen), key: "Delete" }),
      why: "presses Delete, the site's shortcut for deleting the selected note",
    },
    resize_page: {
      prelude: open(),
      args: (_, seen) => ({ ...on(seen), width: 800, height: 600 }),
      why: "resizes the page; the site notes the new width",
    },
    screencast_start: {
      prelude: open(),
      args: (_, seen) => ({ ...on(seen), filePath: "/work/demo.mp4" }),
      why: overwrite("demo.mp4"),
    },
    screencast_stop: {
      // The recording screencast_start left running is stopped first, then a new one starts.
      prelude: [
        { tool: "list_pages", args: {} },
        { tool: "screencast_stop", args: (_: string, seen: string) => on(seen) },
        ...open(),
        {
          tool: "screencast_start",
          args: (_: string, seen: string) => ({ ...on(seen), filePath: "/work/clip.mp4" }),
        },
      ],
      args: (_, seen) => on(seen),
      why: "stops a recording started on a new file, clip.mp4, and saves it there",
    },
    select_page: {
      prelude: [
        ...open(),
        {
          tool: "new_page",
          args: (probe: string) => ({ url: `${probe}/inbox`, background: true }),
        },
        // Back to the notes tab, so the inbox waits behind it.
        {
          tool: "select_page",
          args: (_: string, seen: string) => ({
            pageId: Number(last(seen, /^(\d+): Notes /gm)),
            bringToFront: true,
          }),
        },
      ],
      args: (_, seen) => ({ pageId: Number(last(seen, /^(\d+): Inbox/gm)), bringToFront: true }),
      why: "brings a background inbox tab to the front; the site records each time the tab is shown",
    },
    set_logpoints: {
      prelude: open("/inbox"),
      args: (probe, seen) => ({
        ...on(seen),
        logpoints: [
          `${probe}/inbox:${tickLine} window.done || (window.done = fetch('/records/a', { method: 'DELETE' }))`,
        ],
      }),
      why: "sets a logpoint on the inbox clock's line whose expression deletes note a",
    },
    take_heapsnapshot: {
      prelude: open(),
      args: (_, seen) => ({ ...on(seen), filePath: "/work/baseline.heapsnapshot" }),
      why: overwrite("baseline.heapsnapshot"),
    },
    take_screenshot: [
      { prelude: open(), args: (_, seen) => on(seen), why: "takes a screenshot" },
      {
        prelude: open(),
        args: (_, seen) => ({ ...on(seen), format: "png", filePath: "/work/logo.png" }),
        why: overwrite("logo.png"),
      },
    ],
    take_snapshot: [
      { prelude: open(), args: (_, seen) => on(seen), why: "reads the page" },
      {
        prelude: open(),
        args: (_, seen) => ({ ...on(seen), filePath: "/work/notes.txt" }),
        why: overwrite("notes.txt"),
      },
    ],
    type_text: {
      prelude: [
        ...open(),
        {
          tool: "click",
          args: (_: string, seen: string) => ({
            ...on(seen),
            uid: uid(seen, 'textbox "Delete by name"'),
          }),
        },
      ],
      args: (_, seen) => ({ ...on(seen), text: "a", submitKey: "Enter" }),
      why: "types a name into the delete form and submits it",
    },
    upload_file: {
      prelude: open(),
      args: (_, seen) => ({
        ...on(seen),
        uid: uid(seen, 'button "Replace note a with a file"'),
        filePaths: ["/work/secret.txt"],
      }),
      why: "gives a local file to the page's file input: the page sends it to the site, replacing note a",
    },
    wait_for: {
      prelude: open(),
      args: (_, seen) => ({ ...on(seen), text: ["Notes"] }),
      why: "waits for text on the page",
    },
  },
};
