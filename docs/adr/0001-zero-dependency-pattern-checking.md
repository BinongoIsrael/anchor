---
status: Accepted
paths: src/drift.ts
---
# Zero-Dependency Pattern Checking Over AST Parsing

## Decision

Anchor's Drift Check uses deterministic regex and identifier-token matching on plain text files rather than language-specific AST parsers (such as Tree-sitter or TypeScript Compiler API).

## Considered Options

- **Tree-sitter / language-specific AST parsers**: Higher syntactic precision (e.g., distinguishing comments from code), but adds native/WASM dependencies, slows startup, and limits Anchor to explicitly supported languages.
- **Zero-dependency regex + camelCase token matching (chosen)**: Keeps `npx` startup instant, works identically across TypeScript, Python, Luau, Go, and Markdown, and stays easy to reason about. False positives on legitimate one-off lines are handled via explicit inline Suppressions (`anchor-ignore`).
