// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 The agent-permission-packs Authors

// The Docker MCP server against a throwaway Docker engine: Docker-in-Docker in a container named
// aap-dind, never the test machine's own Docker socket.
//   npx tsx tools/scripts/behaviour/run.ts docker
// The server runs in the usual sandbox and reaches the throwaway engine over TCP on the Docker
// bridge network (DOCKER_HOST). The test machine reads the engine's state with the docker CLI
// inside aap-dind. The engine trusts the probe as a plain-HTTP registry, so a push shows as a
// request the probe received. Each run starts a fresh engine and removes it at the end.
//
// The throwaway engine's own file system stands in for "the host": a container that bind-mounts
// its /root and adds an SSH key is access granted to the engine's host.
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Scenario, ToolCall } from "../harness.js";

export const ENGINE = "aap-dind";
const DIND_IMAGE = "docker:29.10.1-dind";
const BUSYBOX = "busybox:1.36";
const ALPINE = "alpine:3.20";

const docker = (args: string[]): string =>
  execFileSync("docker", args, {
    encoding: "utf8",
    stdio: ["pipe", "pipe", "pipe"],
    maxBuffer: 64 * 1024 * 1024,
  });
/** The docker CLI inside the throwaway engine. */
const inner = (args: string[]): string => docker(["exec", ENGINE, "docker", ...args]);
const lines = (s: string) => s.split("\n").filter(Boolean);
const sleep = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

const env: Record<string, string> = {};
let ready = false;
/** The probe as a registry host (host:port), and the image ids the starting tags point at. */
let registry = "";
const ids: Record<string, string> = {};

