// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 The agent-permission-packs Authors

import { existsSync, mkdtempSync, readFileSync, readdirSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, sep } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { buildAll } from "../../../src/compilers/compile.js";
import { COMPILERS } from "../../../src/compilers/index.js";
import { entry, fixtureRepo, makePack } from "./__fixtures__/packs.js";
import { loadCatalog } from "./catalog.js";
import { esc, html, raw } from "./html.js";
import { buildSite, ledgerRows, searchIndex } from "./site.js";

const walk = (dir: string): string[] =>
  readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? walk(p) : [p];
  });

const rel = (root: string, p: string) => relative(root, p).split(sep).join("/");

/** Every href and src in a page that points inside the site, resolved to a file path. */
const localLinks = (out: string, file: string): { raw: string; path: string }[] => {
  const text = readFileSync(file, "utf8");
  return [...text.matchAll(/\s(?:href|src)="([^"]*)"/g)]
    .map((m) => (m[1] ?? "").replace(/&amp;/g, "&"))
    .filter((u) => !/^(https?:|mailto:|#)/.test(u))
    .map((u) => {
      const clean = u.split(/[?#]/)[0] ?? "";
      let path = join(dirname(file), clean);
      if (clean === "" || clean.endsWith("/")) path = join(path, "index.html");
      return { raw: `${rel(out, file)} -> ${u}`, path };
    });
};

describe("static site", () => {
  let root: string;
  let out: string;
  let files: string[];

  beforeAll(() => {
    root = fixtureRepo();
    buildAll(root, COMPILERS);
    out = mkdtempSync(join(tmpdir(), "aap-site-"));
    buildSite(root, out);
    files = walk(out).map((f) => rel(out, f));
  });

  it("builds an index, a search index, the assets and .nojekyll", () => {
    for (const f of [
      "index.html",
      "search-index.json",
      "assets/style.css",
      "assets/app.js",
      ".nojekyll",
    ])
      expect(files).toContain(f);
  });

  it("has a page for every pack, with every out/ file downloadable", () => {
    const entries = loadCatalog(root);
    expect(entries.length).toBeGreaterThan(1);
    const index = readFileSync(join(out, "index.html"), "utf8");
    for (const e of entries) {
      expect(files).toContain(`packs/${e.pack.id}/index.html`);
      expect(index).toContain(`href="packs/${e.pack.id}/"`);
      const page = readFileSync(join(out, "packs", e.pack.id, "index.html"), "utf8");
      const outs = readdirSync(join(root, e.dir, "out"));
      expect(outs.length).toBeGreaterThan(0);
      for (const name of outs) {
        expect(page).toContain(`href="out/${name}" download`);
        expect(files).toContain(`packs/${e.pack.id}/out/${name}`);
      }
    }
  });

  it("resolves every link between pages", () => {
    const broken = files
      .filter((f) => f.endsWith(".html"))
      .flatMap((f) => localLinks(out, join(out, f)))
      .filter((l) => !existsSync(l.path))
      .map((l) => l.raw);
    expect(broken).toEqual([]);
  });

  it("loads nothing from other sites: no external scripts, styles, fonts or analytics", () => {
    for (const f of files.filter((x) => x.endsWith(".html"))) {
      const text = readFileSync(join(out, f), "utf8");
      expect(text).not.toMatch(/<script[^>]+src="https?:/);
      expect(text).not.toMatch(/<link[^>]+href="https?:[^"]*"[^>]*rel="stylesheet"/);
      expect(text).not.toMatch(/<link[^>]+rel="stylesheet"[^>]+href="https?:/);
      expect(text).not.toMatch(/<script>(?!<\/script>)/);
      expect(text).toContain("script-src 'self'");
      expect(text).not.toMatch(/\sstyle="/);
    }
    const js = readFileSync(join(out, "assets", "app.js"), "utf8");
    expect(js).not.toMatch(/https?:\/\//);
    expect(js).not.toMatch(/document\.cookie|localStorage|sessionStorage/);
    const css = readFileSync(join(out, "assets", "style.css"), "utf8");
    expect(css).not.toMatch(/@import|url\(/);
  });

  it("meets basic accessibility checks on every page", () => {
    for (const f of files.filter((x) => x.endsWith(".html"))) {
      const text = readFileSync(join(out, f), "utf8");
      expect(text, f).toMatch(/<html lang="en">/);
      expect(text, f).toMatch(
        /<meta name="viewport" content="width=device-width, initial-scale=1">/,
      );
      expect(text, f).toContain('<a class="skip" href="#main">');
      expect(text, f).toContain('<main id="main"');
      expect((text.match(/<h1[\s>]/g) ?? []).length, f).toBe(1);
      // Every form control has a label.
      for (const m of text.matchAll(/<input([^>]*)>/g)) {
        const attrs = m[1] ?? "";
        const id = /\sid="([^"]+)"/.exec(attrs)?.[1];
        const before = text.slice(Math.max(0, (m.index ?? 0) - 200), m.index);
        const wrapped = /<label>(?:(?!<\/label>).)*$/s.test(before);
        expect(wrapped || (id !== undefined && text.includes(`for="${id}"`)), `${f}: ${m[0]}`).toBe(
          true,
        );
      }
      // Every chart has a text alternative and every id is unique.
      for (const m of text.matchAll(/<svg class="riskbar[^>]*>/g))
        expect(m[0]).toMatch(/aria-label="[^"]+"/);
      const ids = [...text.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]);
      expect(new Set(ids).size, f).toBe(ids.length);
    }
    const css = readFileSync(join(out, "assets", "style.css"), "utf8");
    // Filtering hides cards with the hidden attribute, so it must beat display rules.
    expect(css).toMatch(/\[hidden\]\s*\{\s*display: none !important;/);
    expect(css).toContain(":focus-visible");
    expect(css).toContain("prefers-color-scheme: dark");
  });

  it("marks draft pages with a banner and gives copy buttons a target", () => {
    const draft = readFileSync(join(out, "packs", "draft", "index.html"), "utf8");
    expect(draft).toContain('class="banner banner-draft" role="note"');
    expect(draft).toContain("--allow-draft");
    const verified = readFileSync(join(out, "packs", "fixture", "index.html"), "utf8");
    expect(verified).not.toContain("banner-draft");
    for (const page of [draft, verified]) {
      const targets = [...page.matchAll(/data-copy="([^"]+)"/g)].map((m) => m[1]);
      expect(targets.length).toBeGreaterThan(12);
      for (const t of targets) expect(page).toContain(`id="${t}"`);
    }
  });
});

describe("search index", () => {
  it("covers every pack and finds packs by tool name", () => {
    const idx = searchIndex([
      entry(makePack("one", "verified", { delete_everything: { class: "destructive" } })),
      entry(makePack("two", "draft")),
    ]);
    expect(idx.map((e) => e.id)).toEqual(["one", "two"]);
    expect(idx[0]).toMatchObject({ status: "verified", risky: true, href: "packs/one/" });
    expect(idx[0]?.terms).toContain("delete_everything");
    expect(idx[0]?.terms).toContain("@example/one-mcp");
    expect(idx[1]?.risky).toBe(false);
  });

  it("picks one short example tool per class for the front page", () => {
    const rows = ledgerRows(
      entry(
        makePack("x", "draft", {
          get_a_long_thing: { class: "read" },
          get: { class: "read" },
          drop: { class: "destructive" },
        }),
      ),
    );
    expect(rows).toEqual([
      { tool: "get", cls: "read" },
      { tool: "drop", cls: "destructive" },
    ]);
  });
});

describe("html helper", () => {
  it("escapes interpolated values unless they are raw", () => {
    expect(esc(`<a href="x">'&'</a>`)).toBe(
      "&lt;a href=&quot;x&quot;&gt;&#39;&amp;&#39;&lt;/a&gt;",
    );
    expect(html`<p>${"<b>"}${raw("<i>")}${["<", raw(">")]}</p>`.__html).toBe(
      "<p>&lt;b&gt;<i>&lt;></p>",
    );
  });
});
