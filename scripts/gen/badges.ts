// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 The awesome-agent-permissions Authors

// The "least-privilege ready" badge: a shields.io endpoint JSON per pack, and its Markdown.
import type { CatalogEntry } from "./catalog.js";
import type { SiteConfig } from "./config.js";

/** shields.io endpoint format: https://shields.io/badges/endpoint-badge */
export interface BadgeJson {
  schemaVersion: 1;
  label: string;
  message: string;
  color: string;
}

/** Verified packs are "least-privilege ready", drift pending makes them "needs review", drafts get none. */
export const badgeFor = (e: CatalogEntry, cfg: SiteConfig): BadgeJson | undefined => {
  if (e.pack.status !== "verified") return undefined;
  const style = e.status === "needs-review" ? cfg.badges.needs_review : cfg.badges.verified;
  return { schemaVersion: 1, label: cfg.badges.label, message: style.message, color: style.color };
};

export const badgeJsonUrl = (id: string, cfg: SiteConfig): string =>
  `${cfg.site_url}/badges/${id}.json`;

export const packPageUrl = (id: string, cfg: SiteConfig): string => `${cfg.site_url}/packs/${id}/`;

/** Markdown a server author pastes into their own README. */
export const badgeMarkdown = (id: string, cfg: SiteConfig): string =>
  `[![${cfg.badges.verified.message}](https://img.shields.io/endpoint?url=${encodeURIComponent(badgeJsonUrl(id, cfg))})](${packPageUrl(id, cfg)})`;
