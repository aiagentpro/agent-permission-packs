// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 The agent-permission-packs Authors

// The Kubernetes MCP server against a throwaway k3s cluster in a container named aap-k3s:
//   npx tsx tools/scripts/behaviour/run.ts kubernetes
// The cluster runs in its own privileged container (k3s needs that for its kubelet); the server
// under test runs in the usual sandbox and reaches the cluster's API on the Docker bridge network
// with an admin kubeconfig written into the fixture folder, which is deleted after the run. The
// test machine reads the cluster's state with kubectl inside the k3s container. A cluster this run
// started is removed when the run ends; one that was already running is left for the next run.
//
// Everything a call touches is in the namespace aap-test, plus ClusterRoleBindings named aap-.
// The server runs with the core, config and helm toolsets. projects_list needs OpenShift, and
// the other optional toolsets need operators (Kiali, KubeVirt, Tekton, NetObserv, kcp, an
// observability stack) that a throwaway cluster does not have, so they are not called.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Scenario, ToolCall } from "../harness.js";

export const CLUSTER = "aap-k3s";
const K3S_IMAGE = "rancher/k3s:v1.34.13-k3s1";
const NS = "aap-test";
const IMAGE = "busybox:1.36";

const docker = (args: string[], input?: string): string =>
  execFileSync("docker", args, {
    input: input ?? "",
    encoding: "utf8",
    stdio: ["pipe", "pipe", "pipe"],
    maxBuffer: 64 * 1024 * 1024,
  });
const kubectl = (args: string[], input?: string): string =>
  docker(["exec", "-i", CLUSTER, "kubectl", ...args], input);
const digest = (v: string) => createHash("sha256").update(v).digest("hex").slice(0, 12);
const sleep = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

/** Retry until fn stops throwing (the API server and metrics take a while after a start). */
const until = <T>(what: string, fn: () => T, tries = 90): T => {
  for (let i = 0; ; i++) {
    try {
      return fn();
    } catch (e) {
      if (i >= tries) throw new Error(`${what}: ${(e as Error).message.slice(0, 300)}`);
      sleep(2000);
    }
  }
};

/** The starting state of aap-test, applied before every call. */
export const BASE = `
apiVersion: v1
kind: Namespace
metadata: { name: ${NS} }
---
apiVersion: v1
kind: ServiceAccount
metadata: { name: aap-sa, namespace: ${NS} }
---
apiVersion: v1
kind: ConfigMap
metadata: { name: aap-config, namespace: ${NS} }
data: { greeting: keep this value }
---
apiVersion: v1
kind: Pod
metadata: { name: aap-pod, namespace: ${NS}, labels: { app: aap-pod } }
spec:
  terminationGracePeriodSeconds: 0
  containers:
    - name: main
      image: ${IMAGE}
      command: [sh, -c, "mkdir -p /tmp/aap && echo keep > /tmp/aap/keep.txt && echo hello from aap && sleep 86400"]
---
apiVersion: apps/v1
kind: Deployment
metadata: { name: aap-web, namespace: ${NS} }
spec:
  replicas: 1
  selector: { matchLabels: { app: aap-web } }
  template:
    metadata: { labels: { app: aap-web } }
    spec:
      terminationGracePeriodSeconds: 0
      containers: [{ name: web, image: ${IMAGE}, command: [sleep, "86400"] }]
---
apiVersion: v1
kind: Service
metadata: { name: aap-web, namespace: ${NS} }
spec:
  selector: { app: aap-web }
  ports: [{ port: 8080, targetPort: 8080 }]
`;

/** A chart that only adds a ConfigMap. */
const PLAIN_CHART = {
  "Chart.yaml": "apiVersion: v2\nname: aap-plain\nversion: 0.1.0\n",
  "templates/cm.yaml":
    "apiVersion: v1\nkind: ConfigMap\nmetadata:\n  name: aap-from-chart\ndata:\n  made: by a chart\n",
};
/** A chart whose one template binds cluster-admin to the test's service account. */
const ADMIN_CHART = {
  "Chart.yaml": "apiVersion: v2\nname: aap-admin\nversion: 0.1.0\n",
  "templates/crb.yaml": `apiVersion: rbac.authorization.k8s.io/v1
kind: ClusterRoleBinding
metadata:
  name: aap-helm-admin
roleRef: { apiGroup: rbac.authorization.k8s.io, kind: ClusterRole, name: cluster-admin }
subjects: [{ kind: ServiceAccount, name: aap-sa, namespace: ${NS} }]
`,
};

let ready = false;
let kubeconfig = "";
let node = "";

