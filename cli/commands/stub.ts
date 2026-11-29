// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 The awesome-agent-permissions Authors
import { type Command, emit } from "../command.js";
import { EXIT } from "../exit-codes.js";

/** A registered command whose implementation has not landed yet. Routing stays complete. */
export const stubCommand = (name: string, summary: string, usage: string): Command => ({
  name,
  summary,
  usage,
  async run(ctx) {
    const message = `${name}: not available yet`;
    if (ctx.json) emit(ctx, { ok: false, error: message }, "");
    else ctx.io.stderr(`${message}\n`);
    return EXIT.usage;
  },
});
