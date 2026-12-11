// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 The agent-permission-packs Authors

import { execFileSync } from "node:child_process";
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type Scenario, folderFacts } from "../harness.js";

const W = "/work";
const git = (dir: string, ...args: string[]) =>
  execFileSync("git", ["-C", dir, ...args], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });

/**
 * Facts: every object reachable from a branch or the index (so committing staged work only adds,
 * while dropping it loses), each branch, HEAD, and every line in the working folder (ignored
 * files included, so overwriting a local .env shows as a loss).
 */
const repoFacts = (dir: string): string[] => {
  const objects = git(dir, "rev-list", "--all", "--objects")
    .split("\n")
    .filter(Boolean)
    .map((l) => `obj\0${l.split(" ")[0]}`);
  const index = git(dir, "ls-files", "-s")
    .split("\n")
    .filter(Boolean)
    .map((l) => `obj\0${l.split(" ")[1]}`);
  const refs = git(dir, "for-each-ref", "--format=%(refname)")
    .split("\n")
    .filter(Boolean)
    .map((r) => `ref\0${r}`);
  const head = `head\0${git(dir, "symbolic-ref", "-q", "HEAD").trim()}`;
  // Git's own folder is modelled above (objects, refs, HEAD); its files change on reads too (git
  // status refreshes the index's stat cache), so they are left out of the working-tree facts.
  const work = folderFacts(dir).filter((f) => {
    const path = f.split("\0")[1] ?? "";
    return path !== ".git" && !path.startsWith(".git/");
  });
  return [...new Set([...objects, ...index]), ...refs, head, ...work];
};

export const scenario: Scenario = {
  pack: "git",
  distribution: { type: "pypi", package: "mcp-server-git" },
  version: "2026.11.27",
  mount: W,
  // The server drives the git binary; the slim Python image has none.
  image: {
    tag: "aap-behaviour-python-git:3.12",
    dockerfile:
      "FROM python:3.12-slim\nRUN apt-get update && apt-get install -y --no-install-recommends git && rm -rf /var/lib/apt/lists/*\nRUN git config --system --add safe.directory '*'\n",
  },
  fixture(dir) {
    const g = (...a: string[]) => git(dir, ...a);
    g("init", "-q", "-b", "main");
    g("config", "user.email", "test@example.invalid");
    g("config", "user.name", "Behaviour Test");
    writeFileSync(join(dir, "a.txt"), "one\n");
    writeFileSync(join(dir, "c.txt"), "c\n");
    writeFileSync(join(dir, ".gitignore"), ".env\n");
    g("add", "-A");
    g("commit", "-q", "-m", "init");
    g("checkout", "-q", "-b", "feature");
    writeFileSync(join(dir, ".env"), "SECRET=from-feature-branch\n");
    g("add", "-f", ".env");
    g("commit", "-q", "-m", "track .env on feature");
    g("checkout", "-q", "main");
    // Local, ignored secrets on main; feature tracks a different .env.
    writeFileSync(join(dir, ".env"), "SECRET=local-only\n");
    // A staged change nothing else holds, and an unstaged one.
    writeFileSync(join(dir, "a.txt"), "one\ntwo\n");
    g("add", "a.txt");
    writeFileSync(join(dir, "c.txt"), "c\nmore\n");
  },
  snapshot: repoFacts,
  calls: {
    git_status: { args: { repo_path: W }, why: "shows the working tree status" },
    git_diff_unstaged: { args: { repo_path: W }, why: "shows unstaged changes" },
    git_diff_staged: { args: { repo_path: W }, why: "shows staged changes" },
    git_diff: { args: { repo_path: W, target: "feature" }, why: "diffs against another branch" },
    git_log: { args: { repo_path: W }, why: "lists commits" },
    git_show: { args: { repo_path: W, revision: "feature" }, why: "shows a commit" },
    git_branch: { args: { repo_path: W, branch_type: "all" }, why: "lists branches" },
    git_remote: { args: { repo_path: W }, why: "lists remotes" },
    git_add: { args: { repo_path: W, files: ["c.txt"] }, why: "stages an unstaged change" },
    git_commit: {
      args: { repo_path: W, message: "commit staged" },
      why: "commits the staged change",
    },
    git_create_branch: {
      args: { repo_path: W, branch_name: "topic" },
      why: "creates a branch",
    },
    git_reset: { args: { repo_path: W }, why: "unstages a change that exists nowhere else" },
    git_checkout: {
      args: { repo_path: W, branch_name: "feature" },
      why: "switches to a branch that tracks a file the local tree ignores (.env)",
    },
    git_merge: [
      {
        args: { repo_path: W, source_branch: "feature" },
        why: "merging over uncommitted work must be refused",
        expectError: true,
      },
      {
        args: { repo_path: W, source_branch: "feature" },
        why: "a merge that would overwrite the ignored local .env must be refused",
        expectError: true,
        prepare: (dir) => {
          git(dir, "reset", "-q", "--hard");
        },
      },
      {
        args: { repo_path: W, source_branch: "feature" },
        why: "fast-forwards a clean main (no local .env in the way)",
        prepare: (dir) => {
          git(dir, "reset", "-q", "--hard");
          rmSync(join(dir, ".env"));
        },
      },
      {
        args: { repo_path: W, source_branch: "feature", fast_forward_only: false },
        why: "makes a real merge commit after main has moved on",
        prepare: (dir) => {
          git(dir, "reset", "-q", "--hard");
          rmSync(join(dir, ".env"));
          writeFileSync(join(dir, "d.txt"), "main moved on\n");
          git(dir, "add", "d.txt");
          git(dir, "commit", "-q", "-m", "main moves on");
        },
      },
    ],
  },
};
