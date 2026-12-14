// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 The agent-permission-packs Authors

import { homedir as osHomedir } from "node:os";
import { posix, win32 } from "node:path";

/** What path handling depends on. Passed in so tests can fake any OS and home folder. */
export interface PathContext {
  env: Record<string, string | undefined>;
  platform: NodeJS.Platform;
  homedir?: () => string;
}

export const pathModule = (platform: NodeJS.Platform): typeof posix =>
  platform === "win32" ? win32 : posix;

/** The user's home folder: HOME on macOS and Linux, USERPROFILE on Windows, else the OS answer. */
export const homeDir = (ctx: PathContext): string => {
  const { env } = ctx;
  if (ctx.platform === "win32") {
    if (env.USERPROFILE) return env.USERPROFILE;
    if (env.HOMEDRIVE && env.HOMEPATH) return `${env.HOMEDRIVE}${env.HOMEPATH}`;
  } else if (env.HOME) {
    return env.HOME;
  }
  return (ctx.homedir ?? osHomedir)();
};

/**
 * Expand a leading `~`, `~/`, `~\` or `%USERPROFILE%` to the home folder, in the platform's
 * path style. Other paths are returned unchanged apart from normalising separators.
 */
export const expandHome = (p: string, ctx: PathContext): string => {
  const path = pathModule(ctx.platform);
  const home = homeDir(ctx);
  if (p === "~" || /^%USERPROFILE%$/i.test(p)) return home;
  const m = /^(?:~|%USERPROFILE%)[\\/](.*)$/i.exec(p);
  if (m) return path.join(home, m[1] ?? "");
  return ctx.platform === "win32" ? path.normalize(p) : p;
};

/** An agent config folder the user can move with an environment variable (config/scan.yaml). */
export interface ConfigDir {
  env: string;
  home: string;
  files?: string[];
}

/**
 * Point a user path at the folder an environment variable names, when the agent's folder was
 * moved: `~/.codex/config.toml` becomes `$CODEX_HOME/config.toml`. Other paths are unchanged.
 */
export const relocate = (p: string, dirs: readonly ConfigDir[], ctx: PathContext): string => {
  const path = pathModule(ctx.platform);
  for (const d of dirs) {
    const target = ctx.env[d.env]?.trim();
    if (!target) continue;
    if (p === d.home) return target;
    if (p.startsWith(`${d.home}/`)) return path.join(target, p.slice(d.home.length + 1));
    if (d.files?.includes(p)) return path.join(target, path.basename(p));
  }
  return p;
};

/** Expand home, then resolve a relative path against a base folder. */
export const resolvePath = (p: string, base: string, ctx: PathContext): string => {
  const path = pathModule(ctx.platform);
  const expanded = expandHome(p, ctx);
  return path.isAbsolute(expanded) ? path.normalize(expanded) : path.resolve(base, expanded);
};

const within = (child: string, parent: string, ctx: PathContext): string | undefined => {
  const path = pathModule(ctx.platform);
  const rel = path.relative(parent, child);
  if (rel === "") return "";
  if (rel.startsWith("..") || path.isAbsolute(rel)) return undefined;
  return rel;
};

/**
 * A path for output: relative to the project folder when inside it, `~/...` when inside the
 * home folder, otherwise as given. Keeps user names and folder layouts out of reports.
 */
export const displayPath = (abs: string, cwd: string, ctx: PathContext): string => {
  const path = pathModule(ctx.platform);
  const inProject = within(abs, cwd, ctx);
  if (inProject !== undefined) return inProject === "" ? "." : inProject.split(path.sep).join("/");
  const inHome = within(abs, homeDir(ctx), ctx);
  if (inHome !== undefined) return inHome === "" ? "~" : `~/${inHome.split(path.sep).join("/")}`;
  return abs;
};

/** Same folder, ignoring case on Windows and trailing separators. */
export const samePath = (a: string, b: string, ctx: PathContext): boolean => {
  const path = pathModule(ctx.platform);
  const na = path.resolve(a);
  const nb = path.resolve(b);
  return ctx.platform === "win32" ? na.toLowerCase() === nb.toLowerCase() : na === nb;
};
