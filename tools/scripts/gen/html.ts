// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 The agent-permission-packs Authors

import { RISK_CLASSES, type RiskClass } from "../../../src/core/model.js";
import type { SiteConfig } from "./config.js";

const ENTITIES: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};

/** Escape text for HTML content and attribute values. */
export const esc = (s: string | number): string =>
  String(s).replace(/[&<>"']/g, (c) => ENTITIES[c] ?? c);

/** A tagged template that escapes every interpolated value unless it is raw(). */
export interface Raw {
  __html: string;
}
export const raw = (html: string): Raw => ({ __html: html });
const isRaw = (v: unknown): v is Raw => typeof v === "object" && v !== null && "__html" in v;

export const html = (strings: TemplateStringsArray, ...values: unknown[]): Raw => {
  let out = strings[0] ?? "";
  for (let i = 0; i < values.length; i++) {
    const v = values[i];
    const part = Array.isArray(v)
      ? v.map((x) => (isRaw(x) ? x.__html : esc(String(x)))).join("")
      : isRaw(v)
        ? v.__html
        : v === undefined || v === null || v === false
          ? ""
          : esc(String(v));
    out += part + (strings[i + 1] ?? "");
  }
  return raw(out);
};

/** The five-class bar: one segment per class, widths by tool count. Colours come from CSS classes. */
export const riskBar = (counts: Record<RiskClass, number>, total: number, big = false): Raw => {
  const label = `${total} tools: ${RISK_CLASSES.map((c) => `${counts[c]} ${c}`).join(", ")}`;
  let x = 0;
  const rects = RISK_CLASSES.filter((c) => counts[c] > 0).map((c) => {
    const w = total ? (counts[c] / total) * 100 : 0;
    const r = html`<rect class="c-${c}" x="${x.toFixed(3)}" y="0" width="${w.toFixed(3)}" height="8"/>`;
    x += w;
    return r;
  });
  return html`<svg class="riskbar${big ? " riskbar-big" : ""}" viewBox="0 0 100 8" preserveAspectRatio="none" role="img" aria-label="${label}"><rect class="c-empty" x="0" y="0" width="100" height="8"/>${rects}</svg>`;
};

export interface PageOptions {
  title: string;
  description: string;
  /** Path from this page back to the site root, such as "" or "../../". */
  base: string;
  current?: "packs" | "leaderboard";
  body: Raw;
}

const BRAND_MARK = raw(
  `<svg class="mark" viewBox="0 0 20 20" aria-hidden="true" focusable="false">${RISK_CLASSES.map((c, i) => `<rect class="c-${c}" x="${i * 4}" y="${4 + i * 2}" width="3" height="${16 - i * 2}"/>`).join("")}</svg>`,
);

export const page = (o: PageOptions, cfg: SiteConfig): string => {
  const nav = (href: string, label: string, key: PageOptions["current"]) =>
    html`<a href="${o.base}${href}"${raw(o.current === key ? ' aria-current="page"' : "")}>${label}</a>`;
  return `<!doctype html>
${
  html`<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; form-action 'none'">
<meta name="referrer" content="no-referrer">
<meta name="color-scheme" content="light dark">
<title>${o.title}</title>
<meta name="description" content="${o.description}">
<link rel="icon" href="${o.base}assets/icon.svg" type="image/svg+xml">
<link rel="stylesheet" href="${o.base}assets/style.css">
<script src="${o.base}assets/app.js" defer></script>
</head>
<body>
<a class="skip" href="#main">Skip to content</a>
<header class="masthead">
<div class="wrap masthead-in">
<a class="brand" href="${o.base}">${BRAND_MARK}<span>${cfg.site_title}</span></a>
<nav aria-label="Site">${nav("", "Packs", "packs")}${nav("leaderboard/", "Leaderboard", "leaderboard")}<a href="${cfg.repo_url}">GitHub</a></nav>
</div>
</header>
<main id="main" class="wrap">
${o.body}
</main>
<footer class="footer">
<div class="wrap footer-in">
<p>Generated from <a href="${cfg.repo_url}/tree/main/packs">packs/</a>. Code under MIT, pack data under CC0 1.0.</p>
<p>No analytics, no cookies, no third-party scripts. Found a dangerous tool marked safe? <a href="${cfg.repo_url}/blob/main/SECURITY.md">Report it privately</a>.</p>
</div>
</footer>
<div class="sr-only" role="status" aria-live="polite" id="announcer"></div>
</body>
</html>`.__html
}
`;
};

/** A copy button for the element with this id. Hidden until the script finds a clipboard. */
export const copyButton = (target: string, what: string): Raw =>
  html`<button type="button" class="copy" data-copy="${target}" aria-label="Copy ${what}" hidden>Copy</button>`;
