# Changelog

All notable changes to this project will be documented in this file.

## [0.3.1] - 2026-12-12

### Features

- implement v0.3.1 issues (#10-#16) (#18)

### Bug Fixes

- **changelog:** replace avoided term 'memory' in CHANGELOG.md (#7)
- apply 0.3.x fixes, backfill changelog, and use CHANGELOG.md in release workflow

### Performance Optimizations

- **mcp:** return compact minified JSON responses (#9)

## [0.3.0] - 2026-12-08

### Features

- **Repository Signal Discovery (`discover_signals` & `anchor discover`)**:
  - Added the `discover_signals` MCP tool and `anchor discover [--dir <path>] [--json] [--max-files N]` CLI command to scan up to `maxFiles` (default `200`) source files for naming collisions, invariant candidates, and architectural decision prompts.
  - Added `bootstrapHint` guidance in `get_context` when a repository's Anchor setup is missing or incomplete.
- **Machine-Readable Check Formats & CLI Flags**:
  - Added `--json` and `--sarif` (SARIF 2.1.0) output formatters to `anchor check`.
  - Added `--dir <path>` / `--dir=<path>` support across `anchor init`, `anchor discover`, and `anchor check`, plus `--version` / `-v` to print the package version.
- **Multi-Line Drift Reporting & File-Level Suppression**:
  - Updated the Drift Check engine (`src/drift.ts`) to report every unsuppressed violation per file rather than stopping at the first match.
  - Added `anchor-ignore-file` suppression support for `require` invariant rules alongside existing inline `anchor-ignore` and `anchor-ignore-next-line` directives.
- **Release Automation**:
  - Added a tag-triggered GitHub Actions release workflow (`.github/workflows/release.yml`) that publishes to npm and creates GitHub Releases using notes extracted from `CHANGELOG.md`.

### Bug Fixes

- Fixed `anchor check --diff` argument parsing so file paths passed after `--diff` are not misread as a git `baseRef`, and improved `check_drift` / CLI path resolution.

## [0.2.0] - 2026-12-08

### Features

- **Multi-Context `GLOSSARY-MAP.md` Support (Closes #2)**:
  - Added folder-scoped glossary mapping and precedence resolution in `src/indexer.ts` and `src/drift.ts` so monorepos and multi-domain repositories can enforce context-specific terminology.
- **Git-Aware Drift Check Modes (Closes #1)**:
  - Added `--staged` and `--diff[=<ref>]` modes to `anchor check`, and `mode` (`"all"` | `"staged"` | `"diff"`) plus `baseRef` parameters to the `check_drift` MCP tool.
- **Decision Lifecycle & Stale-Scope Warnings (Closes #4)**:
  - Filtered retired/superseded Decisions out of `get_context` Pre-Flight responses and added stale-path warnings when `paths:` globs in `.anchor/invariants.md` match no files in the repository.
- **Severity Levels & Inline Suppression (Closes #3)**:
  - Added `warn` / `error` severity support on Invariants, a `--strict` CLI flag to fail on warnings as well as errors, and inline `anchor-ignore` / `anchor-ignore-next-line` suppression comments.
- **CI & Package Publishing (Closes #5)**:
  - Added GitHub Actions CI (`.github/workflows/ci.yml`), `LICENSE`, and `@saksia/anchor` npm/npx packaging metadata under `portside-tools`.

### Bug Fixes

- Hardened git ref validation against option/ref injection, enforced `realpathSync` path confinement within the repository root, added a ReDoS guard (`MAX_REGEX_LENGTH = 500`) and 1 MiB file size cap (`MAX_FILE_SIZE_BYTES`), expanded ignored directories, and tightened CLI/MCP error handling.
- Restored clean UTF-8 encoding in `README.md` and `package.json`.

## [0.1.0] - 2026-12-07

### Features

- **Zero-Dependency Markdown Indexer (`src/indexer.ts`)**:
  - Parses `GLOSSARY.md` (Terms and `_Avoid_` synonyms), `docs/adr/*.md` (Decisions), and `.anchor/invariants.md` (Invariants with optional `paths:` / `scope:` glob tags) into an in-process index.
- **Deterministic Drift Check Engine (`src/drift.ts`)**:
  - Checks target or repository files against active Invariants and avoided Glossary terms with camelCase-aware token matching (`splitIdentifierWords`) and binary/lockfile exclusions.
- **Stdio MCP Server, CLI & Agent Skill**:
  - Exposed `get_context` and `check_drift` over stdio MCP (`src/server.ts`) and `anchor init`, `anchor check`, and `anchor mcp` on the CLI (`src/cli.ts`, `src/index.ts`).
  - Added a pixelated Anchor ASCII banner (`src/banner.ts`) on `anchor init` and the `skills/anchor/SKILL.md` agent skill definition.

### Bug Fixes

- Hardened Markdown parsers, binary/path safety checks, MCP `isError` responses, camelCase-aware token matching, and unit test coverage across `tests/indexer.test.ts`, `tests/drift.test.ts`, and `tests/cli.test.ts`.

[0.3.1]: https://github.com/portside-tools/anchor/compare/v0.3.0...v0.3.1
