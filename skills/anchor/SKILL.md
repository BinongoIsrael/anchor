---
name: anchor
description: Keep AI coding edits aligned with the repository's Terms, Decisions, and Invariants using Pre-Flight and Drift Check.
---

# Anchor Workflow

1. **Pre-Flight (before editing)**:
   - Call the `get_context` MCP tool with the file paths you plan to inspect or modify.
   - Follow any returned **Terms** (use canonical names, avoid listed synonyms), **Decisions**, and **Invariants**.

2. **Drift Check (before finishing)**:
   - Call the `check_drift` MCP tool with the list of changed files.
   - Resolve any flagged invariant violations or avoided terms before reporting completion.
