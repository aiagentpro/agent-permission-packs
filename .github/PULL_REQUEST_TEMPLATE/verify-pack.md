## Verify pack

Pack: <!-- packs/mcp/<id> -->
Server version checked: <!-- exact version -->

Checklist (see docs/verifying.md):

- [ ] Installed the pinned version and confirmed the tool list matches `pack.yaml`
- [ ] Read each tool's docs or source before classing it, and set `source: human` on every tool
- [ ] Added `notes` for every class that is not obvious from the tool name
- [ ] Added constraints for argument-level risks, marked `requires: gateway-inspection`
- [ ] At least one hand-written test per class present
- [ ] Applied read-only in Claude Code, Codex and Cursor CLI and saw one allowed and one denied call in each
- [ ] Set `status: verified` and added myself to `verified_by`

Needs one approval from a maintainer or reviewer in `.github/reviewers.yaml`.
