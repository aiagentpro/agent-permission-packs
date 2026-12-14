// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 The agent-permission-packs Authors

import { describe, expect, it } from "vitest";
import {
  type PathContext,
  displayPath,
  expandHome,
  homeDir,
  relocate,
  resolvePath,
  samePath,
} from "./paths.js";

const mac: PathContext = { env: { HOME: "/home-dir/alice" }, platform: "darwin" };
const linux: PathContext = { env: { HOME: "/srv/u/bob" }, platform: "linux" };
const win: PathContext = { env: { USERPROFILE: "D:\\Profiles\\carol" }, platform: "win32" };

describe("homeDir", () => {
  it("uses HOME on macOS and Linux and USERPROFILE on Windows", () => {
    expect(homeDir(mac)).toBe("/home-dir/alice");
    expect(homeDir(linux)).toBe("/srv/u/bob");
    expect(homeDir(win)).toBe("D:\\Profiles\\carol");
  });

  it("falls back to HOMEDRIVE and HOMEPATH, then the OS answer", () => {
    expect(
      homeDir({ env: { HOMEDRIVE: "E:", HOMEPATH: "\\Users-dir\\dave" }, platform: "win32" }),
    ).toBe("E:\\Users-dir\\dave");
    expect(homeDir({ env: {}, platform: "linux", homedir: () => "/fallback" })).toBe("/fallback");
  });

  it("ignores HOME on Windows", () => {
    expect(homeDir({ env: { HOME: "/x", USERPROFILE: "D:\\p" }, platform: "win32" })).toBe("D:\\p");
  });
});

describe("expandHome", () => {
  it("expands ~ and ~/ on POSIX", () => {
    expect(expandHome("~", mac)).toBe("/home-dir/alice");
    expect(expandHome("~/.claude.json", mac)).toBe("/home-dir/alice/.claude.json");
    expect(expandHome("~/.codex/config.toml", linux)).toBe("/srv/u/bob/.codex/config.toml");
  });

  it("expands ~, ~\\ and %USERPROFILE% on Windows, in Windows style", () => {
    expect(expandHome("~/.cursor/mcp.json", win)).toBe("D:\\Profiles\\carol\\.cursor\\mcp.json");
    expect(expandHome("~\\.cursor\\mcp.json", win)).toBe("D:\\Profiles\\carol\\.cursor\\mcp.json");
    expect(expandHome("%USERPROFILE%\\.claude.json", win)).toBe(
      "D:\\Profiles\\carol\\.claude.json",
    );
    expect(expandHome("%userprofile%/.claude.json", win)).toBe("D:\\Profiles\\carol\\.claude.json");
  });

  it("leaves other paths alone", () => {
    expect(expandHome("./.mcp.json", mac)).toBe("./.mcp.json");
    expect(expandHome("/etc/x", linux)).toBe("/etc/x");
    expect(expandHome("~other/x", linux)).toBe("~other/x");
  });
});

describe("resolvePath", () => {
  it("resolves relative paths against a base and keeps absolute ones", () => {
    expect(resolvePath(".mcp.json", "/work/proj", mac)).toBe("/work/proj/.mcp.json");
    expect(resolvePath("~/.claude.json", "/work/proj", mac)).toBe("/home-dir/alice/.claude.json");
    expect(resolvePath(".codex\\config.toml", "D:\\work\\proj", win)).toBe(
      "D:\\work\\proj\\.codex\\config.toml",
    );
    expect(resolvePath("~/.codex/config.toml", "D:\\work", win)).toBe(
      "D:\\Profiles\\carol\\.codex\\config.toml",
    );
  });
});

describe("displayPath", () => {
  it("shows project files relative and home files with ~", () => {
    expect(displayPath("/work/proj/.mcp.json", "/work/proj", mac)).toBe(".mcp.json");
    expect(displayPath("/home-dir/alice/.claude.json", "/work/proj", mac)).toBe("~/.claude.json");
    expect(displayPath("D:\\Profiles\\carol\\.cursor\\mcp.json", "D:\\work", win)).toBe(
      "~/.cursor/mcp.json",
    );
    expect(displayPath("/etc/x", "/work/proj", mac)).toBe("/etc/x");
  });
});

describe("samePath", () => {
  it("compares case-insensitively only on Windows", () => {
    expect(samePath("D:\\Work\\Proj", "d:\\work\\proj\\", win)).toBe(true);
    expect(samePath("/work/Proj", "/work/proj", linux)).toBe(false);
    expect(samePath("/work/proj/", "/work/proj", linux)).toBe(true);
  });
});

describe("relocate", () => {
  const dirs = [
    { env: "CODEX_HOME", home: "~/.codex" },
    { env: "CLAUDE_CONFIG_DIR", home: "~/.claude", files: ["~/.claude.json"] },
  ];
  const ctx = (env: Record<string, string>): PathContext => ({
    env: { HOME: "/home/u", ...env },
    platform: "linux",
  });

  it("leaves paths alone when no variable is set", () => {
    expect(relocate("~/.codex/config.toml", dirs, ctx({}))).toBe("~/.codex/config.toml");
    expect(relocate("~/.claude.json", dirs, ctx({}))).toBe("~/.claude.json");
  });

  it("moves a folder's files, and listed files, into the folder the variable names", () => {
    const env = { CODEX_HOME: "/x/codex", CLAUDE_CONFIG_DIR: "/x/claude" };
    expect(relocate("~/.codex/config.toml", dirs, ctx(env))).toBe("/x/codex/config.toml");
    expect(relocate("~/.claude/settings.json", dirs, ctx(env))).toBe("/x/claude/settings.json");
    expect(relocate("~/.claude.json", dirs, ctx(env))).toBe("/x/claude/.claude.json");
  });

  it("never moves project paths or look-alike folders", () => {
    const env = { CODEX_HOME: "/x/codex" };
    expect(relocate(".codex/config.toml", dirs, ctx(env))).toBe(".codex/config.toml");
    expect(relocate("~/.codex-old/config.toml", dirs, ctx(env))).toBe("~/.codex-old/config.toml");
  });
});
