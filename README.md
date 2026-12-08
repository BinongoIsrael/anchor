<p align="center">
  <img src="assets/anchor-pixel.svg" alt="Anchor" width="112" height="112" />
</p>

# ⚓ Anchor — Context & Drift Guardrail Engine for AI Coding Agents

[![TypeScript](https://img.shields.io/badge/TypeScript-7.0-3178C6?style=flat&logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![Node.js](https://img.shields.io/badge/Node.js-%3E%3D20-339933?style=flat&logo=node.js&logoColor=white)](https://nodejs.org/)
[![MCP SDK](https://img.shields.io/badge/MCP-SDK_1.32-111111?style=flat&logo=modelcontextprotocol&logoColor=white)](https://modelcontextprotocol.io/)
[![Zod](https://img.shields.io/badge/Zod-4.6-3E67B1?style=flat&logo=zod&logoColor=white)](https://zod.dev/)
[![Vitest](https://img.shields.io/badge/Vitest-5.1-6E9F18?style=flat&logo=vitest&logoColor=white)](https://vitest.dev/)
[![GitHub Actions](https://img.shields.io/badge/CI-GitHub_Actions-2088FF?style=flat&logo=githubactions&logoColor=white)](https://github.com/portside-tools/anchor/actions)
[![Agent-Agnostic](https://img.shields.io/badge/Agents-Antigravity_%7C_Claude_%7C_Cursor-6C47FF?style=flat)](https://modelcontextprotocol.io/)

An agent-agnostic **MCP Server, CLI, and Skill bundle** that prevents **context and decision drift** across AI-assisted coding sessions.

Powered by a zero-dependency **Markdown indexer** and deterministic **Drift Check** engine, Anchor turns your repository's plain-text `GLOSSARY.md`, `docs/adr/*.md`, and `.anchor/invariants.md` into scoped **Pre-Flight** context and automated enforcement across **Antigravity**, **Claude Code**, **Cursor**, and CI.

---

## 🎯 Why It Exists

AI coding agents forget project conventions, invent conflicting domain terms, and violate architectural decisions between sessions. Instead of re-explaining your rules or bloating prompts with every doc in your repo, Anchor indexes your repo's plain Markdown files and enforces a two-step **Pre-Flight + Drift Check** loop.

## 🧩 Core Design

- **Single Source of Truth**: Plain Markdown in your repo (`GLOSSARY.md`, `docs/adr/*.md`, `.anchor/invariants.md`)—git-friendly and human-editable.
- **Three Core Building Blocks**:
  1. **Term** (`GLOSSARY.md`) — what things are called (and what synonyms to avoid).
  2. **Decision** (`docs/adr/*.md`) — why a hard-to-reverse choice was made.
  3. **Invariant** (`.anchor/invariants.md`) — a checkable rule stating what must always or never be true.
- **Active Two-Step Loop** (driven by `SKILL.md` + MCP):
  1. **Pre-Flight**: Before editing files, the agent calls `get_context(paths)` to pull only the Terms, Decisions, and Invariants relevant to those paths.
  2. **Drift Check**: Before finishing, the agent calls `check_drift(files)` to surface any violated Invariants or avoided Terms.

## 🚀 Setup

### 1. Run via `npx` or Build & Link Locally
```bash
npx @saksia/anchor init
npx @saksia/anchor discover
npx @saksia/anchor check
npx @saksia/anchor check --json
npx @saksia/anchor check --sarif
```
Or from source:
```bash
npm install
npm run build
npm link
anchor init
anchor discover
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

## 🗺️ Architecture & Roadmap

1. **Markdown Indexer** (`src/indexer.ts`): Parses `GLOSSARY.md`, `docs/adr/*.md`, and `.anchor/invariants.md` (with optional `paths:` / `scope:` glob tags) into an in-RAM index.
2. **Drift Engine** (`src/drift.ts`): Deterministic regex and camelCase-aware token checks reporting every unsuppressed violation per file, with `anchor-ignore`, `anchor-ignore-next-line`, and `anchor-ignore-file` (for `require` rules) Suppressions plus binary/path safety.
3. **MCP Server** (`src/server.ts` via `src/index.ts`): Exposes `get_context`, `check_drift`, and `discover_signals` tools over stdio.
4. **CLI & Agent Skill** (`src/cli.ts`, `src/banner.ts`, `skills/anchor/SKILL.md`): Runs `anchor init`, `anchor discover`, and `anchor check` (supporting `--json` and `--sarif` 2.1.0 output) locally or in CI.
5. **v0.2 Tracked Issues**: Git-aware `--staged`/`--diff` (#1), `GLOSSARY-MAP.md` multi-context (#2), `severity` + inline `anchor-ignore` Suppressions (#3), Decision lifecycle & stale-path warnings (#4), and GitHub Actions CI + npm/npx release (#5).
