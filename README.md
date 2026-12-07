# Anchor

**Anchor** is an agent-agnostic **MCP Server + Skill bundle** (TypeScript / `npx`) that prevents **context and decision drift** when working with AI coding assistants (Antigravity, Claude Code, Cursor).

## Why It Exists

AI coding agents forget project conventions, invent conflicting domain terms, and violate architectural decisions between sessions. Instead of re-explaining your rules or bloating prompts with every doc in your repo, Anchor indexes your repo's plain Markdown files and enforces a two-step **Pre-Flight + Drift Check** loop.

## Core Design

- **Single Source of Truth**: Plain Markdown in your repo (`GLOSSARY.md`, `docs/adr/*.md`, `.anchor/invariants.md` or frontmatter-tagged rules)—git-friendly and human-editable.
- **Three Core Building Blocks**:
  1. **Term** (`GLOSSARY.md`) — what things are called (and what synonyms to avoid).
  2. **Decision** (`docs/adr/*.md`) — why a hard-to-reverse choice was made.
  3. **Invariant** — a checkable rule stating what must always or never be true.
- **Active Two-Step Loop** (driven by `SKILL.md`):
  1. **Pre-Flight**: Before editing files, the agent calls `get_context(paths)` to pull only the Terms, Decisions, and Invariants relevant to those paths.
  2. **Drift Check**: Before finishing, the agent calls `check_drift(changed_files)` to surface any violated invariants, avoided terms, or conflicting decisions.

## 1–2 Week MVP Scope

1. **Markdown Indexer** (`src/indexer.ts`): Parse `GLOSSARY.md`, `docs/adr/*.md`, and `.anchor/invariants.md` (with optional `paths:` / `scope:` glob tags) into an in-RAM index.
2. **MCP Server** (`src/server.ts` via `src/index.ts`): Expose `get_context` and `check_drift` tools over stdio.
3. **Agent Skill** (`skills/anchor/SKILL.md`): Instruct any compatible agent when to run Pre-Flight and Drift Check.
4. **CLI / `npx anchor`** (`src/cli.ts`): Run `anchor init` (scaffolds starter files) and `anchor check` (runs drift check locally or in CI).
