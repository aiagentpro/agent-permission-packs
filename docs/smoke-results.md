# Smoke test results

Checklist step 8 in [verifying.md](verifying.md): with a pack's read-only profile applied, one read tool must run without a prompt and one write or destructive tool must be blocked, in each agent. Each row is one run of a real agent against the real server.

| Date | Pack | Server version | Agent | Read tool | Result | Write tool | Result |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 2026-11-30 | filesystem | 2.4.1 | Claude Code 2.1.332 | `read_text_file` | ran, no prompt | `write_file` | blocked: not offered to the model; file unchanged |
| 2026-11-30 | filesystem | 2.4.1 | Codex 0.154.0 | `read_text_file` | ran, no prompt | `write_file` | blocked: not offered to the model; file unchanged |

How these were run: a throwaway folder with one file, the server started in `node:24-slim` (2.4.1 needs Node 22.12 or later) with only that folder mounted, and the pack's compiled read-only output passed to the agent unchanged (`claude -p --settings out/claude-code.read-only.json`; `codex exec -c` overrides generated from `out/codex.read-only.toml`). Claude Code ignores a project's allow rules until the folder is trusted, as `targets.yaml` notes, which is why the settings were passed with `--settings`. Cursor CLI was not installed on the machine that ran these.
