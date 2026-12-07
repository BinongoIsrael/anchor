import { existsSync } from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { matchesGlob, toPosix } from './indexer.js';
import type { AnchorIndex, DriftIssue } from './types.js';

const IGNORED_DIRS = new Set(['node_modules', 'dist', '.git', '.anchor']);
const IGNORED_FILES = new Set(['package-lock.json', 'pnpm-lock.yaml', 'yarn.lock', 'bun.lockb']);
const SKIP_GLOSSARY_CHECK_PATTERNS = [
  'GLOSSARY.md',
  '**/GLOSSARY.md',
  'docs/adr/**',
  '.anchor/**',
  'tests/**',
  'test/**',
  '**/*.test.*',
  '**/*.spec.*',
];

function escapeRegex(literal: string): string {
  return literal.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function tokenizeLine(line: string): Set<string> {
  const tokens = new Set<string>();
  const rawWords = line.split(/[^a-zA-Z0-9]+/).filter(Boolean);
  for (const word of rawWords) {
    tokens.add(word.toLowerCase());
    const parts = word.replace(/([a-z0-9])([A-Z])/g, '$1 $2').split(' ');
    for (const part of parts) {
      if (part) tokens.add(part.toLowerCase());
    }
  }
  return tokens;
}

function lineContainsAvoidedTerm(line: string, avoided: string): boolean {
  const trimmed = avoided.trim();
  if (!trimmed) return false;
  if (/\s/.test(trimmed)) {
    const phrase = trimmed.split(/\s+/).map(escapeRegex).join('\\s+');
    return new RegExp(`\\b${phrase}\\b`, 'i').test(line);
  }
  return tokenizeLine(line).has(trimmed.toLowerCase());
}

function compilePattern(raw: string): RegExp {
  const regexLiteral = raw.match(/^\/(.+)\/([gimsuy]*)$/);
  if (regexLiteral) {
    const flags = regexLiteral[2].replace(/[gy]/g, '');
    return new RegExp(regexLiteral[1], flags);
  }
  return new RegExp(escapeRegex(raw));
}

function findLineNumber(lines: string[], pattern: RegExp): number | undefined {
  for (let i = 0; i < lines.length; i++) {
    if (pattern.test(lines[i])) return i + 1;
  }
  return undefined;
}

/**
 * Recursively list repository files, ignoring build/dependency directories.
 */
export async function discoverRepoFiles(rootDir: string, currentDir = rootDir): Promise<string[]> {
  if (!existsSync(currentDir)) return [];
  const entries = await readdir(currentDir, { withFileTypes: true });
  const files: string[] = [];

  for (const entry of entries) {
    if (IGNORED_DIRS.has(entry.name) || IGNORED_FILES.has(entry.name)) continue;
    const full = join(currentDir, entry.name);
    if (entry.isDirectory()) {
      files.push(...(await discoverRepoFiles(rootDir, full)));
    } else if (entry.isFile()) {
      files.push(toPosix(relative(rootDir, full)));
    }
  }

  return files.sort();
}

/**
 * Check target files against active Invariants and Glossary _Avoid_ terms.
 */
export async function checkDrift(
  rootDir: string,
  index: AnchorIndex,
  targetFiles: string[],
): Promise<DriftIssue[]> {
  const issues: DriftIssue[] = [];

  for (const rawFile of targetFiles) {
    const file = toPosix(rawFile).replace(/^\.\//, '');
    const fullPath = join(rootDir, file);
    if (!existsSync(fullPath)) continue;

    const content = await readFile(fullPath, 'utf8');
    const lines = content.split(/\r?\n/);

    for (const inv of index.invariants) {
      if (!inv.paths.some((pat) => matchesGlob(file, pat))) continue;

      for (const rawForbid of inv.forbid) {
        const pattern = compilePattern(rawForbid);
        const line = findLineNumber(lines, pattern);
        if (line !== undefined) {
          issues.push({
            kind: 'forbidden-pattern',
            file,
            line,
            rule: inv.name,
            message: `Matched forbidden pattern "${rawForbid}". ${inv.reason}`.trim(),
            source: inv.source,
          });
        }
      }

      for (const rawRequire of inv.require) {
        const pattern = compilePattern(rawRequire);
        if (!pattern.test(content)) {
          issues.push({
            kind: 'missing-required-pattern',
            file,
            rule: inv.name,
            message: `Missing required pattern "${rawRequire}". ${inv.reason}`.trim(),
            source: inv.source,
          });
        }
      }
    }

    const skipGlossary = SKIP_GLOSSARY_CHECK_PATTERNS.some((pat) => matchesGlob(file, pat));
    if (skipGlossary) continue;

    for (const term of index.terms) {
      if (!term.paths.some((pat) => matchesGlob(file, pat))) continue;

      for (const avoided of term.avoid) {
        const lineIndex = lines.findIndex((l) => lineContainsAvoidedTerm(l, avoided));
        if (lineIndex !== -1) {
          issues.push({
            kind: 'avoided-term',
            file,
            line: lineIndex + 1,
            rule: term.name,
            message: `Avoided term "${avoided}" found; use "${term.name}" instead.`,
            source: term.source,
          });
        }
      }
    }
  }

  return issues;
}
