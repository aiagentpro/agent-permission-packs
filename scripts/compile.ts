// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 The awesome-agent-permissions Authors

// Compile every pack into packs/<kind>/<id>/out/. With --check, fail if committed files are stale.
import { buildAll } from "../compilers/compile.js";
import { COMPILERS } from "../compilers/index.js";

const check = process.argv.includes("--check");
const report = buildAll(process.cwd(), COMPILERS, check);
for (const e of report.errors) console.error(e);
if (check && report.stale.length) {
  console.error("Compiled outputs are out of date. Run `npm run compile` and commit the result:");
  for (const s of report.stale) console.error(`  ${s}`);
}
if (!check) console.log(`compiled: ${report.written.length} file(s) changed`);
process.exit(report.errors.length || (check && report.stale.length) ? 1 : 0);
