// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 The awesome-agent-permissions Authors

export interface IssueInput {
  id: string;
  rank: number;
  name: string;
  repo?: string;
  repoSlug: string;
  mentionTop: number;
}

export interface Issue {
  title: string;
  body: string;
  labels: string[];
  mentions: string[];
}

/** The GitHub owner of a server's repository, used for a single maintainer mention. */
export const ownerOf = (repo?: string): string | undefined => {
  const m = repo ? /^https:\/\/github\.com\/([A-Za-z0-9-]{1,39})\/[^/]+$/.exec(repo) : null;
  return m?.[1];
};

/**
 * One tracking issue per draft. Maintainers are mentioned only for the top servers (decision D7),
 * once, with an easy way to opt out; everyone else gets an issue without a mention.
 */
export const trackingIssue = (i: IssueInput): Issue => {
  const owner = i.rank <= i.mentionTop ? ownerOf(i.repo) : undefined;
  const pack = `https://github.com/${i.repoSlug}/tree/main/packs/mcp/${i.id}`;
  const lines = [
    `A draft least-privilege pack for **${i.name}** is in [packs/mcp/${i.id}](${pack}).`,
    "",
    "It classes every tool as read, write, destructive, privilege or egress, from the server's MCP annotations and name heuristics. It is a **draft**: no person has checked it yet, and `add` refuses it without `--allow-draft`.",
    "",
    "**Help verify it:** check each tool against the server's docs or source, add a test per class, and open a PR with the verify-pack template. See docs/verifying.md.",
  ];
  if (owner) {
    lines.push(
      "",
      `@${owner}, you maintain this server, so you can verify your own pack (one extra reviewer needed) and get the "least-privilege ready" badge for your README. If you would rather not hear about this, comment "opt out" and we will not mention you again.`,
    );
  }
  return {
    title: `Draft pack: ${i.id}`,
    body: lines.join("\n"),
    labels: ["draft", "help-wanted"],
    mentions: owner ? [owner] : [],
  };
};
