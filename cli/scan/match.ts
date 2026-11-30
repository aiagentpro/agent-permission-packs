// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 The awesome-agent-permissions Authors

// Match a configured MCP server to a pack by what it runs (package, image, command or URL),
// never by the name the user gave it.
import semver from "semver";
import type { Distribution, Pack } from "../../core/model.js";
import { type Doc, isObject } from "../merge/doc.js";

/**
 * The parts of a server definition used for matching. env, headers and every other field
 * are dropped here, so secrets never travel further than the parser.
 */
export interface ServerDef {
  command?: string;
  args: string[];
  url?: string;
  transport: "stdio" | "remote";
}

export const toServerDef = (raw: Doc): ServerDef => {
  const command = typeof raw.command === "string" ? raw.command : undefined;
  const args = Array.isArray(raw.args)
    ? raw.args.filter((a): a is string => typeof a === "string")
    : [];
  const url =
    typeof raw.url === "string"
      ? raw.url
      : typeof raw.serverUrl === "string"
        ? raw.serverUrl
        : undefined;
  return { command, args, url, transport: url && !command ? "remote" : "stdio" };
};

export const readServers = (map: unknown): { name: string; def: ServerDef }[] =>
  isObject(map)
    ? Object.entries(map)
        .filter(([, v]) => isObject(v))
        .map(([name, v]) => ({ name, def: toServerDef(v as Doc) }))
    : [];

/** Command-line tokens worth matching: arguments, and the values of --flag=value options. */
const tokens = (def: ServerDef): string[] => {
  const out: string[] = [];
  for (const t of [def.command ?? "", ...def.args]) {
    if (!t) continue;
    if (t.startsWith("-")) {
      const eq = t.indexOf("=");
      if (eq > 0) out.push(t.slice(eq + 1));
      continue;
    }
    out.push(t);
  }
  return out;
};

const baseName = (p: string): string =>
  (p.split(/[\\/]/).pop() ?? p).replace(/\.(exe|cmd|bat)$/i, "").toLowerCase();

/** npm package name and version from a token such as @scope/name@1.2.3. */
export const npmToken = (t: string): { name: string; version?: string } | undefined => {
  if (!/^(@[a-z0-9._~-]+\/)?[a-z0-9._~-]+(@[^\s/]*)?$/i.test(t)) return undefined;
  const at = t.indexOf("@", t.startsWith("@") ? 1 : 0);
  return at > 0 ? { name: t.slice(0, at), version: t.slice(at + 1) || undefined } : { name: t };
};

/** PEP 503 normalised name from a token such as mcp-server-git==0.6 or pkg[extra]>=1. */
export const pypiToken = (t: string): string | undefined => {
  const m = /^([A-Za-z0-9][A-Za-z0-9._-]*)(\[[^\]]*\])?((==|>=|<=|~=|!=|===|@|<|>).*)?$/.exec(t);
  return m?.[1] ? m[1].toLowerCase().replace(/[-_.]+/g, "-") : undefined;
};

/** Image name without registry default, tag or digest: ghcr.io/github/github-mcp-server. */
export const imageName = (t: string): string => {
  let s = t.toLowerCase().split("@")[0] ?? "";
  const slash = s.lastIndexOf("/");
  const colon = s.lastIndexOf(":");
  if (colon > slash) s = s.slice(0, colon);
  return s.replace(/^(docker\.io|index\.docker\.io)\//, "").replace(/^library\//, "");
};

/** Origin and path of a URL, without query, fragment or trailing slash; undefined if not a URL. */
export const urlKey = (u: string): string | undefined => {
  try {
    const url = new URL(u);
    if (url.protocol !== "https:" && url.protocol !== "http:") return undefined;
    return `${url.protocol}//${url.host.toLowerCase()}${url.pathname.replace(/\/+$/, "")}`;
  } catch {
    return undefined;
  }
};

const looksLikeImage = (t: string): boolean =>
  /^[a-z0-9][a-z0-9._/-]*(:[\w.-]+)?(@sha256:[0-9a-f]+)?$/i.test(t);

interface Hit {
  pack: Pack;
  distribution: Distribution;
  version?: string;
}

const matchDistribution = (def: ServerDef, d: Distribution): { version?: string } | undefined => {
  const toks = tokens(def);
  if (d.command && def.command && baseName(def.command) === baseName(d.command)) return {};
  switch (d.type) {
    case "npm":
      for (const t of toks) {
        const n = npmToken(t);
        if (n && d.package && n.name === d.package) return { version: n.version };
      }
      return undefined;
    case "pypi": {
      const want = d.package && pypiToken(d.package);
      return want && toks.some((t) => pypiToken(t) === want) ? {} : undefined;
    }
    case "docker": {
      const want = d.image && imageName(d.image);
      return want && toks.some((t) => looksLikeImage(t) && imageName(t) === want) ? {} : undefined;
    }
    case "remote": {
      const want = d.url && urlKey(d.url);
      const urls = [def.url, ...toks].filter((u): u is string => !!u);
      return want && urls.some((u) => urlKey(u) === want) ? {} : undefined;
    }
    default:
      return undefined;
  }
};

/**
 * The pack whose distributions match this server. When several packs match the same npm
 * package (separate packs per version range), the one whose range holds the pinned version wins.
 */
export const matchPack = (def: ServerDef, packs: Pack[]): Hit | undefined => {
  const hits: Hit[] = [];
  for (const pack of packs) {
    for (const distribution of pack.server.distributions) {
      const m = matchDistribution(def, distribution);
      if (m) {
        hits.push({ pack, distribution, version: m.version });
        break;
      }
    }
  }
  if (hits.length <= 1) return hits[0];
  const pinned = hits.find(
    (h) =>
      h.version &&
      semver.valid(h.version) &&
      h.distribution.versions &&
      semver.satisfies(h.version, h.distribution.versions),
  );
  return pinned ?? hits[0];
};
