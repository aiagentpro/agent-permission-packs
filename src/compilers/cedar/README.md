# Cedar target

One `<pack>.cedar` file holds all three profiles.

## Entity model

| Part | Value |
| --- | --- |
| principal | `Agent::"<any id>"` (not constrained) |
| action | `Action::"call_tool"` |
| resource | `McpServer::"<server name>"`, the name the user gave the server |
| context | `{ tool: String, profile: "read-only" \| "standard" \| "full", args?: Record<String, String> }` |

## Decisions

- **allow**: a plain `permit`.
- **ask**: a `permit` carrying `@approval("required")`. Your gateway must hold the call for human approval when the determining policy has this annotation.
- **deny**: no matching `permit` (Cedar denies by default), or a `forbid` from an argument constraint.

Tools missing from the pack are treated as destructive: denied in read-only and standard, approval in full.

## Argument constraints

Constraints apply when your gateway passes the tool call's arguments in `context.args`. They use `like`, which supports `*` wildcards only. Constraints written as regular expressions are skipped with a comment; use the Rego target for those.
