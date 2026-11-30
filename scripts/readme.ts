// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 The awesome-agent-permissions Authors

// Regenerate the root README's generated regions. With --check, fail if the committed README is stale.
import { buildRootReadme } from "./gen/readmes.js";

const check = process.argv.includes("--check");
const report = buildRootReadme(process.cwd(), check);
if (check && report.stale.length) {
  console.error("README.md is out of date. Run `make readme` and commit the result:");
  for (const s of report.stale) console.error(`  ${s}`);
  process.exit(1);
}
if (!check) console.log(`readme: ${report.written.length} file(s) changed`);
