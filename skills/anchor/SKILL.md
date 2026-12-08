---
name: anchor
description: Keep AI coding edits aligned with the repository's Terms, Decisions, and Invariants using Pre-Flight, Drift Check, and Bootstrap Discovery.
---

# Anchor Workflow

## 1. Standard Loop

1. **Pre-Flight (before editing)**:
   - Call the `get_context` MCP tool with the file paths you plan to inspect or modify.
   - Follow any returned **Terms** (use canonical names, avoid listed synonyms), **Decisions**, and **Invariants**.

2. **Drift Check (before finishing)**:
   - Call the `check_drift` MCP tool with the list of changed files.
   - Resolve any flagged invariant violations or avoided terms before reporting completion.

## 2. Bootstrap / Discover (Empty or Starter Repos)

When `get_context` returns a `bootstrapHint` (`uninitialized` or `starter`), or when the developer asks what to put in `GLOSSARY.md`, `docs/adr/`, or `.anchor/invariants.md`:

1. **Scan before asking**:
   - Call the `discover_signals` MCP tool (or run `anchor discover --json` / `npx @saksia/anchor discover --json`) to gather concrete naming collisions, invariant candidates, and decision prompts.
2. **Propose 3–5 targeted items** instead of asking the developer to invent rules from scratch:
   - **Terms (`GLOSSARY.md`)**: Focus only on naming collisions or overloaded domain words where an agent might guess the wrong synonym (e.g., `Workspace` vs `Org` vs `Tenant`). Skip obvious dictionary entries.
   - **Invariants (`.anchor/invariants.md`)**: Propose only short, checkable `forbid`/`require` rules scoped to specific `paths:` (e.g., forbidding `console.log` in core modules or keeping DB imports out of route handlers).
   - **Decisions (`docs/adr/*.md`)**: Propose only hard-to-reverse architectural choices that an agent might accidentally undo.
3. **Write only what the developer approves**:
   - Replace starter placeholders (`ExampleTerm`) with the developer's approved Terms, Decisions, and Invariants, then run `check_drift` to confirm the baseline is clean.

## 3. Suppressions & CI Formats

- Use inline `anchor-ignore` / `anchor-ignore-next-line` (optionally scoped with `: <Rule Name>`) for intentional single-line exemptions, and `anchor-ignore-file` (optionally `: <Rule Name>`) to exempt a file from a `require` Invariant.
- In CI or editor integrations, run `anchor check --json` or `anchor check --sarif` for machine-readable output.

## 4. Reactive Capture

Whenever the developer corrects a domain name ("we call this X, not Y") or enforces a boundary rule during a coding session, offer to record that single **Term** or **Invariant** in Anchor so future sessions inherit it automatically.
