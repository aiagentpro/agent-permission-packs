// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 The awesome-agent-permissions Authors

// Regenerate the root README's generated regions and every pack README.
// With --check, write nothing and fail if a committed README is stale.
import { buildPackReadmes, buildRootReadme } from "./gen/readmes.js";

const check = process.argv.includes("--check");
const root = buildRootReadme(process.cwd(), check);
const packs = buildPackReadmes(process.cwd(), check);
const report = {
  written: [...root.written, ...packs.written],
  stale: [...root.stale, ...packs.stale],
};
if (check && report.stale.length) {
  console.error("READMEs are out of date. Run `make readme` and commit the result:");
  for (const s of report.stale) console.error(`  ${s}`);
  process.exit(1);
}
if (!check) console.log(`readme: ${report.written.length} file(s) changed`);
