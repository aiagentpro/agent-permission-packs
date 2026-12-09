// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 The agent-permission-packs Authors

import { readFileSync } from "node:fs";
import { basename, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import * as Ajv2020Module from "ajv/dist/2020.js";
import type { ErrorObject } from "ajv/dist/2020.js";
import semver from "semver";
import { parse as parseYaml } from "yaml";
import {
  CANONICAL_PROFILES,
  PROFILES,
  type Pack,
  RISK_CLASSES,
  STRICTNESS,
  actionsOf,
  constraintArgs,
} from "./model.js";
import { classDecision } from "./profiles.js";

export interface Issue {
  file: string;
  path: string;
  message: string;
}

export const formatIssue = (i: Issue): string => `${i.file}: ${i.path || "(root)"}: ${i.message}`;

const here = dirname(fileURLToPath(import.meta.url));
const schemaPath = (name: string): string => {
  // Works from source (core/) and from the build (dist/core/).
  for (const base of [`${here}/../schema`, `${here}/../../schema`]) {
    try {
      readFileSync(`${base}/${name}`);
      return `${base}/${name}`;
    } catch {
      /* try next */
    }
  }
  throw new Error(`schema ${name} not found`);
};

// ajv ships CommonJS; under NodeNext the class sits on .default.
const Ajv2020 = (Ajv2020Module as unknown as { default: typeof Ajv2020Module.Ajv2020 }).default;
const ajv = new Ajv2020({
  allErrors: true,
  strict: true,
  strictRequired: false,
  allowUnionTypes: true,
});

export const loadSchema = (name: string) =>
  ajv.compile(JSON.parse(readFileSync(schemaPath(name), "utf8")));

const packSchema = loadSchema("pack.schema.json");

const dotted = (instancePath: string): string =>
  instancePath
    .split("/")
    .filter(Boolean)
    .map((s) => s.replace(/~1/g, "/").replace(/~0/g, "~"))
    .join(".");

const classList = RISK_CLASSES.join(", ");

/** Turn ajv errors into messages a pack author can act on. */
export const friendlyErrors = (file: string, errors: ErrorObject[]): Issue[] => {
  const out: Issue[] = [];
  const seen = new Set<string>();
  for (const e of errors) {
    if (e.keyword === "if" || e.keyword === "allOf") continue;
    let path = dotted(e.instancePath);
    let message: string;
    switch (e.keyword) {
      case "required": {
        const missing = (e.params as { missingProperty: string }).missingProperty;
        message =
          missing === "class"
            ? `missing class; one of ${classList}`
            : `missing required field '${missing}'`;
        break;
      }
      case "additionalProperties":
        message = `unknown field '${(e.params as { additionalProperty: string }).additionalProperty}'`;
        break;
      case "enum": {
        const allowed = (e.params as { allowedValues: unknown[] }).allowedValues;
        message = `must be one of ${allowed.join(", ")}`;
        break;
      }
      case "propertyNames":
        path = path ? `${path}.${(e.params as { propertyName: string }).propertyName}` : path;
        message = "invalid name";
        break;
      case "not":
        message =
          "contains a field that is not allowed here (mcp packs use tools, cli packs use commands; remote servers have no versions)";
        break;
      default:
        message = e.message ?? "invalid";
    }
    const key = `${path}|${message}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ file, path, message });
  }
  return out;
};

const PEP440 =
  /^\s*(~=|===|==|!=|<=|>=|<|>)\s*[0-9A-Za-z.*+!-]+(\s*,\s*(~=|===|==|!=|<=|>=|<|>)\s*[0-9A-Za-z.*+!-]+)*\s*$/;

/** Rules JSON Schema cannot express. Assumes the pack already passed the schema. */
export const lintPack = (file: string, pack: Pack): Issue[] => {
  const issues: Issue[] = [];
  const add = (path: string, message: string) => issues.push({ file, path, message });

  pack.server.distributions.forEach((d, i) => {
    if (!d.versions) return;
    const ok = d.type === "pypi" ? PEP440.test(d.versions) : semver.validRange(d.versions) !== null;
    if (!ok)
      add(
        `server.distributions.${i}.versions`,
        `'${d.versions}' is not a valid ${d.type === "pypi" ? "PEP 440 specifier" : "semver range"}`,
      );
  });

  if (pack.profiles) {
    for (const name of PROFILES) {
      const p = pack.profiles[name];
      for (const cls of RISK_CLASSES) {
        const count = (["allow", "ask", "deny"] as const).filter((k) => p[k]?.includes(cls)).length;
        if (count !== 1) {
          add(
            `profiles.${name}`,
            count === 0
              ? `class '${cls}' is not placed; put it in allow, ask or deny`
              : `class '${cls}' is placed ${count} times; place it exactly once`,
          );
          continue;
        }
        const mine = classDecision(p, cls);
        const canon = classDecision(CANONICAL_PROFILES[name], cls);
        if (mine && canon && STRICTNESS[mine] < STRICTNESS[canon])
          add(
            `profiles.${name}`,
            `'${cls}' is ${mine} but the canonical ${name} profile says ${canon}; profiles may be stricter, never looser`,
          );
      }
    }
  }

  const actions = actionsOf(pack);
  if (pack.status === "verified") {
    // drift: added after verification and pending review (the pack shows "needs review");
    // no source: packs from before sources were recorded.
    const automated = new Set(["assisted", "annotation", "heuristic", "default", "tools-json"]);
    const unverified = Object.entries(actions)
      .filter(([, a]) => a.source !== undefined && automated.has(a.source))
      .map(([n, a]) => `${n} (${a.source ?? "no source"})`);
    if (unverified.length)
      add(
        "status",
        `a verified pack needs every tool confirmed by a person (source: human) or by a behaviour test (source: tested): ${unverified.join(", ")}`,
      );
    const sources = Object.values(actions).map((a) => a.source);
    if (sources.includes("tested") && !pack.verified_by_tests)
      add(
        "verified_by_tests",
        "set verified_by_tests: true when tools are verified by behaviour tests",
      );
    if (sources.includes("human") && !pack.verified_by?.length)
      add("verified_by", "name the person who confirmed the tools marked source: human");
  }
  if (pack.status === "checked") {
    // A tool a behaviour test confirmed (tested) was checked more closely than against the source.
    const unchecked = Object.entries(actions)
      .filter(([, a]) => a.source !== "assisted" && a.source !== "human" && a.source !== "tested")
      .map(([n, a]) => `${n} (${a.source ?? "no source"})`);
    if (unchecked.length)
      add(
        "status",
        `a checked pack needs every tool checked against the source: ${unchecked.join(", ")}; set source: assisted (or human) once checked`,
      );
  }
  for (const [tool, c] of Object.entries(pack.constraints ?? {})) {
    if (!(tool in actions)) add(`constraints.${tool}`, `no tool named '${tool}' in this pack`);
    for (const [arg, rule] of constraintArgs(c)) {
      if (rule.matches !== undefined) {
        try {
          new RegExp(rule.matches);
        } catch {
          add(
            `constraints.${tool}.${arg}.matches`,
            `'${rule.matches}' is not a valid regular expression`,
          );
        }
      }
    }
  }
  return issues;
};

/** Validate a parsed pack object. Returns the typed pack when there are no issues. */
export const validatePack = (file: string, data: unknown): { pack?: Pack; issues: Issue[] } => {
  if (!packSchema(data)) return { issues: friendlyErrors(file, packSchema.errors ?? []) };
  const pack = data as Pack;
  const issues = lintPack(file, pack);
  return issues.length ? { issues } : { pack, issues };
};

/** Read and validate a pack.yaml. The folder name must match the pack id. */
export const loadPackFile = (file: string): { pack?: Pack; issues: Issue[] } => {
  let data: unknown;
  try {
    data = parseYaml(readFileSync(file, "utf8"));
  } catch (err) {
    return { issues: [{ file, path: "", message: `cannot read YAML: ${(err as Error).message}` }] };
  }
  const result = validatePack(file, data);
  const folder = basename(dirname(file));
  if (
    result.pack &&
    folder !== "." &&
    basename(file) === "pack.yaml" &&
    folder !== result.pack.id
  ) {
    return {
      issues: [
        {
          file,
          path: "id",
          message: `id '${result.pack.id}' must match its folder name '${folder}'`,
        },
      ],
    };
  }
  return result;
};
