// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 The awesome-agent-permissions Authors

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  buildDraft,
  loadDraftConfig,
  parseToolsJson,
  rangeFrom,
  slugify,
} from "../../core/draft/build.js";
import { draftServer } from "../../core/draft/run.js";
import type { Distribution } from "../../core/model.js";
import { type Command, emit } from "../command.js";
import { EXIT, UsageError } from "../exit-codes.js";
import { displayPath, resolvePath } from "../paths.js";

/** Parse npm:<pkg>, pypi:<pkg>, docker:<image> or remote:<https url>. */
export const parseServerSpec = (spec: string): Distribution => {
  const i = spec.indexOf(":");
  const kind = i > 0 ? spec.slice(0, i) : "";
  const rest = i > 0 ? spec.slice(i + 1) : "";
  if (!rest)
    throw new UsageError(
      "server must look like npm:<package>, pypi:<package>, docker:<image> or remote:<https url>",
    );
  if (kind === "npm") return { type: "npm", package: rest };
  if (kind === "pypi") return { type: "pypi", package: rest };
  if (kind === "docker") return { type: "docker", image: rest };
  if (kind === "remote") {
    if (!rest.startsWith("https://")) throw new UsageError("remote servers need an https URL");
    return { type: "remote", url: rest };
  }
  throw new UsageError(`unknown server kind '${kind}'; use npm, pypi, docker or remote`);
};

export const draftCommand: Command = {
  name: "draft",
  summary: "Draft a pack from a server's tool list",
  usage:
    "draft <npm:pkg | pypi:pkg | docker:image | remote:url> [--server-version <v>] [--from-tools-json <file>]",
  options: {
    "server-version": { type: "string" },
    args: { type: "string" },
    "from-tools-json": { type: "string" },
    id: { type: "string" },
    name: { type: "string" },
    out: { type: "string" },
    print: { type: "boolean" },
    force: { type: "boolean" },
  },
  optionHelp: [
    "  --server-version <v>     server version to install (and the start of the pack's version range)",
    '  --args "<a b>"           extra arguments to start the server with, such as an allowed folder',
    "  --from-tools-json <file> draft from a saved tools/list response instead of starting the server",
    "  --id <id>                pack id (default: from the package, image or host name)",
    "  --name <name>            display name",
    "  --out <dir>              folder that holds pack folders (default: packs/mcp)",
    "  --print                  print the draft instead of writing it",
    "  --force                  overwrite an existing pack folder",
  ],
  async run(ctx) {
    const { io, values } = ctx;
    if (ctx.positionals.length !== 1)
      throw new UsageError(
        "draft needs one server, for example: draft npm:@modelcontextprotocol/server-memory --server-version 2.2.2",
      );
    const parsed = parseServerSpec(ctx.positionals[0] as string);
    const distribution = values.args ? { ...parsed, args: values.args as string } : parsed;
    const version = values["server-version"] as string | undefined;
    const id = slugify(
      (values.id as string | undefined) ??
        distribution.package ??
        distribution.image ??
        new URL(distribution.url ?? "https://x").hostname,
    );
    const config = loadDraftConfig();
    const fromJson = values["from-tools-json"] as string | undefined;
    let draft: import("../../core/draft/build.js").Draft;
    if (fromJson) {
      if (distribution.type !== "remote" && !version)
        throw new UsageError("--server-version is needed so the pack has a version range");
      const tools = parseToolsJson(readFileSync(resolvePath(fromJson, io.cwd, io), "utf8"));
      draft = buildDraft(
        {
          id,
          name: values.name as string | undefined,
          distributions: [
            {
              ...distribution,
              ...(distribution.type !== "remote" ? { versions: rangeFrom(version as string) } : {}),
            },
          ],
          tools,
          source: "tools-json",
          serverVersion: version,
        },
        config,
      );
    } else {
      draft = await draftServer(
        { distribution, version, id, name: values.name as string | undefined },
        config,
      );
    }
    if (values.print) {
      emit(
        ctx,
        { pack: draft.pack, tests: draft.cases },
        `${draft.yaml}\n--- tests.yaml\n${draft.testsYaml}`,
      );
      return EXIT.ok;
    }
    const dir = join(
      resolvePath((values.out as string | undefined) ?? "packs/mcp", io.cwd, io),
      id,
    );
    if (existsSync(join(dir, "pack.yaml")) && !values.force) {
      io.stderr(
        `error: ${displayPath(dir, io.cwd, io)} already has a pack; pass --force to overwrite it\n`,
      );
      return EXIT.validation;
    }
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "pack.yaml"), draft.yaml);
    writeFileSync(join(dir, "tests.yaml"), draft.testsYaml);
    const counts = Object.values(draft.pack.tools ?? {}).reduce<Record<string, number>>((a, t) => {
      a[t.class] = (a[t.class] ?? 0) + 1;
      return a;
    }, {});
    emit(
      ctx,
      {
        ok: true,
        dir: displayPath(dir, io.cwd, io),
        tools: Object.keys(draft.pack.tools ?? {}).length,
        classes: counts,
      },
      `Wrote a DRAFT pack to ${displayPath(dir, io.cwd, io)}: ${Object.entries(counts)
        .map(([c, n]) => `${n} ${c}`)
        .join(", ")}.\nReview every tool before verifying it (docs/verifying.md).`,
    );
    return EXIT.ok;
  },
};
