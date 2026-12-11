// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 The agent-permission-packs Authors

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import { actionsOf } from "../../../../src/core/model.js";
import { loadPackFile } from "../../../../src/core/validate.js";
import type { Scenario } from "../harness.js";
import { ENGINE, scenario as docker } from "./docker.js";
import { NODE, scenario as elasticsearch } from "./elasticsearch.js";
import { CONTAINER, PROMETHEUS, scenario as grafana } from "./grafana.js";
import { BASE, CLUSTER, scenario as kubernetes } from "./kubernetes.js";

const scenarios: [Scenario, string[]][] = [
  [kubernetes, [CLUSTER]],
  [grafana, [CONTAINER, PROMETHEUS]],
  [docker, [ENGINE]],
  [elasticsearch, [NODE]],
];

const callsOf = (sc: Scenario) =>
  Object.entries(sc.calls).flatMap(([t, c]) =>
    (Array.isArray(c) ? c : [c]).map((x) => [t, x] as const),
  );

describe.each(scenarios)("the $pack behaviour scenario", (sc, targets) => {
  const pack = loadPackFile(`packs/mcp/${sc.pack}/pack.yaml`).pack;
  const actions = actionsOf(pack ?? ({} as never));
  const evidence = parse(readFileSync(`packs/mcp/${sc.pack}/behaviour.yaml`, "utf8")) as {
    tools: Record<string, { class: string; result: string }>;
  };

  it("only calls tools the pack lists", () => {
    for (const t of Object.keys(sc.calls)) expect(Object.keys(actions), t).toContain(t);
  });

  it("names a proof for every call, or expects the server to refuse it", () => {
    for (const [tool, c] of callsOf(sc)) expect(c.proof ?? c.expectError, tool).toBeTruthy();
  });

  it("marks a tool tested only when the evidence confirms its class", () => {
    for (const [tool, a] of Object.entries(actions)) {
      const r = evidence.tools[tool];
      if (a.source === "tested") {
        expect(r?.result, tool).toBe("confirmed");
        expect(r?.class, tool).toBe(a.class);
        expect(Object.keys(sc.calls), tool).toContain(tool);
      } else expect(r?.result, tool).not.toBe("confirmed");
    }
  });

  it("only makes targets named aap-, so cleanup cannot touch anything else", () => {
    for (const t of targets) expect(t).toMatch(/^aap-/);
  });

  it("mounts only its own fixture folder, never the Docker socket", () => {
    expect(sc.mount).toBe("/work");
    expect(JSON.stringify(sc)).not.toMatch(/docker\.sock/);
  });
});

describe("secrets in the infrastructure scenarios", () => {
  it("hand passwords to the server by variable name only", () => {
    expect(grafana.passEnv).toEqual(["GRAFANA_PASSWORD"]);
    expect(elasticsearch.passEnv).toEqual(["ES_PASSWORD"]);
    for (const sc of [grafana, elasticsearch])
      expect(Object.keys(sc.env ?? {}).some((k) => /PASSWORD|TOKEN|KEY/.test(k))).toBe(false);
  });
});

describe("the Kubernetes scenario's starting state", () => {
  it("keeps every namespaced object in aap-test", () => {
    const docs = BASE.split("\n---\n").map((d) => parse(d));
    expect(docs[0]).toMatchObject({ kind: "Namespace", metadata: { name: "aap-test" } });
    for (const d of docs.slice(1)) expect(d.metadata.namespace).toBe("aap-test");
  });
});
