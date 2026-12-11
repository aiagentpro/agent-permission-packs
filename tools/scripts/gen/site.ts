// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 The agent-permission-packs Authors

// The static site in site/dist: index with search, one page per pack, built from the pack views.
import { cpSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { decide } from "../../../src/core/decide.js";
import {
  CANONICAL_PROFILES,
  PROFILES,
  RISK_CLASSES,
  type RiskClass,
} from "../../../src/core/model.js";
import { loadTargets } from "../../../src/core/targets.js";
import { badgeFor, badgeJsonUrl, badgeMarkdown } from "./badges.js";
import {
  type CatalogEntry,
  type Coverage,
  STATUS_LABEL,
  coverage,
  isRisky,
  loadCatalog,
  loadSeed,
} from "./catalog.js";
import { type SiteConfig, loadSiteConfig } from "./config.js";
import {
  type RankedContributor,
  loadContributors,
  mergedPrsUrl,
  profileUrl,
  rankContributors,
} from "./contributors.js";
import { type Raw, copyButton, esc, html, page, raw, riskBar } from "./html.js";
import { sourceNote } from "./pack-readme.js";
import { type PackView, type TargetView, buildPackView, profileLine } from "./view.js";

export const CLASS_TEXT: Record<RiskClass, string> = {
  read: "Gets, lists, searches",
  write: "Creates and edits that can be undone",
  destructive: "Deletes, merges, force pushes, drops",
  privilege: "Changes who has access: keys, tokens, roles",
  egress: "Sends, posts, publishes or pays outside",
};

const statusPill = (e: CatalogEntry): Raw =>
  html`<span class="status status-${e.status}">${STATUS_LABEL[e.status]}</span>`;

/** A tool name that may wrap after each underscore. */
const toolName = (name: string): Raw => raw(name.split("_").map(esc).join("_<wbr>"));

const chip = (d: string): Raw => html`<span class="dec dec-${d}">${d}</span>`;

const md = (s: string): Raw =>
  // Pack notes and target notes are plain text with `code` spans and the odd [link](#anchor).
  raw(
    html`${s}`.__html
      .replace(/`([^`]+)`/g, "<code>$1</code>")
      .replace(/\[([^\]]+)\]\(#([a-z-]+)\)/g, '<a href="#$2">$1</a>')
      .replace(/(^|\s)_([^_<>]+)_(?=[\s.,;:]|$)/g, "$1<em>$2</em>"),
  );

/* ----------------------------------------------------------------------------- index */

export interface SearchEntry {
  id: string;
  name: string;
  status: string;
  tools: number;
  destructive: number;
  privilege: number;
  risky: boolean;
  href: string;
  /** Lower-case text the search box matches: id, name, packages and every tool name. */
  terms: string;
}

export const searchIndex = (entries: CatalogEntry[]): SearchEntry[] =>
  entries.map((e) => ({
    id: e.pack.id,
    name: e.name,
    status: e.status,
    tools: e.tools,
    destructive: e.counts.destructive,
    privilege: e.counts.privilege,
    risky: isRisky(e),
    href: `packs/${e.pack.id}/`,
    terms: [
      e.pack.id,
      e.name,
      ...e.pack.server.distributions.map((d) => d.package ?? d.image ?? d.url ?? d.repo ?? ""),
      ...Object.keys(e.pack.tools ?? {}),
    ]
      .join(" ")
      .toLowerCase(),
  }));

const packCard = (
  e: CatalogEntry,
): Raw => html`<li class="card" data-id="${e.pack.id}" data-status="${e.status}" data-risky="${String(isRisky(e))}">
<div class="card-top"><a class="card-link" href="packs/${e.pack.id}/"><span class="card-name">${e.name}</span></a>${statusPill(e)}</div>
<p class="card-id"><code>${e.pack.id}</code></p>
${riskBar(e.counts, e.tools)}
<p class="card-meta"><span>${e.tools} tools</span><span class="${e.counts.destructive ? "hot" : ""}">${e.counts.destructive} destructive</span><span class="${e.counts.privilege ? "hot" : ""}">${e.counts.privilege} privilege</span></p>
</li>`;

const matrix = (): Raw => html`<div class="table-wrap"><table class="matrix">
<caption class="sr-only">What each profile does with each class</caption>
<thead><tr><th scope="col">Class</th><th scope="col" class="hide-sm">Covers</th>${PROFILES.map((p) => html`<th scope="col">${p}</th>`)}</tr></thead>
<tbody>${RISK_CLASSES.map(
  (c) =>
    html`<tr><th scope="row"><span class="swatch c-${c}" aria-hidden="true"></span>${c}</th><td class="hide-sm">${CLASS_TEXT[c]}</td>${PROFILES.map(
      (p) => {
        const t = CANONICAL_PROFILES[p];
        const d = t.deny.includes(c) ? "deny" : t.ask.includes(c) ? "ask" : "allow";
        return html`<td>${chip(d)}</td>`;
      },
    )}</tr>`,
)}</tbody></table></div>`;

/** One example tool per class from a pack, with what each profile decides: the idea at a glance. */
export const ledgerRows = (e: CatalogEntry): { tool: string; cls: RiskClass }[] => {
  const tools = Object.entries(e.pack.tools ?? {}).sort(([a], [b]) => a.localeCompare(b));
  return RISK_CLASSES.flatMap((cls) => {
    const of = tools.filter(([, a]) => a.class === cls);
    const pick = [...of].sort(([a], [b]) => a.length - b.length || a.localeCompare(b))[0];
    return pick ? [{ tool: pick[0], cls }] : [];
  });
};

const ledger = (e: CatalogEntry): Raw => html`<figure class="ledger">
<figcaption><span>${e.name} pack</span><a href="packs/${e.pack.id}/">all ${e.tools} tools</a></figcaption>
<div class="table-wrap"><table>
<thead><tr><th scope="col">Tool</th>${PROFILES.map((p) => html`<th scope="col">${p}</th>`)}</tr></thead>
<tbody>${ledgerRows(e).map(
  (r) =>
    html`<tr><th scope="row"><code>${toolName(r.tool)}</code><span class="cls"><span class="swatch c-${r.cls}" aria-hidden="true"></span>${r.cls}</span></th>${PROFILES.map((p) => html`<td>${chip(decide(e.pack, p, r.tool).decision)}</td>`)}</tr>`,
)}</tbody>
</table></div>
</figure>`;

export const renderIndex = (
  entries: CatalogEntry[],
  cfg: SiteConfig,
  cov: Coverage | undefined,
): string => {
  const verified = entries.filter((e) => e.pack.status === "verified").length;
  const checked = entries.filter((e) => e.pack.status === "checked").length;
  const tools = entries.reduce((n, e) => n + e.tools, 0);
  const q = cfg.readme.quickstart;
  const command = `npx agent-permission-packs add ${q.pack} --profile ${q.profile} --target ${q.target}`;
  const sample = entries.find((e) => e.pack.id === q.pack);
  const body = html`<section class="hero" aria-labelledby="hero-h">
<div class="hero-main">
<p class="kicker">Permission packs for MCP servers</p>
<h1 id="hero-h">Least-privilege permissions for AI agents, <span>one ready-to-paste pack per tool.</span></h1>
<p class="lede">Every tool on a server is labelled with one of five risk classes. Pick a profile and paste the rules into Claude Code, Codex or Cursor, or load the Cedar and OPA policies into your gateway. The same test cases run against every output.</p>
<div class="cmd"><pre><code id="cmd-hero">${command}</code></pre>${copyButton("cmd-hero", "command")}</div>
<dl class="stats">
<div><dt>Packs</dt><dd>${entries.length}</dd></div>
<div><dt>Verified</dt><dd>${verified}</dd></div>
<div><dt>AI-checked</dt><dd>${checked}</dd></div>
<div><dt>Tools classed</dt><dd>${tools}</dd></div>
${cov ? html`<div><dt>Install coverage</dt><dd>${cov.percent}%</dd></div>` : ""}
</dl>
${cov ? html`<p class="fine">Verified packs cover ${cov.percent}% of servers in public MCP configs${cov.date ? ` (install scan of ${cov.date})` : ""}.</p>` : ""}
</div>
${sample ? ledger(sample) : ""}
</section>

<section class="block" aria-labelledby="classes-h">
<h2 id="classes-h"><span class="num">01</span>Five classes, three profiles</h2>
<p class="section-lede">A pack classes each tool once; profiles map classes to allow, ask or deny. No profile lets an agent change who has access without a person, and a tool the pack does not know yet is treated as destructive.</p>
${matrix()}
</section>

<section class="block" aria-labelledby="packs-h">
<h2 id="packs-h"><span class="num">02</span>Packs</h2>
<form class="filters" role="search" aria-label="Filter packs" data-filters hidden>
<div class="field field-q"><label for="q">Search servers, packages and tool names</label><input id="q" name="q" type="search" autocomplete="off" spellcheck="false" placeholder="github, delete_file, @scope/server"></div>
<fieldset class="field"><legend>Status</legend><div class="seg">
${[
  ["all", "All"],
  ["verified", "Verified"],
  ["checked", "AI-checked"],
  ["needs-review", "Needs review"],
  ["draft", "Draft"],
].map(
  ([v, l], i) =>
    html`<label><input type="radio" name="status" value="${v}"${raw(i === 0 ? " checked" : "")}><span>${l}</span></label>`,
)}
</div></fieldset>
<div class="field field-check"><label><input type="checkbox" id="risky" name="risky"><span>Has destructive or privilege tools</span></label></div>
</form>
<p class="count" id="count" aria-live="polite">${entries.length} packs</p>
<ol class="cards" id="cards">
${entries.map(packCard)}
</ol>
<p class="empty" id="empty" hidden>No pack matches. <a href="${cfg.repo_url}/issues/new/choose">Request a pack</a> or write one.</p>
</section>`;
  return page(
    {
      title: `${cfg.site_title}: ${cfg.site_description}`,
      description: cfg.site_description,
      base: "",
      current: "packs",
      body,
    },
    cfg,
  );
};

/* ----------------------------------------------------------------------------- pack page */

const codeBlock = (id: string, filename: string, content: string, what: string): Raw =>
  html`<div class="code">
<div class="code-head"><span class="code-name">out/${filename}</span><span class="code-actions"><a href="out/${filename}" download>Download</a>${copyButton(id, what)}</span></div>
<pre tabindex="0"><code id="${id}">${content.replace(/\n$/, "")}</code></pre>
</div>`;

const agentTarget = (
  t: TargetView,
  open: boolean,
): Raw => html`<details class="target"${raw(open ? " open" : "")}>
<summary><span class="target-name">${t.name}</span><span class="target-where">${[t.settings.project, t.settings.user].filter(Boolean).join(" or ")}</span></summary>
<div class="target-body">
${t.profiles.map(
  (p) => html`<div class="profile">
<h4>${p.profile}</h4>
<div class="cmd"><pre><code id="cmd-${t.id}-${p.profile}">${p.command}</code></pre>${copyButton(`cmd-${t.id}-${p.profile}`, `${t.name} ${p.profile} command`)}</div>
${codeBlock(`snip-${t.id}-${p.profile}`, p.filename, p.content, `${t.name} ${p.profile} snippet`)}
</div>`,
)}
<p class="fine">Format reference: <a href="${t.docs}">${t.docs}</a></p>
</div>
</details>`;

const gatewayTarget = (t: TargetView): Raw =>
  t.files.length
    ? html`<details class="target">
<summary><span class="target-name">${t.name}</span><span class="target-where">${t.files.length === 1 ? `out/${t.files[0]?.filename}` : `${t.files.length} files, one per profile`}</span></summary>
<div class="target-body">
<ul class="usage">${t.usage.map((u) => html`<li>${md(u)}</li>`)}</ul>
${t.files.map((f) => codeBlock(`file-${t.id}${f.profile ? `-${f.profile}` : ""}`, f.filename, f.content, `${t.name} policy${f.profile ? `, ${f.profile}` : ""}`))}
<p class="fine">Language reference: <a href="${t.docs}">${t.docs}</a></p>
</div>
</details>`
    : html``;

const toolsTable = (v: PackView): Raw => html`<div class="table-wrap"><table class="tools stack">
<caption class="sr-only">Every tool, its class and what each profile decides</caption>
<thead><tr><th scope="col">Tool</th><th scope="col">Class</th>${PROFILES.map((p) => html`<th scope="col">${p}</th>`)}<th scope="col">Notes</th></tr></thead>
<tbody>${v.tools.map(
  (t) => html`<tr>
<th scope="row" data-label="Tool"><code>${toolName(t.name)}</code></th>
<td data-label="Class"><span class="cls"><span class="swatch c-${t.class}" aria-hidden="true"></span>${t.class}</span></td>
${PROFILES.map((p) => html`<td class="d" data-label="${p}">${chip(t.decisions[p])}</td>`)}
<td data-label="Notes" class="notes">${md([t.notes ?? "", t.constrained ? "Has an argument constraint; see [Constraints](#constraints)." : "", sourceNote(t.source)].filter(Boolean).join(" "))}</td>
</tr>`,
)}</tbody></table></div>`;

export interface PackPageExtras {
  /** An extra section rendered before the licence. */
  extra?: Raw;
}

export const renderPackPage = (v: PackView, cfg: SiteConfig, x: PackPageExtras = {}): string => {
  const e = v.entry;
  const pack = e.pack;
  const agents = v.targets.filter((t) => t.kind === "agent");
  const gateways = v.targets.filter((t) => t.kind === "gateway");
  const banner =
    pack.status === "draft"
      ? html`<div class="banner banner-draft" role="note"><p><strong>Draft: not verified by a person.</strong> These classes come from automation (the server's tool annotations and naming heuristics). Review them before you rely on them; the CLI refuses drafts unless you pass <code>--allow-draft</code>.</p><p><a href="${cfg.repo_url}/blob/main/CONTRIBUTING.md">Verify this pack</a>: it is the most useful contribution you can make.</p></div>`
      : pack.status === "checked" && e.status !== "needs-review"
        ? html`<div class="banner banner-checked" role="note"><p><strong>AI-checked: not yet confirmed by a person.</strong> Every class was checked against the server's source with AI assistance (${pack.checked_against ?? ""}), and the tests cover every class. A maintainer has not confirmed each class yet; that is what <em>verified</em> means.</p><p><a href="${cfg.repo_url}/blob/main/CONTRIBUTING.md">Confirm the classes</a> to make this pack verified.</p></div>`
        : e.status === "needs-review"
          ? html`<div class="banner banner-review" role="note"><p><strong>Needs review.</strong> The server added ${e.drift.length} tool(s) since this pack was verified: ${e.drift.map((d, i) => html`${i ? ", " : ""}<code>${d}</code>`)}. Until a person classes them they are treated as destructive.</p></div>`
          : html``;
  const body = html`<nav class="crumbs" aria-label="Breadcrumb"><a href="../../">Packs</a><span aria-hidden="true">/</span><span aria-current="page">${e.name}</span></nav>
<header class="pack-head">
<p class="kicker">MCP server pack</p>
<div class="pack-title"><h1>${e.name}</h1>${statusPill(e)}</div>
${banner}
${riskBar(e.counts, e.tools, true)}
<ul class="legend">${RISK_CLASSES.map((c) => html`<li><span class="swatch c-${c}" aria-hidden="true"></span>${e.counts[c]} ${c}</li>`)}</ul>
<dl class="facts">
<div><dt>Pack id</dt><dd><code>${pack.id}</code></dd></div>
<div><dt>Server</dt><dd>${pack.server.distributions.map((d, i) => html`${i ? raw("<br>") : ""}${d.type} <code>${d.package ?? d.image ?? d.url ?? d.repo ?? d.command ?? ""}</code>${d.versions ? ` ${d.versions}` : ""}`)}</dd></div>
${pack.homepage ? html`<div><dt>Homepage</dt><dd><a href="${pack.homepage}">${pack.homepage.replace(/^https:\/\//, "")}</a></dd></div>` : ""}
${pack.verified_by_tests ? html`<div><dt>Verified by</dt><dd>behaviour tests on the real server (<a href="${cfg.repo_url}/blob/main/${e.dir}/behaviour.yaml">evidence</a>)</dd></div>` : ""}
${pack.verified_by?.length ? html`<div><dt>${pack.verified_by_tests ? "Confirmed by" : "Verified by"}</dt><dd>${pack.verified_by.map((h, i) => html`${i ? ", " : ""}<a href="https://github.com/${h}">@${h}</a>`)}</dd></div>` : ""}
</dl>
</header>

<section class="block" id="install" aria-labelledby="install-h">
<h2 id="install-h"><span class="num">01</span>Install</h2>
<p class="section-lede">Pick your agent, then a profile. The CLI shows a diff of your settings file before it writes anything, or copy the snippet and paste it yourself.</p>
<div class="table-wrap"><table class="profiles">
<caption class="sr-only">What each profile allows</caption>
<thead><tr><th scope="col">Profile</th><th scope="col">What the agent may do</th></tr></thead>
<tbody>${v.profiles.map((p) => html`<tr><th scope="row"><code>${p.profile}</code></th><td>${profileLine(p)}</td></tr>`)}</tbody>
</table></div>
<h3>Agents</h3>
${agents.map((t, i) => agentTarget(t, i === 0))}
<h3>Gateways</h3>
${gateways.map(gatewayTarget)}
</section>

<section class="block" id="tools" aria-labelledby="tools-h">
<h2 id="tools-h"><span class="num">02</span>Tools</h2>
${toolsTable(v)}
</section>

${
  v.constraints.length
    ? html`<section class="block" id="constraints" aria-labelledby="constraints-h">
<h2 id="constraints-h"><span class="num">03</span>Constraints</h2>
<p class="section-lede">Agent settings files cannot inspect tool arguments, so these rules need a gateway. Agents fall back to the tool's class decision.</p>
<div class="table-wrap"><table class="stack">
<caption class="sr-only">Argument constraints</caption>
<thead><tr><th scope="col">Tool</th><th scope="col">Argument</th><th scope="col">Rule</th><th scope="col">Enforced by</th></tr></thead>
<tbody>${v.constraints.map((c) => html`<tr><th scope="row" data-label="Tool"><code>${c.tool}</code></th><td data-label="Argument"><code>${c.arg}</code></td><td data-label="Rule">${c.rule}</td><td data-label="Enforced by"><span class="tag">needs a gateway</span> ${c.enforcedBy.join(", ") || "none yet"}</td></tr>`)}</tbody>
</table></div>
</section>`
    : ""
}

<section class="block" id="limits" aria-labelledby="limits-h">
<h2 id="limits-h"><span class="num">${v.constraints.length ? "04" : "03"}</span>Known limits by target</h2>
<div class="limits">${v.targets
    .filter((t) => t.limits.length)
    .map(
      (t) =>
        html`<div><h3>${t.name}</h3><ul>${t.limits.map((l) => html`<li>${md(l)}</li>`)}</ul></div>`,
    )}</div>
</section>

<section class="block" id="downloads" aria-labelledby="downloads-h">
<h2 id="downloads-h"><span class="num">${v.constraints.length ? "05" : "04"}</span>Downloads</h2>
<ul class="files">${v.files.map((f) => html`<li><a href="out/${f.filename}" download>${f.filename}</a></li>`)}<li><a href="${cfg.repo_url}/blob/main/${e.dir}/pack.yaml">pack.yaml</a> <span class="fine">source, on GitHub</span></li></ul>
</section>
${
  pack.status === "verified"
    ? html`<section class="block" id="badge" aria-labelledby="badge-h">
<h2 id="badge-h"><span class="num">${v.constraints.length ? "06" : "05"}</span>Badge for server authors</h2>
<p class="section-lede">Show that this server has a verified least-privilege pack. The badge reads <em>${cfg.badges.verified.message}</em>, and turns to <em>${cfg.badges.needs_review.message}</em> while the server has tools nobody has classed yet. It is served from <a href="../../badges/${pack.id}.json">this site</a> in the shields.io endpoint format.</p>
<div class="code"><div class="code-head"><span class="code-name">README.md</span><span class="code-actions">${copyButton("badge-md", "badge Markdown")}</span></div><pre tabindex="0"><code id="badge-md">${badgeMarkdown(pack.id, cfg)}</code></pre></div>
<p class="fine">Endpoint: <code>${badgeJsonUrl(pack.id, cfg)}</code></p>
</section>`
    : ""
}
${x.extra ?? ""}
<section class="block closing" aria-label="Licence and enforcement">
<p>This pack's data is dedicated to the public domain under <a href="${cfg.repo_url}/blob/main/packs/LICENSE">CC0 1.0</a>: copy it, embed it, ship it.</p>
<p><strong>Central enforcement.</strong> These rules live in each agent's settings. KeyValet (coming soon) enforces the same packs centrally for every agent, adds approvals for risky calls and keeps an audit log, and holds the real credentials so agents never see them.</p>
</section>`;
  return page(
    {
      title: `${e.name} permissions: ${cfg.site_title}`,
      description: `Least-privilege permissions for the ${e.name} MCP server: ${e.tools} tools, ${e.counts.destructive} destructive, ${e.counts.privilege} privilege.`,
      base: "../../",
      body,
    },
    cfg,
  );
};

/* ----------------------------------------------------------------------------- leaderboard */

export const renderLeaderboard = (ranked: RankedContributor[], cfg: SiteConfig): string => {
  const body = html`<header class="pack-head">
<p class="kicker">Contributors</p>
<div class="pack-title"><h1>Leaderboard</h1></div>
<p class="section-lede">Points for packs drafted and verified, server authors verifying their own packs, drift fixes and test cases, awarded when a pull request merges. Ties go to more packs verified, then more packs drafted. Only public GitHub handles are stored.</p>
</header>
<section class="block" aria-labelledby="board-h">
<h2 id="board-h" class="sr-only">Ranking</h2>
${
  ranked.length
    ? html`<div class="table-wrap"><table class="board stack">
<caption class="sr-only">Contributors ranked by points</caption>
<thead><tr><th scope="col" class="n">Rank</th><th scope="col">Contributor</th><th scope="col" class="n">Points</th><th scope="col" class="n">Verified</th><th scope="col" class="n">Drafted</th><th scope="col">Last contribution</th><th scope="col">Pull requests</th></tr></thead>
<tbody>${ranked.map(
        (c) => html`<tr>
<td class="n rank" data-label="Rank">${c.rank}</td>
<th scope="row" data-label="Contributor"><a href="${profileUrl(c.handle)}">@${c.handle}</a></th>
<td class="n" data-label="Points">${c.points}</td>
<td class="n" data-label="Verified">${c.packs_verified}</td>
<td class="n" data-label="Drafted">${c.packs_drafted}</td>
<td data-label="Last contribution">${c.last_contribution}</td>
<td data-label="Pull requests"><a href="${mergedPrsUrl(c.handle, cfg)}">Merged PRs<span class="sr-only"> by ${c.handle}</span></a></td>
</tr>`,
      )}</tbody></table></div>`
    : html`<p class="empty">No contributions recorded yet. <a href="${cfg.repo_url}/blob/main/CONTRIBUTING.md">Verify a draft pack</a> to be first on the board.</p>`
}
</section>`;
  return page(
    {
      title: `Leaderboard: ${cfg.site_title}`,
      description: "Contributors to agent-permission-packs, ranked by points.",
      base: "../",
      current: "leaderboard",
      body,
    },
    cfg,
  );
};

/* ----------------------------------------------------------------------------- build */

export interface SiteReport {
  files: string[];
}

export const buildSite = (root: string, outDir: string): SiteReport => {
  const cfg = loadSiteConfig(root);
  const seed = loadSeed(join(root, cfg.seed_file));
  const entries = loadCatalog(root, seed);
  const targets = loadTargets(join(root, "targets.yaml"));
  rmSync(outDir, { recursive: true, force: true });
  const files: string[] = [];
  const write = (rel: string, content: string) => {
    const path = join(outDir, rel);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, content);
    files.push(rel);
  };
  cpSync(join(root, "site", "assets"), join(outDir, "assets"), { recursive: true });
  write(".nojekyll", "");
  write("index.html", renderIndex(entries, cfg, coverage(entries, seed)));
  write("search-index.json", `${JSON.stringify(searchIndex(entries))}\n`);
  write("leaderboard/index.html", renderLeaderboard(rankContributors(loadContributors(root)), cfg));
  for (const e of entries) {
    const v = buildPackView(e, targets);
    write(`packs/${e.pack.id}/index.html`, renderPackPage(v, cfg));
    for (const f of v.files) write(`packs/${e.pack.id}/out/${f.filename}`, f.content);
    const badge = badgeFor(e, cfg);
    if (badge) write(`badges/${e.pack.id}.json`, `${JSON.stringify(badge)}\n`);
  }
  return { files };
};
