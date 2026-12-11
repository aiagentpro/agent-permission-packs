// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 The agent-permission-packs Authors

import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export class OpaMissingError extends Error {}

const here = dirname(fileURLToPath(import.meta.url));

/** OPA binary: $OPA_BIN, then .tools/opa (tools/scripts/install-opa.sh), then opa on PATH. */
export const opaBinary = (): string => {
  if (process.env.OPA_BIN) return process.env.OPA_BIN;
  for (const p of [join(here, "../../.tools/opa"), join(here, "../../../.tools/opa")])
    if (existsSync(p)) return p;
  try {
    execFileSync("opa", ["version"], { stdio: "ignore" });
    return "opa";
  } catch {
    throw new OpaMissingError(
      "OPA is not installed; run sh tools/scripts/install-opa.sh or set OPA_BIN",
    );
  }
};

export const opaAvailable = (): boolean => {
  try {
    opaBinary();
    return true;
  } catch {
    return false;
  }
};

const withFile = <T>(content: string, fn: (path: string) => T): T => {
  const dir = mkdtempSync(join(tmpdir(), "aap-rego-"));
  const path = join(dir, "policy.rego");
  writeFileSync(path, content);
  try {
    return fn(path);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};

/** Evaluate a query against a policy with an input document. */
export const opaEval = (content: string, query: string, input: unknown): unknown =>
  withFile(content, (path) => {
    const out = execFileSync(
      opaBinary(),
      ["eval", "--format", "json", "--stdin-input", "-d", path, query],
      {
        input: JSON.stringify(input),
        encoding: "utf8",
      },
    );
    const parsed = JSON.parse(out) as { result?: { expressions: { value: unknown }[] }[] };
    return parsed.result?.[0]?.expressions[0]?.value;
  });

/** `opa check --strict`; returns error output, empty when the policy is valid. */
export const opaCheck = (content: string): string =>
  withFile(content, (path) => {
    try {
      execFileSync(opaBinary(), ["check", "--strict", path], { encoding: "utf8", stdio: "pipe" });
      return "";
    } catch (e) {
      return String((e as { stdout?: string; stderr?: string }).stderr ?? e);
    }
  });

/** `opa fmt --diff`; returns the diff, empty when the file is already formatted. */
export const opaFmtDiff = (content: string): string =>
  withFile(content, (path) =>
    execFileSync(opaBinary(), ["fmt", "--diff", path], { encoding: "utf8" }),
  );
