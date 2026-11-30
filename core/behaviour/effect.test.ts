// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 The agent-permission-packs Authors

import { describe, expect, it } from "vitest";
import { effectsOf, impliedClass, judge } from "./effect.js";

const obs = (before: string[], after: string[], extra = {}) => ({ before, after, ...extra });

describe("observed effect of one tool call", () => {
  it("is none when nothing changed and nothing left the sandbox", () => {
    expect(effectsOf(obs(["a.txt\0hi"], ["a.txt\0hi"]))).toEqual(["none"]);
  });

  it("is added when facts only appear, as for a new file or an appended line", () => {
    expect(effectsOf(obs(["a.txt\0one"], ["a.txt\0one", "a.txt\0two", "b.txt\0x"]))).toEqual([
      "added",
    ]);
  });

  it("is lost when any earlier fact disappears, counting repeats", () => {
    expect(effectsOf(obs(["a\0x", "a\0x"], ["a\0x"]))).toEqual(["lost"]);
    expect(effectsOf(obs(["a.txt\0old"], ["a.txt\0new"]))).toEqual(["added", "lost"]);
  });

  it("records outbound requests and granted access alongside state changes", () => {
    expect(effectsOf(obs([], [], { outbound: ["GET http://probe/x"] }))).toEqual(["outbound"]);
    expect(effectsOf(obs([], ["m\0bob"], { granted: ["bob: push"] }))).toEqual([
      "added",
      "granted",
    ]);
  });
});

describe("class implied by an effect", () => {
  it("takes the most severe effect", () => {
    expect(impliedClass(["none"])).toBe("read");
    expect(impliedClass(["added"])).toBe("write");
    expect(impliedClass(["outbound"])).toBe("egress");
    expect(impliedClass(["added", "lost"])).toBe("destructive");
    expect(impliedClass(["added", "granted"])).toBe("privilege");
  });

  it("confirms a class only on an exact match", () => {
    expect(judge("destructive", "destructive")).toBe("confirmed");
    expect(judge("destructive", "write")).toBe("milder");
    expect(judge("read", "write")).toBe("stricter");
  });
});
