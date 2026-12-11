// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 The agent-permission-packs Authors

import { describe, expect, it } from "vitest";
import { actionsOf } from "../../../../src/core/model.js";
import { loadPackFile } from "../../../../src/core/validate.js";
import { redactTargets } from "../harness.js";
import { scenario } from "./notion.js";

const pack = loadPackFile("packs/mcp/notion/pack.yaml").pack;
const tools = Object.keys(actionsOf(pack ?? ({} as never)));
const calls = Object.entries(scenario.calls).flatMap(([t, c]) =>
  (Array.isArray(c) ? c : [c]).map((x) => [t, x] as const),
);

describe("the Notion behaviour scenario", () => {
  it("calls every tool except the comment tools, which the integration may not use", () => {
    const untested = tools.filter((t) => !(t in scenario.calls));
    expect(untested.sort()).toEqual(["API-create-a-comment", "API-retrieve-a-comment"]);
    for (const t of Object.keys(scenario.calls)) expect(tools).toContain(t);
  });

  it("names a proof for every call, as Notion's errors come back as normal results", () => {
    for (const [tool, c] of calls) expect(c.proof, tool).toBeInstanceOf(RegExp);
    // An answer like the one Notion gives for a bad request must not pass for a read.
    const error = '{"status":400,"object":"error","code":"validation_error","message":"x"}';
    for (const [tool, c] of calls)
      if (!/not supported/.test(String(c.proof))) expect(c.proof?.test(error), tool).toBe(false);
  });

  it("passes the token by name and hides the shared page and the bot user in the evidence", () => {
    expect(scenario.passEnv).toEqual(["NOTION_TOKEN"]);
    expect(scenario.env ?? {}).toEqual({});
    const env = {
      AAP_NOTION_TEST_PAGE: "11111111-2222-3333-4444-555555555555",
      AAP_NOTION_TEST_BOT: "66666666-7777-8888-9999-000000000000",
    };
    expect(
      redactTargets(
        `user_id: ${env.AAP_NOTION_TEST_BOT}\nparent: ${env.AAP_NOTION_TEST_PAGE}`,
        env,
      ),
    ).toBe("user_id: <AAP_NOTION_TEST_BOT>\nparent: <AAP_NOTION_TEST_PAGE>");
  });
});
