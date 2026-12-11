// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 The agent-permission-packs Authors

// Validate contributors.json against schema/contributors.schema.json. Exits 1 on any problem.
import { readFileSync } from "node:fs";
import { validateContributors } from "./gen/contributors.js";

const problems = validateContributors(
  JSON.parse(readFileSync(".github/contributors.json", "utf8")),
);
for (const p of problems) console.error(`contributors.json: ${p}`);
if (problems.length) process.exit(1);
console.log("contributors.json: valid");
