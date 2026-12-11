// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 The agent-permission-packs Authors

import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import type { Distribution } from "../model.js";
import type { DraftConfig } from "./build.js";

export interface SandboxPlan {
  /** Commands run before the server starts (installing with network access). */
  setup: string[][];
  /** The command that starts the server, with no network and no host credentials. */
  run: { command: string; args: string[] };
  /** Commands that clean up the sandbox. */
  cleanup: string[][];
}

const SAFE = /^[A-Za-z0-9@/._:+-]+$/;
/** Start arguments may also hold = and , (for example --tools=all). They are argv entries, never shell text. */
const SAFE_ARG = /^[A-Za-z0-9@/._:+=,-]+$/;
const safeArg = (v: string): string => {
  if (!SAFE_ARG.test(v)) throw new Error(`refusing unsafe args: ${JSON.stringify(v)}`);
  return v;
};
/** Every sandbox volume and container name starts with this. */
export const SANDBOX_PREFIX = "aap-draft-";

/** Commands that list leftover sandbox containers, then volumes (see sweepSandboxes). */
export const sweepCommands = (): string[][] => [
  ["docker", "ps", "-aq", "--filter", `name=^${SANDBOX_PREFIX}`],
  ["docker", "volume", "ls", "-q", "--filter", `name=^${SANDBOX_PREFIX}`],
];

/**
 * Remove leftover sandbox containers and volumes. A server that times out while Docker is still
 * creating its container can outlive the per-draft cleanup, so bulk runs sweep before and after.
 */
export const sweepSandboxes = (): number => {
  const [containers, volumes] = sweepCommands() as [string[], string[]];
  const list = (cmd: string[]) =>
    execFileSync(cmd[0] as string, cmd.slice(1), { encoding: "utf8" })
      .split("\n")
      .filter(Boolean);
  let removed = 0;
  for (const id of list(containers)) {
    execFileSync("docker", ["rm", "-f", id], { stdio: "ignore" });
    removed++;
  }
  for (const v of list(volumes)) {
    try {
      execFileSync("docker", ["volume", "rm", v], { stdio: "ignore" });
    } catch {
      /* in use by a draft still running elsewhere */
    }
  }
  return removed;
};

const safe = (label: string, v: string): string => {
  if (!SAFE.test(v)) throw new Error(`refusing unsafe ${label}: ${JSON.stringify(v)}`);
  return v;
};

export type SandboxNetwork = "none" | "bridge" | `aap-${string}`;

/** Only no network, the default bridge, or a test's own aap-* network; never the host's. */
export const safeNetwork = (n: string): SandboxNetwork => {
  if (n === "none" || n === "bridge" || /^aap-[a-z0-9-]+$/.test(n)) return n as SandboxNetwork;
  throw new Error(`refusing network: ${JSON.stringify(n)}`);
};

/**
 * Plan a two-step sandbox: install into a fresh Docker volume with network access, then start
 * the server read-only, with no network, limited memory and CPU, and only placeholder environment.
 * Arguments are passed to docker as separate argv entries, never through a shell.
 */
export interface SandboxOptions {
  /** Extra folders to bind into the container (behaviour tests mount their fixture). */
  mounts?: { host: string; container: string; readOnly?: boolean }[];
  /** Working folder for an npm server (a project folder); the package stays installed in /srv. */
  workdir?: string;
  /**
   * Docker network for the running server: "none" (the default), "bridge" when a test needs
   * egress, or a network the behaviour harness made for a throwaway service (named aap-*).
   */
  network?: SandboxNetwork;
  /**
   * Host variables handed to the server by name only (`-e NAME`), so a secret's value never
   * appears in the docker command line; the caller must put them in docker's own environment.
   */
  passEnv?: string[];
}

