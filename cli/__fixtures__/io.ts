// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 The awesome-agent-permissions Authors

// Test helpers: run the CLI in-process with captured output and a fake environment.
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Io } from "../context.js";
import { main } from "../main.js";

export interface Run {
  code: number;
  stdout: string;
  stderr: string;
}

export const fakeIo = (over: Partial<Io> = {}): Io & { out: string[]; err: string[] } => {
  const outBuf: string[] = [];
  const errBuf: string[] = [];
  return {
    stdout: (t) => {
      outBuf.push(t);
    },
    stderr: (t) => {
      errBuf.push(t);
    },
    cwd: process.cwd(),
    env: {},
    platform: process.platform,
    ...over,
    out: outBuf,
    err: errBuf,
  };
};

export const run = async (argv: string[], over: Partial<Io> = {}): Promise<Run> => {
  const io = fakeIo(over);
  const code = await main(argv, io);
  return { code, stdout: io.out.join(""), stderr: io.err.join("") };
};

export const tempDir = (prefix = "aap-"): string => mkdtempSync(join(tmpdir(), prefix));
