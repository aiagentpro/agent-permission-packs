# The pack format

A pack describes one tool (an MCP server in v1) in two files:

- `pack.yaml`: every action of the tool, with a risk class.
- `tests.yaml`: cases that every compiled output must agree with.

The complete worked example is [`packs/mcp/github`](../packs/mcp/github/pack.yaml). The schemas are in [`schema/`](../schema/).

## Risk classes

Every action gets exactly one class. When a tool does several things (for example one tool that adds, edits and deletes comments), class it by the most dangerous thing it can do, and say so in `notes`.

| Class | Covers | Examples |
| --- | --- | --- |
| `read` | Gets, lists, searches | `get_file_contents`, `search_code` |
| `write` | Creates and edits that can be undone | `create_pull_request`, `issue_write` |
| `destructive` | Deletes, merges, force pushes, drops, destroys, or anything that is hard to undo | `merge_pull_request`, `push_files`, `delete_repository` |
| `privilege` | Changes who has access: keys, tokens, deploy keys, invites, roles, branch rules | `create_repository_ruleset` |
| `egress` | Sends, posts, publishes or pays outside the system | `create_gist` (gists can be public) |

`privilege` is what makes this least privilege rather than just safe mode: an agent that can create a key or change a role can widen its own access, so no profile allows it without a human.

`egress` is one class. Optional `tags` such as `sends-message`, `moves-money` or `publishes` add detail without changing the decision.

Each tool may record a `source`: `human` (a person checked it), `assisted` (classed with AI assistance, awaiting a person), `annotation` or `tools-json` (from the server's own MCP annotations), `heuristic` (raised by a name keyword), `default` (no annotations, defaulted to `write`) or `drift` (added by drift detection). A pack can only become verified when every tool is `human`.

A pack's `status` is one of:

- `draft`: classed by automation (annotations, heuristics). The CLI needs `--allow-draft`.
- `checked`: every tool was checked against the server's source with AI assistance (`assisted` or `human`), with a hand-written test for every class. It must say what it was checked against in `checked_against` (the version and source files). Shown as "AI-checked"; a person has not confirmed it yet.
- `verified`: every tool confirmed, by a behaviour test (`tested`, with `verified_by_tests: true` and a confirmed result for the same class in the pack's `behaviour.yaml`) or by a person (`human`, with that person in `verified_by`), plus a maintainer's approval.

A behaviour test (`tools/scripts/behaviour/run.ts`) starts the real server in the sandbox, calls each tool against a throwaway target with arguments chosen to reach its most dangerous use, and compares the state before and after: no change means `read`, only additions `write`, any loss `destructive`, a request out to an address the test controls `egress`, access granted or taken away `privilege` (a scenario lists who holds which access, such as a role's grants on a table, a team's access to a project or a key that accepts data, and any entry that appears or goes away counts). A call the server must refuse is checked to leave the state unchanged. A server that needs a credential gets it by variable name only, so the value never appears in a command line or a file. A tool is `tested` only when the result shows exactly its class.

The `optional` tag marks a tool that the server exposes only in some modes (for example behind a feature flag or toolset). It keeps its class everywhere, but drift detection does not report it as removed when a run does not list it.

## Profiles

| Class | read-only | standard | full |
| --- | --- | --- | --- |
| `read` | allow | allow | allow |
| `write` | deny | ask | allow |
| `destructive` | deny | deny | ask |
| `privilege` | deny | deny | ask |
| `egress` | deny | ask | ask |

Packs normally leave `profiles` out and get this matrix. A pack may set its own profiles only to be stricter; validation rejects anything looser.

## Tools a server adds later

Any tool that is not in the pack is treated as `destructive`: denied in read-only and standard, ask in full. The nightly drift job adds new tools to the pack as `destructive` until a person classes them.

## Argument constraints

Some risks depend on arguments, such as pushing to `main`. Agent settings files cannot inspect arguments, so constraints only apply on gateways:

```yaml
constraints:
  push_files:
    branch: { not_in: [main, master] }
    requires: gateway-inspection
```

Rules: `in` and `not_in` take values with `*` wildcards; `matches` takes a regular expression (OPA only). A call that breaks a constraint, or leaves out a constrained argument, is denied. Constraints never loosen a class decision.

## Tests

```yaml
cases:
  - { profile: read-only, tool: push_files, expect: deny }
  - { profile: full, tool: push_files, args: { branch: main }, expect: deny }
  - { profile: standard, tool: __unknown_tool__, expect: deny }
```

The test runner checks every case against the reference decision engine and against every compiled output. It also generates a case for every tool in every profile. Cases with `args` are skipped on targets that cannot inspect arguments. `__unknown_tool__` stands for a tool the server adds later. A verified pack needs at least one hand-written case for every class it contains.

## What each target can and cannot do

| Target | Allow | Ask | Deny | Arguments | Known limits |
| --- | --- | --- | --- | --- | --- |
| Claude Code | yes | yes | yes | no | A tool missing from the pack prompts instead of being denied. Project allow rules wait for workspace trust. |
| Codex | yes | yes | yes | no | Stricter than the reference: tools missing from the pack are disabled. Project config applies in trusted projects only. |
| Cursor CLI | yes | prompts by default | yes | no | A tool missing from the pack prompts instead of being denied. |
| Cursor IDE | yes | prompts | **no** | no | Cannot deny anything; Cursor documents the allowlist as not a security boundary. |
| Cedar | yes | via `@approval("required")` | yes | wildcards only | Regular-expression constraints are skipped. |
| OPA / Rego | yes | yes | yes | yes | None. |
| Docker AI Governance | yes | via `@requireApproval` | yes | wildcards only | One policy per profile, applied to an org or team. Regular-expression constraints are skipped. |
| ToolHive | yes | **no**: denied | yes | wildcards only | No approval step, so ask becomes deny. One config per profile. A constrained tool needs its arguments passed. |

Each target's format version and limits are pinned in [`targets.yaml`](../targets.yaml). The test runner accepts exactly these differences and fails on any other.