export const planSandbox = (
  d: Distribution,
  version: string,
  config: DraftConfig,
  env: Record<string, string> = {},
  opts: SandboxOptions = {},
): SandboxPlan => {
  const s = config.sandbox;
  const vol = `${SANDBOX_PREFIX}${randomBytes(6).toString("hex")}`;
  const name = `${vol}-run`;
  const limits = [
    "--rm",
    "-i",
    "--name",
    name,
    "--network",
    safeNetwork(opts.network ?? "none"),
    "--read-only",
    "--tmpfs",
    "/tmp",
    "--memory",
    s.memory,
    "--cpus",
    s.cpus,
    "--cap-drop",
    "ALL",
    "--security-opt",
    "no-new-privileges",
  ];
  const envArgs = [
    ...Object.entries(env).flatMap(([k, v]) => ["-e", `${safe("env name", k)}=${v}`]),
    ...(opts.passEnv ?? []).flatMap((k) => ["-e", safe("env name", k)]),
    ...(opts.mounts ?? []).flatMap((m) => [
      "-v",
      `${safe("mount", m.host)}:${safe("mount", m.container)}${m.readOnly ? ":ro" : ""}`,
    ]),
  ];
  // Remove the container first: killing the docker client does not stop it at once.
  const cleanup = [
    ["docker", "rm", "-f", name],
    ["docker", "volume", "rm", "-f", vol],
  ];
  const extraArgs = d.args ? d.args.split(" ").filter(Boolean).map(safeArg) : [];
  if (d.type === "npm") {
    const pkg = `${safe("package", d.package ?? "")}@${safe("version", version)}`;
    const image = safe("image", s.images.npm ?? "");
    return {
      setup: [
        [
          "docker",
          "run",
          "--rm",
          "-v",
          `${vol}:/srv`,
          image,
          "npm",
          "install",
          "--prefix",
          "/srv",
          "--ignore-scripts",
          "--no-audit",
          "--no-fund",
          pkg,
        ],
      ],
      run: {
        command: "docker",
        args: [
          "run",
          ...limits,
          ...envArgs,
          "-v",
          `${vol}:/srv:ro`,
          "-w",
          opts.workdir ? safe("workdir", opts.workdir) : "/srv",
          image,
          "npx",
          ...(opts.workdir ? ["--prefix", "/srv"] : []),
          "--offline",
          "--no-install",
          // From a project folder npx finds a scoped package only by its program's name.
          opts.workdir && d.command ? safe("command", d.command) : safe("package", d.package ?? ""),
          ...extraArgs,
        ],
      },
      cleanup,
    };
  }
  if (d.type === "pypi") {
    const image = safe("image", s.images.pypi ?? "");
    const pkg = `${safe("package", d.package ?? "")}==${safe("version", version)}`;
    const cmd = safe("command", d.command ?? d.package ?? "");
    return {
      setup: [
        [
          "docker",
          "run",
          "--rm",
          "-v",
          `${vol}:/srv`,
          image,
          "pip",
          "install",
          "--no-cache-dir",
          "--target",
          "/srv",
          pkg,
        ],
      ],
      run: {
        command: "docker",
        args: [
          "run",
          ...limits,
          ...envArgs,
          "-e",
          "PYTHONPATH=/srv",
          "-v",
          `${vol}:/srv:ro`,
          image,
          // pip --target puts console scripts in /srv/bin; they are the package's real entry point
          // (namespace packages such as awslabs.* have no runnable top-level module). The names are
          // positional arguments, never part of the script text.
          "sh",
          "-c",
          'if [ -x "/srv/bin/$1" ]; then s="$1"; shift 2; exec "/srv/bin/$s" "$@"; else m="$2"; shift 2; exec python -m "$m" "$@"; fi',
          "sh",
          cmd,
          cmd.replace(/-/g, "_"),
          ...extraArgs,
        ],
      },
      cleanup,
    };
  }
  if (d.type === "docker") {
    const image = `${safe("image", d.image ?? "")}:${safe("version", version)}`;
    const extra = d.command ? d.command.split(" ").map((p) => safe("command", p)) : [];
    return {
      setup: [["docker", "pull", image]],
      run: {
        command: "docker",
        args: ["run", ...limits, ...envArgs, image, ...extra, ...extraArgs],
      },
      // Docker servers use no volume. Remove the pulled image too: hundreds of drafts fill the disk.
      cleanup: [cleanup[0] as string[], ["docker", "rmi", image]],
    };
  }
  throw new Error(
    `cannot sandbox a ${d.type} distribution; use --from-tools-json, or the remote URL`,
  );
};

export const dockerAvailable = (): boolean => {
  try {
    execFileSync("docker", ["info"], { stdio: "ignore", timeout: 10_000 });
    return true;
  } catch {
    return false;
  }
};