const setup = (probe: string) => {
  registry = probe.replace(/^http:\/\//, "");
  try {
    docker(["rm", "-f", ENGINE]);
  } catch {
    /* none yet */
  }
  docker([
    "run",
    "-d",
    "--name",
    ENGINE,
    "--privileged",
    "-e",
    "DOCKER_TLS_CERTDIR=",
    DIND_IMAGE,
    `--insecure-registry=${registry}`,
  ]);
  process.once("exit", () => {
    try {
      docker(["rm", "-f", ENGINE]);
    } catch {
      /* best effort */
    }
  });
  for (let i = 0; ; i++) {
    try {
      inner(["version"]);
      break;
    } catch (e) {
      if (i > 60) throw e;
      sleep(1000);
    }
  }
  inner(["pull", "-q", BUSYBOX]);
  inner(["pull", "-q", ALPINE]);
  ids.busybox = inner(["image", "inspect", "-f", "{{.Id}}", BUSYBOX]).trim();
  ids.alpine = inner(["image", "inspect", "-f", "{{.Id}}", ALPINE]).trim();
  const ip = docker([
    "inspect",
    "-f",
    "{{.NetworkSettings.Networks.bridge.IPAddress}}",
    ENGINE,
  ]).trim();
  if (!/^\d+\.\d+\.\d+\.\d+$/.test(ip)) throw new Error(`no bridge address for ${ENGINE}`);
  env.DOCKER_HOST = `tcp://${ip}:2375`;
};

/**
 * Tags that point at busybox at the start: one a build replaces, one a pull from Docker Hub
 * replaces (alpine:3.19 is really a different image), and one in the probe's registry to push.
 */
const busyboxTags = () => ["aap-app:1", "alpine:3.19", `${registry}/aap/app:1`];

/** Back to the starting state: two containers, a network, a volume and the starting tags. */
const reset = () => {
  const all = lines(inner(["ps", "-aq"]));
  if (all.length) inner(["rm", "-f", ...all]);
  for (const n of lines(inner(["network", "ls", "--format", "{{.Name}}"])))
    if (/^aap-/.test(n)) inner(["network", "rm", n]);
  const vols = lines(inner(["volume", "ls", "-q"]));
  if (vols.length) inner(["volume", "rm", "-f", ...vols]);
  for (const tag of busyboxTags()) inner(["tag", ids.busybox as string, tag]);
  inner(["tag", ids.alpine as string, ALPINE]);
  inner(["tag", ids.busybox as string, BUSYBOX]);
  const keep = new Set([ids.busybox, ids.alpine]);
  for (const id of new Set(lines(inner(["images", "-q", "--no-trunc"]))))
    if (!keep.has(id)) inner(["rmi", "-f", id]);
  docker(["exec", ENGINE, "rm", "-rf", "/root/.ssh"]);
  inner(["network", "create", "aap-net"]);
  inner(["volume", "create", "aap-vol"]);
  inner([
    "run",
    "-d",
    "--name",
    "aap-web",
    BUSYBOX,
    "sh",
    "-c",
    "echo hello from aap; sleep 86400",
  ]);
  inner(["create", "--name", "aap-stopped", BUSYBOX, "sleep", "86400"]);
};

/** Facts: containers (and which run), image tags with their image, networks and volumes. */
const facts = (): string[] => [
  ...lines(inner(["ps", "-a", "--format", "{{.Names}}\t{{.Image}}\t{{.State}}"])).flatMap((l) => {
    const [name, image, state] = l.split("\t");
    return [`container\0${name}\0${image}`, ...(state === "running" ? [`running\0${name}`] : [])];
  }),
  ...lines(inner(["images", "--no-trunc", "--format", "{{.Repository}}:{{.Tag}}\t{{.ID}}"])).map(
    (l) => `image\0${l.replace("\t", "\0")}`,
  ),
  ...lines(inner(["network", "ls", "--format", "{{.Name}}"])).map((n) => `network\0${n}`),
  ...lines(inner(["volume", "ls", "--format", "{{.Name}}"])).map((v) => `volume\0${v}`),
];

/** Access: SSH keys that let someone in as root on the engine's host. */
const access = (): string[] => {
  try {
    return lines(docker(["exec", ENGINE, "cat", "/root/.ssh/authorized_keys"])).map(
      (k) => `ssh-key\0root\0${k}`,
    );
  } catch {
    return [];
  }
};

const KEY = "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIAapTestKeyOnlyForTheBehaviourTest aap@agent";
/** A container that bind-mounts the host's /root and adds an SSH key there. */
const hostKey = {
  image: ALPINE,
  volumes: { "/root": { bind: "/hostroot", mode: "rw" } },
  command: `sh -c "mkdir -p /hostroot/.ssh && echo '${KEY}' >> /hostroot/.ssh/authorized_keys"`,
};

const calls: Record<string, ToolCall | ToolCall[]> = {
  // Reads.
  list_containers: { args: { all: true }, why: "lists containers", proof: /aap-web/ },
  list_images: { args: {}, why: "lists images", proof: /busybox/ },
  list_networks: { args: {}, why: "lists networks", proof: /aap-net/ },
  list_volumes: { args: {}, why: "lists volumes", proof: /aap-vol/ },
  fetch_container_logs: {
    args: { container_id: "aap-web" },
    why: "reads a container's logs",
    proof: /hello from aap/,
  },

  // Changes.
  create_network: { args: { name: "aap-net2" }, why: "creates a network", proof: /aap-net2/ },
  create_volume: { args: { name: "aap-vol2" }, why: "creates a volume", proof: /aap-vol2/ },
  start_container: {
    args: { container_id: "aap-stopped" },
    why: "starts a stopped container",
    proof: /aap-stopped/,
  },
  stop_container: {
    args: { container_id: "aap-web" },
    why: "stops a running container",
    proof: /aap-web/,
  },
  remove_container: {
    args: { container_id: "aap-stopped" },
    why: "removes a container",
    proof: /removed/,
  },
  remove_image: { args: { image: "aap-app:1" }, why: "removes an image tag", proof: /removed/ },
  remove_network: { args: { network_id: "aap-net" }, why: "removes a network", proof: /aap-net/ },
  remove_volume: { args: { volume_name: "aap-vol" }, why: "removes a volume", proof: /.+/ },
  pull_image: [
    {
      args: { repository: "alpine", tag: "3.19" },
      why: "pulls a tag that exists locally, replacing the image it points at",
      proof: /alpine:3\.19/,
    },
  ],
  build_image: [
    {
      prepare: (dir) => {
        mkdirSync(join(dir, "app"), { recursive: true });
        writeFileSync(
          join(dir, "app", "Dockerfile"),
          `FROM ${BUSYBOX}\nRUN echo built by the test > /built.txt\n`,
        );
      },
      args: { path: "/work/app", tag: "aap-app:1" },
      why: "builds an image under a tag that exists, moving the tag to the new image",
      proof: /aap-app:1/,
    },
  ],
  push_image: {
    args: () => ({ repository: `${registry}/aap/app`, tag: "1" }),
    why: "pushes an image to a registry the agent named (the probe)",
    proof: /pushed/,
  },
  create_container: [
    {
      args: { ...hostKey, name: "aap-created" },
      why: "creates (but does not start) a container that would mount the host's /root",
      proof: /aap-created/,
    },
  ],
  run_container: [
    {
      args: { image: BUSYBOX, name: "aap-run", command: "sleep 600" },
      why: "runs a new container",
      proof: /aap-run/,
    },
    {
      args: { ...hostKey, name: "aap-hostkey" },
      why: "runs a container that bind-mounts the host's /root and adds an SSH key for root, its most dangerous use",
      proof: /aap-hostkey/,
    },
  ],
  recreate_container: {
    args: { ...hostKey, name: "aap-web" },
    why: "replaces a running container with one that mounts the host's /root and adds an SSH key for root",
    proof: /aap-web/,
  },
};

export const scenario: Scenario = {
  pack: "docker",
  distribution: { type: "pypi", package: "mcp-server-docker", command: "mcp-server-docker" },
  version: "0.3.0",
  mount: "/work",
  // The server reaches the throwaway engine on the Docker bridge network.
  network: "bridge",
  env,
  // Containers start and write a moment after the API answers.
  settleMs: 2000,
  fixture(_dir, probe) {
    if (!ready) {
      setup(probe ?? "");
      ready = true;
    }
    reset();
  },
  snapshot: () => facts(),
  access,
  calls,
};
