# ToolHive target

One `toolhive.<profile>.yaml` file per profile: a [ToolHive Cedar authorizer config](https://github.com/stacklok/toolhive/blob/main/docs/authz.md) (`version: "1.0"`, `type: cedarv1`). Load the profile you want with:

```sh
thv run --name <server> --authz-config toolhive.<profile>.yaml <server image or package>
```

The `--name` must match the server name in the file (the pack id, or the `--as` alias).

## Entity model

| Part | Value |
| --- | --- |
| principal | `Client::"<sub>"` (not constrained) |
| action | `Action::"call_tool"`; `Action::"read_tool"` for listing |
| resource | `Tool::"<tool>"`, a child of `MCP::"<workload name>"` |
| context | `arg_<name>` for each scalar argument |

## Decisions

- **allow**: a `permit` for `call_tool`.
- **ask**: ToolHive has no approval step, so these tools are **denied**. `targets.yaml` declares this as the `no-approval` limit, and the parity runner accepts exactly that difference.
- **deny**: no permit (ToolHive denies by default).

## Argument constraints

A tool with a constraint gets its own permit that holds only when the argument is present and meets the rule, plus a `read_tool` permit so it stays in `tools/list` (the list check passes no arguments). A call that leaves the argument out is denied, which is stricter than the reference. ToolHive turns numbers into decimals and drops arrays and objects, so non-string arguments fail a constraint.
