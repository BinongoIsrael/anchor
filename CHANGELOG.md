# Changelog

All notable changes to this project will be documented in this file.

## [0.3.0] - 2026-12-08

### Features

- **v0.3:** expose discover_signals MCP tool, JSON/SARIF check formats, multi-line drift reporting, and anchor-ignore-file

## [0.2.0] - 2026-12-08

### Features

- **indexer:** support multi-context GLOSSARY-MAP.md with folder scoping and precedence (Closes #2)
- **cli,mcp:** add git-aware --staged and --diff modes for Drift Check (Closes #1)
- **indexer,drift:** filter retired Decisions in Pre-Flight and warn on stale paths globs (Closes #4)
- **drift:** add severity (warn/error), --strict flag, and inline anchor-ignore Suppression (Closes #3)

### Bug Fixes

- harden workflows, git ref validation, path confinement, ReDoS guard, and CLI/server checks
- restore clean UTF-8 encoding in README and package.json

## [0.1.0] - 2026-12-07

### Features

- display pixelated anchor banner on CLI init
- add MCP server and CLI (init, check, mcp)
- add drift checker for invariants and avoided glossary terms
- add Markdown indexer for glossary, ADRs, and invariants
- add anchor agent skill definition

### Bug Fixes

- harden parsers, binary/path safety, MCP error handling, and test coverage
- use camelCase-aware token matching and dogfood Anchor invariants
