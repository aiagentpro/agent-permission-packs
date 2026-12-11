// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 The agent-permission-packs Authors

// Compile every pack into packs/<kind>/<id>/out/, write its README.md next to pack.yaml, and
// rebuild the plugin decision table and hook (plugins/agent-permission-packs/hook).
// With --check, fail if committed files are stale.
import { buildAll } from "../../src/compilers/compile.js";
import { COMPILERS } from "../../src/compilers/index.js";
import { buildPackReadmes } from "./gen/readmes.js";
import { buildPlugin } from "./plugin.js";

const check = process.argv.includes("--check");
const report = buildAll(process.cwd(), COMPILERS, check);
if (!report.errors.length) {
  const readmes = buildPackReadmes(process.cwd(), check);
  report.written.push(...readmes.written);
  report.stale.push(...readmes.stale);
  const plugin = await buildPlugin(process.cwd(), check);
  report.written.push(...plugin.written);
  report.stale.push(...plugin.stale);
}
for (const e of report.errors) console.error(e);
if (check && report.stale.length) {
  console.error("Compiled outputs are out of date. Run `npm run compile` and commit the result:");
  for (const s of report.stale) console.error(`  ${s}`);
}
if (!check) console.log(`compiled: ${report.written.length} file(s) changed`);
process.exit(report.errors.length || (check && report.stale.length) ? 1 : 0);