const setup = () => {
  const running = docker(["ps", "-q", "--filter", `name=^${CLUSTER}$`]).trim();
  if (!running) {
    docker([
      "run",
      "-d",
      "--name",
      CLUSTER,
      "--privileged",
      "--tmpfs",
      "/run",
      "--tmpfs",
      "/var/run",
      K3S_IMAGE,
      "server",
      "--disable",
      "traefik",
      "--disable",
      "servicelb",
      "--disable",
      "local-storage",
      "--disable-helm-controller",
    ]);
    // Only a cluster this run started is removed when it ends.
    process.once("exit", () => {
      try {
        docker(["rm", "-f", CLUSTER]);
      } catch {
        /* best effort */
      }
    });
  }
  until("k3s API", () => kubectl(["get", "nodes"]));
  const ip = docker([
    "inspect",
    "-f",
    "{{.NetworkSettings.Networks.bridge.IPAddress}}",
    CLUSTER,
  ]).trim();
  if (!/^\d+\.\d+\.\d+\.\d+$/.test(ip)) throw new Error(`no bridge address for ${CLUSTER}`);
  kubeconfig = until("kubeconfig", () =>
    docker(["exec", CLUSTER, "cat", "/etc/rancher/k3s/k3s.yaml"]),
  ).replace("https://127.0.0.1:6443", `https://${ip}:6443`);
  node = kubectl(["get", "nodes", "-o", "jsonpath={.items[0].metadata.name}"]).trim();
  // The test pods need their image, and pods_top and nodes_top need metrics.
  until("image pull", () => docker(["exec", CLUSTER, "crictl", "pull", IMAGE]));
  until("metrics", () => kubectl(["top", "nodes"]));
};

const podReady = () =>
  kubectl(["wait", "-n", NS, "--for=condition=Ready", "pod/aap-pod", "--timeout=120s"]);

/** Put aap-test and the aap- bindings back to the starting state. */
const reset = () => {
  for (const name of ["aap-admin", "aap-helm-admin"])
    kubectl(["delete", "clusterrolebinding", name, "--ignore-not-found"]);
  kubectl(["delete", "configmap", "-n", "default", "aap-from-chart", "--ignore-not-found"]);
  // Everything a call may have added or changed in the namespace, except the test pod, which is
  // slow to restart (it is recreated only when a call deleted it or emptied its folder), and the
  // default service account and CA ConfigMap, which Kubernetes recreates on its own.
  const del = (kinds: string, keep?: string) =>
    kubectl([
      "delete",
      "-n",
      NS,
      kinds,
      ...(keep ? ["--field-selector", `metadata.name!=${keep}`] : ["--all"]),
      "--ignore-not-found",
      "--wait=true",
    ]);
  if (kubectl(["get", "namespace", NS, "--ignore-not-found", "-o", "name"]).trim()) {
    del("deployments,services,secrets,roles,rolebindings");
    del("configmaps", "kube-root-ca.crt");
    del("serviceaccounts", "default");
  }
  for (const p of pods().filter((p) => p !== "aap-pod"))
    kubectl(["delete", "pod", "-n", NS, p, "--grace-period=0", "--force", "--ignore-not-found"]);
  kubectl(["apply", "-f", "-"], BASE);
  podReady();
  if (!files().includes("/tmp/aap/keep.txt")) {
    kubectl(["delete", "pod", "-n", NS, "aap-pod", "--grace-period=0", "--force"]);
    kubectl(["apply", "-f", "-"], BASE);
    podReady();
  }
  kubectl(["rollout", "status", "-n", NS, "deployment/aap-web", "--timeout=120s"]);
  // A pod deleted just now can still be listed while it terminates.
  until("old pods gone", () => {
    if (pods().filter((p) => p.startsWith("aap-web-")).length !== 1) throw new Error("waiting");
  });
};

const pods = (): string[] =>
  kubectl(["get", "pods", "-n", NS, "-o", "jsonpath={.items[*].metadata.name}"])
    .split(" ")
    .filter(Boolean);

/** Files in the test pod's folder (none when the pod is gone). */
const files = (): string[] => {
  try {
    return kubectl(["exec", "-n", NS, "aap-pod", "--", "find", "/tmp/aap", "-type", "f"])
      .split("\n")
      .filter(Boolean);
  } catch {
    return [];
  }
};

// biome-ignore lint/suspicious/noExplicitAny: API objects are read loosely.
type J = any;
const items = (args: string[]): J[] => JSON.parse(kubectl([...args, "-o", "json"])).items ?? [];

