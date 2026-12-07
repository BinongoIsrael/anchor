import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { checkDrift, checkStaleScopes, discoverRepoFiles } from './drift.js';
import { getGitChangedFiles, type CheckMode } from './git.js';
import { loadAnchor } from './indexer.js';
import type { DriftIssue } from './types.js';

const STARTER_GLOSSARY = `# Project Glossary

Canonical domain terms for this repository.

## Language

**ExampleTerm**:
Replace this with your first domain term.
_Avoid_: SynonymA, SynonymB
`;

const STARTER_INVARIANTS = `# Invariants

## No console.log in source files
- **paths**: \`src/**/*.ts\`
- **forbid**: \`/console\\.log\\(/\`
- **reason**: Use a structured logger or explicit stderr output instead of console.log.
`;

/**
 * Scaffold starter Anchor files without overwriting existing ones.
 */
export async function initRepo(rootDir: string): Promise<string[]> {
  const created: string[] = [];

  const glossaryPath = join(rootDir, 'GLOSSARY.md');
  if (!existsSync(glossaryPath)) {
    await writeFile(glossaryPath, STARTER_GLOSSARY, 'utf8');
    created.push('GLOSSARY.md');
  }

  const adrDir = join(rootDir, 'docs', 'adr');
  if (!existsSync(adrDir)) {
    await mkdir(adrDir, { recursive: true });
    created.push('docs/adr/');
  }

  const anchorDir = join(rootDir, '.anchor');
  await mkdir(anchorDir, { recursive: true });

  const invariantsPath = join(anchorDir, 'invariants.md');
  if (!existsSync(invariantsPath)) {
    await writeFile(invariantsPath, STARTER_INVARIANTS, 'utf8');
    created.push('.anchor/invariants.md');
  }

  return created;
}

export interface CheckOptions {
  mode?: CheckMode;
  baseRef?: string;
}

export interface ParsedCheckArgs {
  strict: boolean;
  mode: CheckMode;
  baseRef?: string;
  files: string[];
}

/**
 * Parse CLI arguments for `anchor check`.
 */
export function parseCheckArgs(args: string[]): ParsedCheckArgs {
  let strict = false;
  let mode: CheckMode = 'all';
  let baseRef: string | undefined;
  const files: string[] = [];

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--strict') {
      strict = true;
    } else if (arg === '--staged') {
      mode = 'staged';
    } else if (arg === '--diff') {
      mode = 'diff';
      const next = args[i + 1];
      if (next && !next.startsWith('-')) {
        baseRef = next;
        i += 1;
      }
    } else if (arg.startsWith('--diff=')) {
      mode = 'diff';
      baseRef = arg.slice('--diff='.length) || undefined;
    } else {
      files.push(arg);
    }
  }

  return { strict, mode, baseRef, files };
}

/**
 * Run a drift check against specific files, git-changed files, or the whole repository.
 */
export async function runCheck(
  rootDir: string,
  files: string[],
  options: CheckOptions = {},
): Promise<DriftIssue[]> {
  const index = await loadAnchor(rootDir);
  if (files.length > 0) {
    return checkDrift(rootDir, index, files);
  }

  const mode = options.mode ?? 'all';
  if (mode === 'staged' || mode === 'diff') {
    const changed = await getGitChangedFiles(rootDir, mode, options.baseRef);
    if (changed.length === 0) return [];
    return checkDrift(rootDir, index, changed);
  }

  const repoFiles = await discoverRepoFiles(rootDir);
  const driftIssues = await checkDrift(rootDir, index, repoFiles);
  const staleIssues = checkStaleScopes(index, repoFiles);
  return [...driftIssues, ...staleIssues];
}

/**
 * Determine whether Drift Check should exit with a non-zero status code.
 */
export function shouldFailCheck(issues: DriftIssue[], strict = false): boolean {
  if (strict) return issues.length > 0;
  return issues.some((issue) => issue.severity === 'error');
}

/**
 * Format drift issues for terminal output.
 */
export function formatIssues(issues: DriftIssue[]): string {
  if (issues.length === 0) {
    return 'Anchor check passed: 0 drift issues found.';
  }

  return issues
    .map((issue) => {
      const level = issue.severity === 'warn' ? 'WARN' : 'ERROR';
      const loc = issue.line ? `${issue.file}:${issue.line}` : issue.file;
      return `[${level}][${issue.kind}] ${loc} (${issue.rule}) - ${issue.message}`;
    })
    .join('\n');
}
