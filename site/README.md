# Site

The static pack directory, generated from `packs/` and deployed to GitHub Pages by `.github/workflows/pages.yml` on every push to `main`.

```sh
make site          # builds site/dist (gitignored)
python3 -m http.server -d site/dist   # any static server; search needs http, not file://
```

- `assets/` holds the only hand-written files: `style.css`, `app.js` (copy buttons and search) and the icon. Plain HTML, CSS and a little JavaScript: no framework, no CDN, no analytics, no cookies, no third-party requests. A Content-Security-Policy on every page allows scripts and styles from the site itself only.
- The generator is `tools/scripts/gen/site.ts`. Pack pages use the same view of each pack as the pack READMEs (`tools/scripts/gen/view.ts`), so the two never disagree.
- Settings such as the title, base URL and badge colours are in `config/site.yaml`.