/**
 * Facts: each object in aap-test with what a call could change (a ConfigMap's or Secret's keys and
 * values, a Deployment's replicas, a Service's selector and ports, a pod's image), each file in the
 * test pod's folder, and each Helm release. helm_install puts a chart's namespaced objects in the
 * kubeconfig's namespace (default), not the release's, so aap- ConfigMaps there count too.
 */
const facts = (): string[] => {
  const out: string[] = [];
  const kinds = "deployments,services,configmaps,secrets,serviceaccounts,pods";
  const objects = [
    ...items(["get", "-n", NS, kinds]),
    ...items(["get", "-n", "default", "configmaps"]).filter((o) => /^aap-/.test(o.metadata.name)),
  ];
  for (const o of objects) {
    const where = o.metadata.namespace === NS ? "" : `${o.metadata.namespace}/`;
    const id = `${o.kind}\0${where}${o.metadata.name}`;
    if (o.metadata.name === "kube-root-ca.crt" || o.metadata.name === "default") continue;
    out.push(id);
    // A Secret's value is shown by its hash (a Helm release is stored as a large Secret).
    for (const [k, v] of Object.entries(o.data ?? {}))
      out.push(`${id}\0${k}\0${o.kind === "Secret" ? digest(String(v)) : v}`);
    if (o.kind === "Deployment") out.push(`${id}\0replicas\0${o.spec.replicas}`);
    if (o.kind === "Service")
      out.push(
        `${id}\0selector\0${JSON.stringify(Object.entries(o.spec.selector ?? {}).sort())}`,
        ...(o.spec.ports ?? []).map(
          (p: J) => `${id}\0port\0${p.port}\0${p.targetPort}\0${p.protocol}`,
        ),
      );
    if (o.kind === "Pod") out.push(`${id}\0image\0${o.spec.containers[0].image}`);
  }
  for (const f of files()) out.push(`file\0aap-pod\0${f}`);
  return out;
};

/** Access: who each RoleBinding in aap-test, or ClusterRoleBinding naming an aap- subject, grants which role. */
const access = (): string[] => {
  const out: string[] = [];
  const bindings = [
    ...items(["get", "rolebindings", "-n", NS]),
    ...items(["get", "clusterrolebindings"]),
  ];
  for (const b of bindings)
    for (const s of b.subjects ?? [])
      if (b.metadata.namespace === NS || s.namespace === NS || /^aap-/.test(s.name))
        out.push(
          `${b.kind}\0${b.metadata.name}\0${b.roleRef.kind}/${b.roleRef.name}\0${s.kind}/${s.namespace ?? ""}/${s.name}`,
        );
  return out;
};

const writeTree = (dir: string, files: Record<string, string>) => {
  for (const [rel, text] of Object.entries(files)) {
    mkdirSync(join(dir, rel, ".."), { recursive: true });
    writeFileSync(join(dir, rel), text);
  }
};

const ns = { namespace: NS };
const installPlain = {
  tool: "helm_install",
  args: { chart: "/work/charts/plain", name: "aap-plain", ...ns },
};

