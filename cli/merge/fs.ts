// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 The awesome-agent-permissions Authors

import { randomBytes } from "node:crypto";
import {
  chmodSync,
  closeSync,
  copyFileSync,
  existsSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";

export const BACKUP_SUFFIX = ".bak";

export const readIfExists = (file: string): string | undefined =>
  existsSync(file) ? readFileSync(file, "utf8") : undefined;

/**
 * Write a file atomically: write a temp file next to it, flush, then rename over it.
 * A symlinked settings file (dotfile managers) is written through to its target.
 * With backup, the previous content is copied to `<file>.bak` first.
 */
export const atomicWrite = (
  file: string,
  content: string,
  opts: { backup?: boolean } = {},
): { backup?: string } => {
  const target = existsSync(file) && lstatSync(file).isSymbolicLink() ? realpathSync(file) : file;
  mkdirSync(dirname(target), { recursive: true });
  let mode: number | undefined;
  let backup: string | undefined;
  if (existsSync(target)) {
    mode = statSync(target).mode & 0o777;
    if (opts.backup) {
      backup = `${file}${BACKUP_SUFFIX}`;
      copyFileSync(target, backup);
    }
  }
  const tmp = join(
    dirname(target),
    `.${basename(target)}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`,
  );
  const fd = openSync(tmp, "wx", mode ?? 0o644);
  try {
    writeSync(fd, content);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  try {
    if (mode !== undefined) chmodSync(tmp, mode);
    renameSync(tmp, target);
  } catch (err) {
    rmSync(tmp, { force: true });
    throw err;
  }
  return backup ? { backup } : {};
};
