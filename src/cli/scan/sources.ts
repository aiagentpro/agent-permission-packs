// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 The agent-permission-packs Authors

// Read the agent config files listed in config/scan.yaml.
import { existsSync, readFileSync, statSync } from "node:fs";
import type { Io } from "../context.js";
import { dialectFor } from "../merge/dialects.js";
import {
  type Doc,
  MergeError,
  getAt,
  isObject,
  parseDoc,
  parseJson,
  parseToml,
} from "../merge/doc.js";
import { loadConfig } from "../package.js";
import { type ConfigDir, displayPath, relocate, resolvePath, samePath } from "../paths.js";
import { type ServerDef, readServers } from "./match.js";

export type Scope = "project" | "user";

interface ServersAt {
  agent: string;
  at: string[];
}

export interface SourceSpec {
  path: string;
  scope: Scope;
  servers?: ServersAt;
  project_servers?: ServersAt & { projects: string[] };
  rules?: string;
}

export interface ScanConfig {
  command: string;
  suggested_profile: string;
  request_pack_url: string;
  agents: Record<string, string[]>;
  /** Agent folders the user can move with an environment variable. */
  config_dirs?: ConfigDir[];
  sources: SourceSpec[];
}

export const loadScanConfig = (): ScanConfig => {
  const c = loadConfig("scan.yaml") as unknown as ScanConfig;
  for (const key of ["command", "suggested_profile", "request_pack_url"] as const)
    if (typeof c[key] !== "string") throw new Error(`config/scan.yaml: ${key} is required`);
  if (!isObject(c.agents)) throw new Error("config/scan.yaml: agents is required");
  if (!Array.isArray(c.sources)) throw new Error("config/scan.yaml: sources must be a list");
  (c.config_dirs ?? []).forEach((d, i) => {
    if (typeof d.env !== "string" || typeof d.home !== "string" || !d.home.startsWith("~/"))
      throw new Error(`config/scan.yaml: config_dirs.${i} needs an env and a home under ~/`);
  });
  c.sources.forEach((s, i) => {
    if (typeof s.path !== "string" || (s.scope !== "project" && s.scope !== "user"))
      throw new Error(`config/scan.yaml: sources.${i} needs a path and a scope (project or user)`);
  });
  return c;
};

export interface FoundServer {
  name: string;
  agent: string;
  scope: Scope;
  /** Where it was found, for display (relative or ~/...). */
  source: string;
  def: ServerDef;
}

export interface RuleFile {
  target: string;
  scope: Scope;
  label: string;
  text: string;
}

export interface ScanInput {
  servers: FoundServer[];
  rules: RuleFile[];
  warnings: string[];
}

/** A warning for an unparseable file. MergeError messages give a position, never content. */
const skipped = (err: unknown, label: string): string =>
  err instanceof MergeError
    ? `${err.message.replace(/; fix it first, nothing was written$/, "")}; skipped`
    : `cannot parse ${label}; skipped`;

/** Tolerant parse for server files: comments and trailing commas allowed in JSON. */
const parseServerFile = (abs: string, text: string, label: string): Doc =>
  abs.endsWith(".toml") ? parseToml(text, label) : parseJson(text, label, true);

export const readSources = (io: Io, config: ScanConfig): ScanInput => {
  const out: ScanInput = { servers: [], rules: [], warnings: [] };
  for (const spec of config.sources) {
    const abs = resolvePath(relocate(spec.path, config.config_dirs ?? [], io), io.cwd, io);
    if (!existsSync(abs) || !statSync(abs).isFile()) continue;
    const label = displayPath(abs, io.cwd, io);
    let text: string;
    try {
      text = readFileSync(abs, "utf8");
    } catch {
      out.warnings.push(`cannot read ${label}`);
      continue;
    }

    if (spec.servers || spec.project_servers) {
      let doc: Doc;
      try {
        doc = parseServerFile(abs, text, label);
      } catch (err) {
        out.warnings.push(skipped(err, label));
        continue;
      }
      if (spec.servers) {
        for (const s of readServers(getAt(doc, spec.servers.at)))
          out.servers.push({ ...s, agent: spec.servers.agent, scope: spec.scope, source: label });
      }
      const ps = spec.project_servers;
      const projects = ps && getAt(doc, ps.projects);
      if (ps && isObject(projects)) {
        for (const [folder, entry] of Object.entries(projects)) {
          if (!samePath(folder, io.cwd, io)) continue;
          for (const s of readServers(getAt(entry, ps.at)))
            out.servers.push({
              ...s,
              agent: ps.agent,
              scope: "project",
              source: `${label} (this project)`,
            });
        }
      }
    }

    if (spec.rules) {
      try {
        parseDoc(dialectFor(spec.rules), text, label);
        out.rules.push({ target: spec.rules, scope: spec.scope, label, text });
      } catch (err) {
        out.warnings.push(skipped(err, label));
      }
    }
  }
  return out;
};