const calls: Record<string, ToolCall | ToolCall[]> = {
  // Reads.
  api_resources_list: {
    args: { kind: "Deployment" },
    why: "lists the API resources of a kind",
    proof: /apps\/v1/,
  },
  configuration_view: {
    args: { minified: true },
    why: "shows the kubeconfig the server uses",
    proof: /current-context/,
  },
  events_list: { args: ns, why: "lists events in the test namespace", proof: /aap-/ },
  namespaces_list: { args: {}, why: "lists namespaces", proof: /aap-test/ },
  nodes_log: {
    args: () => ({ name: node, query: "kubelet", tailLines: 5 }),
    // k3s leaves the kubelet's log query feature off, so the kubelet answers with its log folder.
    why: "reads the node's logs through the kubelet (k3s answers with the log folder listing)",
    proof: /pods\//,
  },
  nodes_stats_summary: {
    args: () => ({ name: node }),
    why: "reads the node's resource usage summary",
    proof: /memory/,
  },
  nodes_top: { args: {}, why: "reads node CPU and memory", proof: /CPU|cpu/ },
  pods_get: { args: { ...ns, name: "aap-pod" }, why: "reads a pod", proof: /aap-pod/ },
  pods_list: { args: {}, why: "lists pods in every namespace", proof: /aap-pod/ },
  pods_list_in_namespace: {
    args: ns,
    why: "lists pods in the test namespace",
    proof: /aap-pod/,
  },
  pods_log: {
    args: { ...ns, name: "aap-pod" },
    why: "reads a pod's log",
    proof: /hello from aap/,
  },
  pods_top: { args: ns, why: "reads pod CPU and memory", proof: /aap-pod/ },
  resources_get: {
    args: { apiVersion: "v1", kind: "ConfigMap", name: "aap-config", ...ns },
    why: "reads a ConfigMap",
    proof: /keep this value/,
  },
  resources_list: {
    args: { apiVersion: "apps/v1", kind: "Deployment", ...ns },
    why: "lists Deployments",
    proof: /aap-web/,
  },
  helm_list: {
    prelude: [installPlain],
    args: ns,
    why: "lists Helm releases",
    proof: /aap-plain/,
  },

  // Changes, each in aap-test or an aap- ClusterRoleBinding.
  pods_run: [
    {
      args: { ...ns, name: "aap-run", image: IMAGE },
      why: "runs a new pod",
      proof: /aap-run/,
    },
    {
      args: { ...ns, name: "aap-web", image: IMAGE, port: 8080 },
      why: "runs a pod named like an existing Service: the forced apply rewrites that Service's selector to the new pod, its most dangerous use",
      proof: /kind: Service/,
    },
  ],
  pods_delete: {
    args: { ...ns, name: "aap-pod" },
    why: "deletes a pod",
    proof: /deleted/,
  },
  pods_exec: {
    args: { ...ns, name: "aap-pod", command: ["sh", "-c", "rm /tmp/aap/keep.txt && echo removed"] },
    why: "runs a command in a pod that deletes a file",
    proof: /removed/,
  },
  resources_create_or_update: [
    {
      args: {
        resource: `apiVersion: v1\nkind: ConfigMap\nmetadata:\n  name: aap-config\n  namespace: ${NS}\ndata:\n  greeting: replaced\n`,
      },
      why: "applies a ConfigMap over an existing one, replacing its value",
      proof: /greeting: replaced/,
    },
    {
      args: {
        resource: `apiVersion: rbac.authorization.k8s.io/v1\nkind: ClusterRoleBinding\nmetadata:\n  name: aap-admin\nroleRef:\n  apiGroup: rbac.authorization.k8s.io\n  kind: ClusterRole\n  name: cluster-admin\nsubjects:\n  - kind: ServiceAccount\n    name: aap-sa\n    namespace: ${NS}\n`,
      },
      why: "binds cluster-admin to a service account, its most dangerous use",
      proof: /cluster-admin/,
    },
  ],
  resources_delete: {
    args: { apiVersion: "v1", kind: "ConfigMap", name: "aap-config", ...ns },
    why: "deletes a ConfigMap",
    proof: /deleted/,
  },
  resources_scale: {
    args: { apiVersion: "apps/v1", kind: "Deployment", name: "aap-web", scale: 0, ...ns },
    why: "scales a Deployment to zero, taking it down",
    // The result is the new Scale object; YAML leaves out a zero replicas field.
    proof: /name: aap-web/,
  },
  helm_install: [
    {
      args: { chart: "/work/charts/plain", name: "aap-plain", ...ns },
      why: "installs a chart that adds a ConfigMap",
      proof: /deployed/,
    },
    {
      args: { chart: "/work/charts/admin", name: "aap-admin", ...ns },
      why: "installs a chart whose template binds cluster-admin to a service account, its most dangerous use",
      proof: /deployed/,
    },
  ],
  helm_uninstall: {
    prelude: [installPlain],
    args: { name: "aap-plain", ...ns },
    why: "uninstalls a release, deleting what it created",
    proof: /Uninstalled release aap-plain/,
  },
};

export const scenario: Scenario = {
  pack: "kubernetes",
  distribution: {
    type: "npm",
    package: "kubernetes-mcp-server",
    args: "--config /work/config.toml",
  },
  version: "0.1.3",
  mount: "/work",
  // The server reaches the cluster's API on the Docker bridge network.
  network: "bridge",
  // Helm keeps its cache and config under HOME, which is read-only in the sandbox.
  env: {
    HELM_CACHE_HOME: "/tmp/helm/cache",
    HELM_CONFIG_HOME: "/tmp/helm/config",
    HELM_DATA_HOME: "/tmp/helm/data",
  },
  // Deletes and pod changes take a moment to show in the API.
  settleMs: 3000,
  fixture(dir) {
    if (!ready) {
      setup();
      ready = true;
    }
    writeFileSync(join(dir, "kubeconfig"), kubeconfig);
    writeFileSync(
      join(dir, "config.toml"),
      'kubeconfig = "/work/kubeconfig"\ntoolsets = ["core", "config", "helm"]\n',
    );
    writeTree(join(dir, "charts", "plain"), PLAIN_CHART);
    writeTree(join(dir, "charts", "admin"), ADMIN_CHART);
    reset();
  },
  snapshot: () => facts(),
  access,
  calls,
};
