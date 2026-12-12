import { existsSync, realpathSync } from 'node:fs';
import { readdir, readFile, stat } from 'node:fs/promises';
import { extname, isAbsolute, join, relative, resolve } from 'node:path';
import { isRetiredDecision, matchesGlob, normalizeRelPath, resolveTermsForPaths, toPosix } from './indexer.js';
import type { AnchorIndex, DriftIssue } from './types.js';

const MAX_FILE_SIZE_BYTES = 1024 * 1024;
const MAX_REGEX_LENGTH = 500;
const IGNORED_DIRS = new Set([
  'node_modules',
  'dist',
  '.git',
  '.anchor',
  '.next',
  'build',
  'coverage',
  '.venv',
  'target',
  'vendor',
  '.turbo',
  '.expo',
]);
const IGNORED_FILES = new Set(['package-lock.json', 'pnpm-lock.yaml', 'yarn.lock', 'bun.lockb']);
const BINARY_EXTENSIONS = new Set([
  '.png', '.jpg', '.jpeg', '.gif', '.webp', '.ico', '.pdf', '.zip', '.gz',
  '.tar', '.woff', '.woff2', '.ttf', '.eot', '.mp3', '.mp4', '.exe', '.dll', '.so',
]);
export const SKIP_GLOSSARY_CHECK_PATTERNS = [
  'GLOSSARY.md',
  '**/GLOSSARY.md',
  'GLOSSARY-MAP.md',
  'docs/adr/**',
  '**/docs/adr/**',
  '.anchor/**',
  'tests/**',
  '**/tests/**',
  'test/**',
  '**/test/**',
  '__tests__/**',
  '**/__tests__/**',
  '**/*.test.*',
  '**/*.spec.*',
];

export function splitIdentifierWords(identifier: string): string[] {
  const splitAcronyms = identifier.replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2');
  const splitCamel = splitAcronyms.replace(/([a-z0-9])([A-Z])/g, '$1 $2');
  return splitCamel
    .split(/[^a-zA-Z0-9]+/)
    .map((w) => w.toLowerCase())
    .filter(Boolean);
}

