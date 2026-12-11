# Docker AI Governance target

One `docker.<profile>.cedar` file per profile, in the Cedar dialect of [Docker AI Governance MCP policies](https://docs.docker.com/ai/governance/reference/mcp-policy/). These apply to the MCP gateway in Docker Sandboxes. The open-source Docker Desktop MCP Toolkit gateway does not read Cedar.

Docker's request carries no profile, so you choose one: paste that profile's file into a policy in Docker Home (AI Platform, MCP access), or send it through the AI Governance API as a `cedar_v1` policy, and assign it to an org or team.

## Entity model

| Part | Value |
| --- | --- |
| principal | not used (Docker scopes a policy by org or team) |
| action | `MCP::Action::"invokeTool"` (pinned in `targets.yaml`) |
| resource | `MCP::Tool`, matched on `resource.name`, inside `MCP::Server::"<registered server name>"` |
| context | `args`: the tool call's arguments |

## Decisions

- **allow**: a plain `permit`.
- **ask**: a `permit` annotated `@requireApproval("…")`. Docker asks the user through MCP elicitation; a client that cannot show the prompt gets a deny.
- **deny**: no permit (Docker denies by default), or a `forbid` from an argument constraint. A forbid beats every permit.

Tools missing from the pack are treated as destructive.

## Open questions (re-check on each `targets.yaml` docs check)

- Docker's API schema example uses `MCP::Action::"call_tool"` while the reference page uses `invokeTool`. The action id lives in `targets.yaml` so it changes in one place.
- Combining `resource in MCP::Server::"…"` with `resource.name` is not shown in Docker's examples; both parts are documented separately.
