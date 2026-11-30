// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 The awesome-agent-permissions Authors

// Build the static site into site/dist (or the folder given with --out).
import { join } from "node:path";
import { buildSite } from "./gen/site.js";

const i = process.argv.indexOf("--out");
const out = i > 0 && process.argv[i + 1] ? (process.argv[i + 1] as string) : join("site", "dist");
const report = buildSite(process.cwd(), out);
console.log(`site: ${report.files.length} file(s) in ${out}`);