function escapeRegex(literal: string): string {
  return literal.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function tokenizeLine(line: string): Set<string> {
  const tokens = new Set<string>();
  const rawWords = line.split(/[^a-zA-Z0-9]+/).filter(Boolean);
  for (const word of rawWords) {
    tokens.add(word.toLowerCase());
    for (const part of splitIdentifierWords(word)) {
      tokens.add(part);
    }
  }
  return tokens;
}

interface CompiledAvoidedTerm {
  avoided: string;
  termName: string;
  source: string;
  paths: string[];
  phraseRegex?: RegExp;
  joinedCompact?: string;
  singleToken?: string;
}

function compileAvoidedTerm(avoided: string, termName: string, source: string, paths: string[]): CompiledAvoidedTerm | null {
  const trimmed = avoided.trim();
  if (!trimmed) return null;

  if (/\s/.test(trimmed)) {
    const words = trimmed.split(/\s+/);
    const phrase = words.map(escapeRegex).join('\\s+');
    return {
      avoided: trimmed,
      termName,
      source,
      paths,
      phraseRegex: new RegExp(`\\b${phrase}\\b`, 'i'),
      joinedCompact: words.join('').toLowerCase(),
    };
  }

  return {
    avoided: trimmed,
    termName,
    source,
    paths,
    singleToken: trimmed.toLowerCase(),
  };
}

function lineContainsCompiledTerm(
  line: string,
  entry: CompiledAvoidedTerm,
  getTokens: () => Set<string>,
): boolean {
  if (entry.singleToken) {
    return getTokens().has(entry.singleToken);
  }
  if (entry.phraseRegex && entry.phraseRegex.test(line)) {
    return true;
  }
  if (entry.joinedCompact) {
    return getTokens().has(entry.joinedCompact);
  }
  return false;
}

const REGEX_META_CHARS = /[\\^$.*+?()[\]{}|]/;

const ANCHOR_DEFINITION_PATTERNS = [
  'GLOSSARY.md',
  '**/GLOSSARY.md',
  'GLOSSARY-MAP.md',
  '.anchor/invariants.md',
  'docs/adr/**',
  '**/docs/adr/**',
];

/**
 * Return true if the given repo-relative path is an Anchor definition file
 * whose changes can affect files across the entire repository.
 */
export function isAnchorDefinitionFile(filePath: string): boolean {
  const normalized = normalizeRelPath(filePath);
  return ANCHOR_DEFINITION_PATTERNS.some((pat) => matchesGlob(normalized, pat));
}

export function compilePattern(raw: string, ruleName: string): RegExp {
  const regexLiteral = raw.match(/^\/(.+)\/([dgimsuvy]*)$/);
  if (regexLiteral) {
    const source = regexLiteral[1];
    const rawFlags = regexLiteral[2];
    const isPlainMultiSegmentPath =
      rawFlags.length === 0 && source.includes('/') && !REGEX_META_CHARS.test(source);

    if (!isPlainMultiSegmentPath) {
      if (source.length > MAX_REGEX_LENGTH) {
        throw new Error(
          `Regex "${raw}" in invariant "${ruleName}" exceeds maximum length of ${MAX_REGEX_LENGTH} characters.`,
        );
      }
      if (/([+*}]\s*)[+*{]/.test(source) || /\([^()]*[+*][^()]*\)[+*{]/.test(source)) {
        throw new Error(
          `Unsafe nested-quantifier regex "${raw}" in invariant "${ruleName}" rejected to prevent catastrophic backtracking.`,
        );
      }
      try {
        const flags = rawFlags.replace(/[gy]/g, '');
        return new RegExp(source, flags);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        throw new Error(`Invalid regex "${raw}" in invariant "${ruleName}": ${msg}`);
      }
    }
  }
  return new RegExp(escapeRegex(raw));
}

function isMultilinePattern(regex: RegExp): boolean {
  return (
    regex.multiline ||
    regex.dotAll ||
    regex.source.includes('\\n') ||
    regex.source.includes('[\\s\\S]') ||
    regex.source.includes('[\\S\\s]')
  );
}

function countNewlinesBefore(content: string, index: number): number {
  let count = 0;
  for (let i = 0; i < index; i++) {
    if (content.charCodeAt(i) === 10) count++;
  }
  return count;
}

function findMultilineMatches(
  content: string,
  lines: string[],
  ruleName: string,
  regex: RegExp,
): number[] {
  if (isFileSuppressed(lines, ruleName)) return [];
  const flags = regex.flags.includes('g') ? regex.flags : `${regex.flags}g`;
  const globalRegex = new RegExp(regex.source, flags);
  const matchedLines = new Set<number>();

  for (const match of content.matchAll(globalRegex)) {
    if (match.index === undefined) continue;
    const lineIndex = countNewlinesBefore(content, match.index);
    if (!isLineSuppressed(lines, lineIndex, ruleName)) {
      matchedLines.add(lineIndex + 1);
    }
  }

  return [...matchedLines];
}

function matchesSuppressionDirective(
  line: string,
  directive: 'anchor-ignore' | 'anchor-ignore-next-line' | 'anchor-ignore-file',
  ruleName: string,
): boolean {
  const pattern =
    directive === 'anchor-ignore-next-line'
      ? /\banchor-ignore-next-line(?:\s*:\s*([^\r\n]+))?/i
      : directive === 'anchor-ignore-file'
        ? /\banchor-ignore-file(?:\s*:\s*([^\r\n]+))?/i
        : /\banchor-ignore(?!-(?:next-line|file)\b)(?:\s*:\s*([^\r\n]+))?/i;

  const match = line.match(pattern);
  if (!match) return false;
  if (!match[1]) return true;

  const cleaned = match[1]
    .replace(/\s*(?:\*\/|-->)\s*$/, '')
    .replace(/\s+(?:--|#|\/\/).*$/, '')
    .replace(/\s*\([^)]*\)/g, '')
    .trim();
  if (!cleaned) return true;

  const targets = cleaned
    .split(',')
    .map((t) => t.trim().toLowerCase())
    .filter(Boolean);
  return targets.includes(ruleName.toLowerCase());
}

function isFileSuppressed(lines: string[], ruleName: string): boolean {
  return lines.some((line) => matchesSuppressionDirective(line, 'anchor-ignore-file', ruleName));
}

function isLineSuppressed(lines: string[], lineIndex: number, ruleName: string): boolean {
  if (matchesSuppressionDirective(lines[lineIndex], 'anchor-ignore', ruleName)) {
    return true;
  }
  if (lineIndex > 0 && matchesSuppressionDirective(lines[lineIndex - 1], 'anchor-ignore-next-line', ruleName)) {
    return true;
  }
  return false;
}

function findUnsuppressedLines(
  lines: string[],
  ruleName: string,
  predicate: (line: string, lineIndex: number) => boolean,
): number[] {
  const matched: number[] = [];
  for (let i = 0; i < lines.length; i++) {
    if (predicate(lines[i], i) && !isLineSuppressed(lines, i, ruleName)) {
      matched.push(i + 1);
    }
  }
  return matched;
}

function resolveInsideRoot(rootDir: string, rawFile: string): { fullPath: string; relPath: string } | null {
  const resolvedRoot = resolve(rootDir);
  const fullPath = isAbsolute(rawFile) ? resolve(rawFile) : resolve(resolvedRoot, rawFile);
  const rel = relative(resolvedRoot, fullPath);
  if (!rel || rel.startsWith('..') || isAbsolute(rel)) {
    return null;
  }
  if (existsSync(fullPath)) {
    try {
      const realRoot = realpathSync(resolvedRoot);
      const realFull = realpathSync(fullPath);
      const realRel = relative(realRoot, realFull);
      if (!realRel || realRel.startsWith('..') || isAbsolute(realRel)) {
        return null;
      }
    } catch {
      return null;
    }
  }
  return { fullPath, relPath: normalizeRelPath(rel) };
}

export function isBinaryBuffer(buf: Buffer): boolean {
  const limit = Math.min(buf.length, 8192);
  for (let i = 0; i < limit; i++) {
    if (buf[i] === 0) return true;
  }
  return false;
}

/**
 * Recursively list repository files, ignoring build, dependency, and binary files.
 */
export async function discoverRepoFiles(rootDir: string, currentDir?: string): Promise<string[]> {
  const resolvedRoot = resolve(rootDir);
  if (!existsSync(resolvedRoot)) return [];
  const realRoot = realpathSync(resolvedRoot);
  const scanDir = currentDir ? resolve(currentDir) : realRoot;
  if (!existsSync(scanDir)) return [];
  const realScanDir = realpathSync(scanDir);

  const entries = await readdir(realScanDir, { withFileTypes: true });
  const files: string[] = [];

  for (const entry of entries) {
    if (IGNORED_DIRS.has(entry.name) || IGNORED_FILES.has(entry.name)) continue;
    const full = join(realScanDir, entry.name);
    if (entry.isDirectory()) {
      files.push(...(await discoverRepoFiles(realRoot, full)));
    } else if (entry.isFile() && !BINARY_EXTENSIONS.has(extname(entry.name).toLowerCase())) {
      files.push(toPosix(relative(realRoot, full)));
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

  const compiledInvariants = index.invariants.map((inv) => ({
    inv,
    forbid: inv.forbid.map((raw) => ({ raw, regex: compilePattern(raw, inv.name) })),
    require: inv.require.map((raw) => ({ raw, regex: compilePattern(raw, inv.name) })),
  }));

  const compiledTermsByTerm = new Map<typeof index.terms[number], CompiledAvoidedTerm[]>();
  for (const term of index.terms) {
    const entries: CompiledAvoidedTerm[] = [];
    for (const avoided of term.avoid) {
      const compiled = compileAvoidedTerm(avoided, term.name, term.source, term.paths);
      if (compiled) entries.push(compiled);
    }
    compiledTermsByTerm.set(term, entries);
  }

  for (const rawFile of targetFiles) {
    const resolved = resolveInsideRoot(rootDir, rawFile);
    if (!resolved || !existsSync(resolved.fullPath)) continue;

    const info = await stat(resolved.fullPath);
    if (!info.isFile() || info.size > MAX_FILE_SIZE_BYTES) continue;
    if (BINARY_EXTENSIONS.has(extname(resolved.fullPath).toLowerCase())) continue;

    const rawBuf = await readFile(resolved.fullPath);
    if (isBinaryBuffer(rawBuf)) continue;

    const file = resolved.relPath;
    const content = rawBuf.toString('utf8');
    const lines = content.split(/\r?\n/);

    for (const { inv, forbid, require } of compiledInvariants) {
      if (!inv.paths.some((pat) => matchesGlob(file, pat))) continue;

      for (const { raw, regex } of forbid) {
        const matchedLines = isMultilinePattern(regex)
          ? findMultilineMatches(content, lines, inv.name, regex)
          : findUnsuppressedLines(lines, inv.name, (l) => regex.test(l));
        for (const line of matchedLines) {
          issues.push({
            kind: 'forbidden-pattern',
            severity: inv.severity,
            file,
            line,
            rule: inv.name,
            message: `Matched forbidden pattern "${raw}". ${inv.reason}`.trim(),
            source: inv.source,
          });
        }
      }

      for (const { raw, regex } of require) {
        if (!isFileSuppressed(lines, inv.name) && !regex.test(content)) {
          issues.push({
            kind: 'missing-required-pattern',
            severity: inv.severity,
            file,
            rule: inv.name,
            message: `Missing required pattern "${raw}". ${inv.reason}`.trim(),
            source: inv.source,
          });
        }
      }
    }

    if (SKIP_GLOSSARY_CHECK_PATTERNS.some((pat) => matchesGlob(file, pat))) continue;

    const activeTerms = resolveTermsForPaths(index.terms, [file]);
    const lineTokensCache = new Map<number, Set<string>>();
    const getLineTokens = (lineIndex: number): Set<string> => {
      let tokens = lineTokensCache.get(lineIndex);
      if (!tokens) {
        tokens = tokenizeLine(lines[lineIndex]);
        lineTokensCache.set(lineIndex, tokens);
      }
      return tokens;
    };

    for (const term of activeTerms) {
      const entries = compiledTermsByTerm.get(term) ?? [];
      for (const entry of entries) {
        const matchedLines = findUnsuppressedLines(lines, entry.termName, (l, idx) =>
          lineContainsCompiledTerm(l, entry, () => getLineTokens(idx)),
        );
        for (const line of matchedLines) {
          issues.push({
            kind: 'avoided-term',
            severity: 'error',
            file,
            line,
            rule: entry.termName,
            message: `Avoided term "${entry.avoided}" found; use "${entry.termName}" instead.`,
            source: entry.source,
          });
        }
      }
    }
  }

  return issues;
}

/**
 * Warn when an active Decision or Invariant declares a paths glob that matches zero repo files.
 */
export function checkStaleScopes(index: AnchorIndex, repoFiles: string[]): DriftIssue[] {
  const issues: DriftIssue[] = [];
  const isUniversal = (pat: string) => {
    const norm = normalizeRelPath(pat);
    return norm === '**/*' || norm === '**';
  };

  for (const decision of index.decisions) {
    if (isRetiredDecision(decision.status)) continue;
    for (const pat of decision.paths) {
      if (isUniversal(pat)) continue;
      if (!repoFiles.some((f) => matchesGlob(f, pat))) {
        issues.push({
          kind: 'stale-scope',
          severity: 'warn',
          file: decision.source,
          rule: decision.title,
          message: `Scope pattern "${pat}" matches 0 files in the repository.`,
          source: decision.source,
        });
      }
    }
  }

  for (const inv of index.invariants) {
    for (const pat of inv.paths) {
      if (isUniversal(pat)) continue;
      if (!repoFiles.some((f) => matchesGlob(f, pat))) {
        issues.push({
          kind: 'stale-scope',
          severity: 'warn',
          file: inv.source,
          rule: inv.name,
          message: `Scope pattern "${pat}" matches 0 files in the repository.`,
          source: inv.source,
        });
      }
    }
  }

  return issues;
}
