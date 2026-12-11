// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 The agent-permission-packs Authors

import { describe, expect, it } from "vitest";
import type { Pack } from "../../core/model.js";
import { loadTargets } from "../../core/targets.js";
import { compileOne, expectGoldens, fixturePack } from "../testing.js";
import { opaAvailable, opaCheck, opaFmtDiff } from "./engine.js";
import { regoTarget } from "./index.js";

const call = (
  tool: string,
  profile: "read-only" | "standard" | "full",
  args?: Record<string, string>,
) => ({
  tool,
  profile,
  args,
  serverName: "fixture",
});

describe("rego compiler", () => {
  it("matches golden files", () => expectGoldens(regoTarget));
});

// CI installs OPA on Linux and macOS (tools/scripts/install-opa.sh); elsewhere these run when it is present.
describe.skipIf(!opaAvailable() && (!process.env.CI || process.platform === "win32"))(
  "rego compiler with OPA",
  () => {
    it("names a valid package when the server name starts with a digit", () => {
      const content = compileOne(regoTarget, "fixture", "read-only", "1inch-business").content;
      expect(content).toContain("package agent_permissions.s_1inch_business");
      expect(opaCheck(content)).toBe("");
    });

    it("passes opa check --strict and is already opa fmt formatted", () => {
      for (const f of ["fixture", "draft"]) {
        const content = compileOne(regoTarget, f, "read-only").content;
        expect(opaCheck(content)).toBe("");
        expect(opaFmtDiff(content)).toBe("");
      }
    });

    it("gives allow, ask and deny per profile and treats unknown tools as destructive", async () => {
      const f = compileOne(regoTarget, "fixture", "read-only");
      expect(await regoTarget.evaluate(f, call("get_item", "read-only"))).toBe("allow");
      expect(await regoTarget.evaluate(f, call("send_message", "standard"))).toBe("ask");
      expect(await regoTarget.evaluate(f, call("delete_item", "standard"))).toBe("deny");
      expect(await regoTarget.evaluate(f, call("new_tool", "full"))).toBe("ask");
      expect(await regoTarget.evaluate(f, call("new_tool", "read-only"))).toBe("deny");
    });

    it("enforces glob and regex constraints", async () => {
      const pack: Pack = {
        ...fixturePack("fixture"),
        constraints: {
          push_changes: {
            branch: { not_in: ["main", "release/*"] },
            requires: "gateway-inspection",
          },
          update_item: {
            path: { matches: "^docs/", in: ["docs/*", "src/*"] },
            requires: "gateway-inspection",
          },
        },
      };
      const f = regoTarget.compile(pack, "read-only", {}, loadTargets().rego as never);
      expect(opaCheck(f.content)).toBe("");
      expect(
        await regoTarget.evaluate(f, call("push_changes", "full", { branch: "release/9" })),
      ).toBe("deny");
      expect(await regoTarget.evaluate(f, call("push_changes", "full", { branch: "dev" }))).toBe(
        "ask",
      );
      expect(await regoTarget.evaluate(f, call("update_item", "full", { path: "docs/a.md" }))).toBe(
        "allow",
      );
      expect(await regoTarget.evaluate(f, call("update_item", "full", { path: "src/a.ts" }))).toBe(
        "deny",
      );
      expect(await regoTarget.evaluate(f, call("update_item", "full", { path: "etc/a" }))).toBe(
        "deny",
      );
    });
  },
);
