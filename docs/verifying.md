# Verifying a pack

A verified pack is a promise to everyone who pastes it: a person checked every tool. Use this checklist for every verification and paste it, filled in, into the PR.

## Two ways to confirm a tool

- **Behaviour test** (`npx tsx tools/scripts/behaviour/run.ts <pack> --apply`): for servers a sandbox can run with a throwaway target. Tools whose observed effect shows exactly their class become `source: tested`; set `verified_by_tests: true`. Any tool the test could not show (`milder`, `error` or `not-tested` in `behaviour.yaml`) still needs a person.
- **A person**, with the checklist below, for the rest.

## Checklist

1. **Pin the version.** Install the exact server version you are checking. Note it in the PR.
2. **Match the tool list.** Run `draft` against that version (or list tools in the MCP Inspector) and confirm `pack.yaml` lists exactly the same tools. Add missing tools; remove tools that no longer exist.
3. **Read before you class.** For every tool that is not obviously read-only, read its docs or source. Watch for:
   - tools that do several things (class by the most dangerous);
   - "query" or "run" tools that accept arbitrary statements (usually `destructive`);
   - anything that creates keys, tokens, invites or roles (`privilege`);
   - anything that sends, posts, publishes or pays outside the system (`egress`);
   - annotations that look wrong (for example a merge tool without `destructiveHint`).
4. **Mark each tool reviewed.** Set `source: human` on every tool you checked. Tools marked `assisted` were classed with AI help and still need you to confirm them.
5. **Explain the surprises.** Add `notes` wherever the class is not obvious from the tool name.
6. **Record argument risks.** Add `constraints` (with `requires: gateway-inspection`) for risks that depend on arguments, such as the target branch.
7. **Test every class.** `tests.yaml` needs at least one hand-written case for each class in the pack. Run `make ci`.
8. **Try it in real agents.** Run `npx tsx tools/scripts/smoke.ts <pack>` and follow the printed steps in Claude Code, Codex and Cursor CLI: with the read-only profile, one read tool must run and one write or destructive tool must be blocked or prompt.
9. **Starting from an AI-checked pack?** The classes, notes and tests are a starting point, not a substitute: confirm each class yourself, then change its `source` from `assisted` to `human`.
10. **Sign it.** Set `status: verified` and add your GitHub handle to `verified_by`. Server authors also set `verified_by_author: true`.

## What reviewers check

- The tool list matches the stated version.
- A sample of tools, always including every `destructive`, `privilege` and `egress` tool, against the server's docs or source.
- That the smoke test was done in at least the three P0 agents.
