# OPA / Rego target

One `<pack>.rego` file (Rego v1) holds all three profiles.

Query `data.agent_permissions.<server>.decision` with this input:

```json
{ "profile": "standard", "tool": "push_files", "args": { "branch": "main" } }
```

The result is `"allow"`, `"ask"` or `"deny"`. `args` is optional; argument constraints apply only when it is present. Tools missing from the pack are treated as destructive.

Local testing needs the pinned OPA binary: `sh tools/scripts/install-opa.sh`.
