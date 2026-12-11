// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 The agent-permission-packs Authors

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { parse as parseYaml } from "yaml";
import { actionsOf } from "../../src/core/model.js";
import { listPackDirs, loadPackDir } from "../../src/core/packs.js";

const root = fileURLToPath(new URL("..", import.meta.url));

describe("behaviour-test evidence", () => {
  it("backs every tool marked source: tested with a confirmed result for the same class", () => {
    const problems: string[] = [];
    for (const dir of listPackDirs(root)) {
      const pack = loadPackDir(dir).pack;
      if (!pack) continue;
      const tested = Object.entries(actionsOf(pack)).filter(([, a]) => a.source === "tested");
      if (!tested.length) continue;
      const file = join(dir, "behaviour.yaml");
      if (!existsSync(file)) {
        problems.push(`${pack.id}: tools marked tested but no behaviour.yaml`);
        continue;
      }
      const ev = parseYaml(readFileSync(file, "utf8")) as {
        tools: Record<string, { class: string; result: string }>;
      };
      for (const [name, a] of tested) {
        const e = ev.tools?.[name];
        if (!e || e.result !== "confirmed" || e.class !== a.class)
          problems.push(`${pack.id}.${name}: no confirmed behaviour test for class ${a.class}`);
      }
    }
    expect(problems).toEqual([]);
  });
});
