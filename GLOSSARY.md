---
paths: src/**
---
# Anchor

Anchor keeps AI coding agents aligned with a repository's domain language, architectural decisions, and code invariants across sessions.

## Language

**Anchor**:
The authoritative set of Terms, Decisions, and Invariants governing a repository.
_Avoid_: Brain, memory, context store

**Term**:
A canonical word and its definition in a repository's glossary, paired with any synonyms to avoid.
_Avoid_: Concept, vocabulary item, keyword

**Decision**:
A recorded architectural or product choice explaining why a hard-to-reverse option was selected over alternatives.
_Avoid_: Note, rationale, memo

**Invariant**:
A short, verifiable rule stating what must always or never be true in a repository's codebase.
_Avoid_: Guideline, preference, best practice

**Pre-Flight**:
The step before editing files where relevant Terms, Decisions, and Invariants are surfaced for the target paths.
_Avoid_: Warmup, context dump

**Drift Check**:
The step before completing a task that evaluates changed files against active Terms, Decisions, and Invariants to flag contradictions.
_Avoid_: Lint, audit, review

**Suppression**:
An inline `anchor-ignore` comment directive that intentionally exempts a single line from a Drift Check rule.
_Avoid_: Bypass, override, exception comment
