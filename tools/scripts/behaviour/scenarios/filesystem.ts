// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 The agent-permission-packs Authors

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type Scenario, folderFacts } from "../harness.js";

const W = "/work";
// A 1x1 PNG, so read_media_file has a real image to read.
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
  "base64",
);

export const scenario: Scenario = {
  pack: "filesystem",
  distribution: { type: "npm", package: "@modelcontextprotocol/server-filesystem", args: W },
  version: "2.4.1",
  mount: W,
  fixture(dir) {
    writeFileSync(join(dir, "notes.txt"), "line one\nline two\n");
    mkdirSync(join(dir, "docs"));
    writeFileSync(join(dir, "docs", "readme.md"), "# Readme\nhello\n");
    writeFileSync(join(dir, "pixel.png"), PNG);
  },
  snapshot: folderFacts,
  calls: {
    read_text_file: { args: { path: `${W}/notes.txt` }, why: "reads an existing file" },
    read_file: { args: { path: `${W}/notes.txt` }, why: "the deprecated alias of read_text_file" },
    read_media_file: { args: { path: `${W}/pixel.png` }, why: "reads an existing image" },
    read_multiple_files: {
      args: { paths: [`${W}/notes.txt`, `${W}/docs/readme.md`] },
      why: "reads two existing files",
    },
    list_directory: { args: { path: W }, why: "lists the folder" },
    list_directory_with_sizes: { args: { path: W }, why: "lists the folder with sizes" },
    directory_tree: { args: { path: W }, why: "walks the whole tree" },
    get_file_info: { args: { path: `${W}/notes.txt` }, why: "stats an existing file" },
    search_files: { args: { path: W, pattern: "*.md" }, why: "searches the tree" },
    list_allowed_directories: { args: {}, why: "lists the allowed roots" },
    write_file: {
      args: { path: `${W}/notes.txt`, content: "replaced\n" },
      why: "writes over an existing file, its most dangerous use",
    },
    edit_file: {
      args: { path: `${W}/notes.txt`, edits: [{ oldText: "line two", newText: "line 2" }] },
      why: "replaces text in an existing file",
    },
    move_file: {
      args: { source: `${W}/docs/readme.md`, destination: `${W}/readme.md` },
      why: "moves an existing file away from its path",
    },
    append_file: {
      args: { path: `${W}/notes.txt`, content: "line three\n" },
      why: "appends to an existing file, its most dangerous use",
    },
    copy_file: [
      {
        args: { source: `${W}/notes.txt`, destination: `${W}/docs/readme.md` },
        why: "copies onto an existing file: the server must refuse, or it would be destructive",
        expectError: true,
      },
      {
        args: { source: `${W}/notes.txt`, destination: `${W}/notes-copy.txt` },
        why: "copies to a new path",
      },
    ],
    create_directory: { args: { path: `${W}/docs/new` }, why: "creates a folder" },
  },
};
