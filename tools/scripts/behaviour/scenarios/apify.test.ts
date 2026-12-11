// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 The agent-permission-packs Authors

import { describe, expect, it } from "vitest";
import { UNAUTH_TOOLS, scenario } from "./apify.js";

describe("Apify scenario", () => {
  it("starts the server with only the tools Apify serves without a token", () => {
    expect(scenario.distribution.args).toBe(
      "--tools docs,search-actors,fetch-actor-details,apify-api-search,apify-api-details --telemetry-enabled false",
    );
    expect(scenario.passEnv).toBeUndefined();
  });

  it("calls every tool it starts and nothing else", () => {
    const started = UNAUTH_TOOLS.flatMap((t) =>
      t === "docs" ? ["search-apify-docs", "fetch-apify-docs"] : [t],
    ).sort();
    expect(Object.keys(scenario.calls).sort()).toEqual(started);
  });
});
