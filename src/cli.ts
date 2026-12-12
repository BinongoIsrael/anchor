import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import {
  discoverRepoSignals,
  formatDiscoveryReport,
  STARTER_GLOSSARY,
  STARTER_INVARIANTS,
} from './discover.js';
import { checkDrift, checkStaleScopes, discoverRepoFiles, isAnchorDefinitionFile } from './drift.js';
import { getGitChangedFiles, type CheckMode } from './git.js';
import { loadAnchor } from './indexer.js';
import type { DiscoverOptions, DiscoveryReport, DriftIssue } from './types.js';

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

export interface ParsedInitArgs {
  rootDir?: string;
}

/**
 * Parse CLI arguments for `anchor init`.
 */
export function parseInitArgs(args: string[]): ParsedInitArgs {
  let rootDir: string | undefined;

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--dir') {
      const next = args[i + 1];
      if (!next || next.startsWith('-')) {
        throw new Error('Missing value for --dir.');
      }
      rootDir = next;
      i += 1;
    } else if (arg.startsWith('--dir=')) {
      const raw = arg.slice('--dir='.length).trim();
      if (!raw) {
        throw new Error('Missing value for --dir.');
      }
      rootDir = raw;
    } else {
      throw new Error(`Unknown init option: ${arg}`);
    }
  }

  return { rootDir };
}

export interface CheckOptions {
  mode?: CheckMode;
  baseRef?: string;
}

export type CheckOutputFormat = 'text' | 'json' | 'sarif';

export interface ParsedCheckArgs {
  rootDir?: string;
  strict: boolean;
  mode: CheckMode;
  baseRef?: string;
  format: CheckOutputFormat;
  files: string[];
}

/**
 * Parse CLI arguments for `anchor check`.
 */
export function parseCheckArgs(args: string[], rootDir = process.cwd()): ParsedCheckArgs {
  let targetRootDir: string | undefined;
  let strict = false;
  let mode: CheckMode = 'all';
  let baseRef: string | undefined;
  let format: CheckOutputFormat = 'text';
  const files: string[] = [];

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--dir') {
      const next = args[i + 1];
      if (!next || next.startsWith('-')) {
        throw new Error('Missing value for --dir.');
      }
      targetRootDir = next;
      i += 1;
    } else if (arg.startsWith('--dir=')) {
      const raw = arg.slice('--dir='.length).trim();
      if (!raw) {
        throw new Error('Missing value for --dir.');
      }
      targetRootDir = raw;
    } else if (arg === '--strict') {
      strict = true;
    } else if (arg === '--json') {
      format = 'json';
    } else if (arg === '--sarif') {
      format = 'sarif';
    } else if (arg === '--staged') {
      mode = 'staged';
    } else if (arg === '--diff') {
      mode = 'diff';
      const next = args[i + 1];
      const effectiveRoot = targetRootDir ?? rootDir;
      if (
        next &&
        !next.startsWith('-') &&
        !existsSync(next) &&
        !existsSync(resolve(effectiveRoot, next))
      ) {
        baseRef = next;
        i += 1;
      }
    } else if (arg.startsWith('--diff=')) {
      mode = 'diff';
      baseRef = arg.slice('--diff='.length) || undefined;
    } else if (arg === '--') {
      files.push(...args.slice(i + 1));
      break;
    } else if (arg.startsWith('-')) {
      throw new Error(`Unknown check option: ${arg}`);
    } else {
      files.push(arg);
    }
  }

  return { rootDir: targetRootDir, strict, mode, baseRef, format, files };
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
    if (!changed.some((file) => isAnchorDefinitionFile(file))) {
      return checkDrift(rootDir, index, changed);
    }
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

/**
 * Format drift issues as JSON.
 */
export function formatIssuesJson(issues: DriftIssue[]): string {
  return JSON.stringify({ issueCount: issues.length, issues }, null, 2);
}

/**
 * Format drift issues as SARIF 2.1.0 for code scanning integrations.
 */
export function formatIssuesSarif(issues: DriftIssue[]): string {
  const seenRules = new Set<string>();
  const rules: Array<{ id: string; shortDescription: { text: string } }> = [];

  for (const issue of issues) {
    if (!seenRules.has(issue.rule)) {
      seenRules.add(issue.rule);
      rules.push({
        id: issue.rule,
        shortDescription: { text: issue.rule },
      });
    }
  }

  const results = issues.map((issue) => ({
    ruleId: issue.rule,
    level: issue.severity === 'warn' ? 'warning' : 'error',
    message: { text: issue.message },
    locations: [
      {
        physicalLocation: {
          artifactLocation: { uri: issue.file },
          ...(issue.line !== undefined ? { region: { startLine: issue.line } } : {}),
        },
      },
    ],
    properties: {
      kind: issue.kind,
      source: issue.source,
    },
  }));

  return JSON.stringify(
    {
      $schema: 'https://json.schemastore.org/sarif-2.1.0.json',
      version: '2.1.0',
      runs: [
        {
          tool: {
            driver: {
              name: 'anchor',
              rules,
            },
          },
          results,
        },
      ],
    },
    null,
    2,
  );
}

export interface ParsedDiscoverArgs {
  rootDir?: string;
  format: 'text' | 'json';
  maxFiles?: number;
}

/**
 * Parse CLI arguments for `anchor discover`.
 */
export function parseDiscoverArgs(args: string[]): ParsedDiscoverArgs {
  let rootDir: string | undefined;
  let format: 'text' | 'json' = 'text';
  let maxFiles: number | undefined;

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--dir') {
      const next = args[i + 1];
      if (!next || next.startsWith('-')) {
        throw new Error('Missing value for --dir.');
      }
      rootDir = next;
      i += 1;
    } else if (arg.startsWith('--dir=')) {
      const raw = arg.slice('--dir='.length).trim();
      if (!raw) {
        throw new Error('Missing value for --dir.');
      }
      rootDir = raw;
    } else if (arg === '--json') {
      format = 'json';
    } else if (arg === '--max-files') {
      const next = args[i + 1];
      if (!next) {
        throw new Error('Missing value for --max-files (expected a positive integer).');
      }
      const parsed = Number.parseInt(next, 10);
      if (!Number.isFinite(parsed) || parsed <= 0 || String(parsed) !== next.trim()) {
        throw new Error(`Invalid --max-files value "${next}" (expected a positive integer).`);
      }
      maxFiles = parsed;
      i += 1;
    } else if (arg.startsWith('--max-files=')) {
      const raw = arg.slice('--max-files='.length).trim();
      const parsed = Number.parseInt(raw, 10);
      if (!Number.isFinite(parsed) || parsed <= 0 || String(parsed) !== raw) {
        throw new Error(`Invalid --max-files value "${raw}" (expected a positive integer).`);
      }
      maxFiles = parsed;
    } else {
      throw new Error(`Unknown discover option: ${arg}`);
    }
  }

  return { rootDir, format, maxFiles };
}

/**
 * Run repository discovery to suggest Terms, Decisions, and Invariants.
 */
export async function runDiscover(
  rootDir: string,
  options: DiscoverOptions = {},
): Promise<DiscoveryReport> {
  return discoverRepoSignals(rootDir, options);
}

export { formatDiscoveryReport };
