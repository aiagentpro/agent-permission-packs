// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 The agent-permission-packs Authors

import { describe, expect, it } from "vitest";
import { conversationId, scenario } from "./dev.js";

describe("Shopify Dev MCP scenario", () => {
  it("reads the conversation id learn_shopify_api hands out", () => {
    const text =
      "🔗 **IMPORTANT - SAVE THIS CONVERSATION ID:** b5b15df2-d975-4af6-bd7d-ff4503fff665\n⚠️  CRITICAL: ...";
    expect(conversationId(text)).toBe("b5b15df2-d975-4af6-bd7d-ff4503fff665");
  });

  it("gives an empty id when the prelude did not return one, so the call fails instead of guessing", () => {
    expect(conversationId("no id here")).toBe("");
  });

  it("leaves feedback untested: it only sends a rating to Shopify, which the test cannot see", () => {
    expect(scenario.calls.feedback).toBeUndefined();
    expect(scenario.env).toEqual({ OPT_OUT_INSTRUMENTATION: "true" });
  });
});
