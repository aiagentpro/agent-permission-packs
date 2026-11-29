// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 The awesome-agent-permissions Authors

import { describe, expect, it } from "vitest";
import { ownerOf, trackingIssue } from "./issues.js";

const base = {
  id: "linear",
  name: "Linear",
  repo: "https://github.com/linear/linear-mcp",
  repoSlug: "o/r",
  mentionTop: 100,
};

describe("tracking issues", () => {
  it("mentions the maintainer once for top servers, with an opt-out", () => {
    const i = trackingIssue({ ...base, rank: 3 });
    expect(i.mentions).toEqual(["linear"]);
    expect(i.body.match(/@linear\b/g)).toHaveLength(1);
    expect(i.body).toMatch(/opt out/);
    expect(i.title).toBe("Draft pack: linear");
  });

  it("does not mention anyone below the top N", () => {
    const i = trackingIssue({ ...base, rank: 101 });
    expect(i.mentions).toEqual([]);
    expect(i.body).not.toMatch(/@/);
  });

  it("only takes owners from GitHub repository URLs", () => {
    expect(ownerOf("https://github.com/acme/srv")).toBe("acme");
    expect(ownerOf("https://gitlab.com/acme/srv")).toBeUndefined();
    expect(ownerOf(undefined)).toBeUndefined();
  });

  it("labels every issue as a draft that needs help", () => {
    expect(trackingIssue({ ...base, rank: 1 }).labels).toEqual(["draft", "help-wanted"]);
  });
});
