// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 The awesome-agent-permissions Authors

// Builds the npm package (prepack) and checks it against the size budget in config/cli.yaml.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { loadConfig, packageRoot } from "./package.js";

interface PackResult {
  size: number;
  unpackedSize: number;
  entryCount: number;
  files: { path: string }[];
}

const config = loadConfig("cli.yaml");
const budget = config.package_budget as {
  max_packed_bytes: number;
  max_unpacked_bytes: number;
  max_files: number;
};
const timeout = config.package_check_timeout_ms as number;

describe("npm package", () => {
  let pack: PackResult | undefined;
  const packed = (): PackResult => {
    if (!pack) {
      const npm = process.platform === "win32" ? "npm.cmd" : "npm";
      const out = execFileSync(npm, ["pack", "--dry-run", "--json", "--loglevel=error"], {
        cwd: packageRoot(),
        encoding: "utf8",
        shell: process.platform === "win32",
        timeout,
      });
      // prepack output (the build) can precede the JSON; the JSON array starts at the first "[".
      pack = (JSON.parse(out.slice(out.indexOf("["))) as PackResult[])[0] as PackResult;
    }
    return pack;
  };

  it(
    "stays within the size budget",
    () => {
      const p = packed();
      expect(p.size).toBeLessThanOrEqual(budget.max_packed_bytes);
      expect(p.unpackedSize).toBeLessThanOrEqual(budget.max_unpacked_bytes);
      expect(p.entryCount).toBeLessThanOrEqual(budget.max_files);
    },
    timeout,
  );

  it(
    "ships the bin, config, schemas and packs, and no tests, fixtures or sources",
    () => {
      const files = packed().files.map((f) => f.path);
      const bin = (
        JSON.parse(readFileSync(`${packageRoot()}/package.json`, "utf8")) as {
          bin: Record<string, string>;
        }
      ).bin["awesome-agent-permissions"];
      expect(files).toContain(bin);
      expect(files).toContain("config/cli.yaml");
      expect(files).toContain("schema/pack.schema.json");
      expect(files).toContain("packs/LICENSE");
      expect(files.filter((f) => /\.test\.|__fixtures__|__golden__|\.ts$/.test(f))).toEqual([]);
    },
    timeout,
  );
});
