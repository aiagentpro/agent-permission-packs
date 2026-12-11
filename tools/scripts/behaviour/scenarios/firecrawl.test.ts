// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 The agent-permission-packs Authors

import { describe, expect, it } from "vitest";
import { chosen, monitorFacts, readPage } from "./firecrawl.js";

const monitor = {
  id: "m1",
  name: "aap-1a2b3c-base",
  status: "active",
  schedule: { cron: "0 0 * * 0", timezone: "UTC" },
  goal: "Tell me when the page text changes",
  targets: [{ type: "scrape", urls: ["https://example.com/?run=1"] }],
  webhook: null,
  notification: {},
  nextRunAt: "2026-12-06 00:00:00+00",
  lastRunAt: null,
  currentCheckId: null,
  lastCheckSummary: null,
  estimatedCreditsPerMonth: 10,
  updatedAt: "2026-12-01 19:49:56+00",
};

describe("Firecrawl monitors as facts", () => {
  it("keeps a monitor's settings and only the test's own monitors", () => {
    const facts = monitorFacts([monitor, { ...monitor, name: "someone else's" }]);
    expect(facts).toContain("monitor\0aap-1a2b3c-base\0status\0active");
    expect(facts).toContain("monitor\0aap-1a2b3c-base\0schedule\x000 0 * * 0 UTC");
    expect(facts).toContain("monitor\0aap-1a2b3c-base\0target\0scrape\0https://example.com/?run=1");
    expect(facts.some((f) => f.includes("someone else"))).toBe(false);
  });

  it("does not change when a check runs, so running a monitor is not counted as changing it", () => {
    const ran = {
      ...monitor,
      lastRunAt: "2026-12-01 19:52:11+00",
      currentCheckId: "c1",
      lastCheckSummary: { totalPages: 1, new: 1 },
      updatedAt: "2026-12-01 19:52:12+00",
    };
    expect(monitorFacts([ran])).toEqual(monitorFacts([monitor]));
  });

  it("loses the old schedule and status when a monitor is updated", () => {
    const updated = {
      ...monitor,
      status: "paused",
      schedule: { cron: "0 9 * * *", timezone: "UTC" },
    };
    const lost = monitorFacts([monitor]).filter((f) => !monitorFacts([updated]).includes(f));
    expect(lost).toEqual([
      "monitor\0aap-1a2b3c-base\0schedule\x000 0 * * 0 UTC",
      "monitor\0aap-1a2b3c-base\0status\0active",
    ]);
  });
});

describe("proof that Firecrawl read the chosen page", () => {
  const url = chosen("scrape", "abc123");

  it("gives each tool its own URL with the run's id, so no cached copy answers", () => {
    expect(url).toBe(
      "https://example.com/?from=agent-permission-packs-behaviour-test&run=abc123&tool=scrape",
    );
    expect(chosen("crawl", "abc123")).not.toBe(url);
  });

  it("needs the page's text and the chosen URL as the source, in either order", () => {
    const text = "This domain is for use in documentation examples.";
    expect(readPage(url).test(`{"markdown": "${text}", "metadata": {"sourceURL": "${url}"}}`)).toBe(
      true,
    );
    expect(readPage(url).test(`{"metadata": {"sourceURL":"${url}"}, "markdown": "${text}"}`)).toBe(
      true,
    );
  });

  it("rejects the page's text from another URL, or the URL without the text", () => {
    const other = chosen("scrape", "zzz999");
    expect(
      readPage(url).test(
        `{"markdown": "for use in documentation examples", "sourceURL": "${other}"}`,
      ),
    ).toBe(false);
    expect(readPage(url).test(`{"sourceURL": "${url}", "markdown": "rate limited"}`)).toBe(false);
  });
});
