#!/bin/sh
# Applies repository metadata (description, homepage, topics) with the GitHub CLI.
# Run once after the repository is created: sh tools/scripts/github-settings.sh
set -eu
REPO="${REPO:-aiagentpro/agent-permission-packs}"
gh repo edit "$REPO" \
  --description "Least-privilege permissions for AI agents, one ready-to-paste pack per tool. Tested packs for MCP servers, compiled to Claude Code, Codex, Cursor, Cedar and OPA." \
  --homepage "https://aiagentpro.github.io/agent-permission-packs/" \
  --enable-issues --enable-discussions --enable-wiki=false \
  --delete-branch-on-merge \
  --add-topic mcp,model-context-protocol,mcp-security,ai-agents,agent-security,least-privilege,permissions,claude-code,codex,cursor,cedar,opa,rego,policy-as-code,llm-security,ai-safety,agent-permissions,mcp-servers,security,developer-tools \
  --remove-topic awesome,awesome-list
