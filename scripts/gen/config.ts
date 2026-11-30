// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 The awesome-agent-permissions Authors

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parse as parseYaml } from "yaml";

export interface BadgeStyle {
  message: string;
  color: string;
}

/** config/site.yaml: settings for the generated READMEs and the static site. */
export interface SiteConfig {
  site_title: string;
  site_description: string;
  repo_url: string;
  site_url: string;
  seed_file: string;
  readme: {
    max_drafts: number;
    quickstart: { pack: string; profile: string; target: string; snippet_items: number };
  };
  badges: { label: string; verified: BadgeStyle; needs_review: BadgeStyle };
  leaderboard: { pr_query: string };
}

export const loadSiteConfig = (root: string): SiteConfig =>
  parseYaml(readFileSync(join(root, "config", "site.yaml"), "utf8")) as SiteConfig;
