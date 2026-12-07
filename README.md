<p align="center">
  <img src="assets/anchor-pixel.svg" alt="Anchor" width="112" height="112" />
</p>

<h1 align="center">Anchor</h1>

<p align="center">
  An agent-agnostic <strong>MCP Server + Skill bundle</strong> (TypeScript / <code>npx</code>) that prevents <strong>context and decision drift</strong> when working with AI coding assistants (Antigravity, Claude Code, Cursor).
</p>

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

## Tech Stack

- **Language**: TypeScript 7 (`strict: true`, ES2022 target, `NodeNext` ESM)
- **Runtime**: Node.js `>=20`
- **MCP Server**: `@modelcontextprotocol/sdk` (stdio transport)
- **Schema Validation**: Zod 4 (`zod`)
- **Testing**: Vitest 5 (`vitest`)
- **Core Indexer, Drift Engine & CLI**: Built directly on Node.js standard libraries (`node:fs`, `node:path`) with zero extra runtime dependencies

## Setup

### 1. Build & Link CLI
```bash
npm install
npm run build
npm link
```
Then initialize any repository and run checks:
```bash
anchor init
anchor check
```

### 2. Register MCP Server
Add `"anchor"` to your MCP client config (e.g., `~/.gemini/config/mcp_config.json`, Claude Code, or Cursor):
```json
{
  "mcpServers": {
    "anchor": {
      "command": "node",
      "args": ["/absolute/path/to/anchor/dist/index.js"]
    }
  }
}
```

### 3. Make Pre-Flight & Drift Check Automatic
Add this snippet to your project's `AGENTS.md` / `CLAUDE.md` or global `GEMINI.md` so AI sessions run Anchor automatically:
```markdown
## Anchor
In repositories containing `GLOSSARY.md`, `docs/adr/`, or `.anchor/invariants.md`:
1. Before editing files, call Anchor's `get_context` MCP tool with the target file paths.
2. Before finishing, call Anchor's `check_drift` MCP tool with the changed files and fix any reported issues.
```

## 1–2 Week MVP Scope

1. **Markdown Indexer** (`src/indexer.ts`): Parse `GLOSSARY.md`, `docs/adr/*.md`, and `.anchor/invariants.md` (with optional `paths:` / `scope:` glob tags) into an in-RAM index.
2. **MCP Server** (`src/server.ts` via `src/index.ts`): Expose `get_context` and `check_drift` tools over stdio.
3. **Agent Skill** (`skills/anchor/SKILL.md`): Instruct any compatible agent when to run Pre-Flight and Drift Check.
4. **CLI / `npx anchor`** (`src/cli.ts`, `src/banner.ts`): Run `anchor init` (scaffolds starter files with a pixelated anchor banner) and `anchor check` (runs Drift Check locally or in CI).
