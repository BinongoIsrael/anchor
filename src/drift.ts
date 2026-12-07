import { existsSync } from 'node:fs';
import { readdir, readFile, stat } from 'node:fs/promises';
import { extname, isAbsolute, join, relative, resolve } from 'node:path';
import { matchesGlob, normalizeRelPath, toPosix } from './indexer.js';
import type { AnchorIndex, DriftIssue } from './types.js';

const IGNORED_DIRS = new Set(['node_modules', 'dist', '.git', '.anchor']);
const IGNORED_FILES = new Set(['package-lock.json', 'pnpm-lock.yaml', 'yarn.lock', 'bun.lockb']);
const BINARY_EXTENSIONS = new Set([
  '.png', '.jpg', '.jpeg', '.gif', '.webp', '.ico', '.pdf', '.zip', '.gz',
  '.tar', '.woff', '.woff2', '.ttf', '.eot', '.mp3', '.mp4', '.exe', '.dll', '.so',
]);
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
    const splitAcronyms = word.replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2');
    const parts = splitAcronyms.replace(/([a-z0-9])([A-Z])/g, '$1 $2').split(' ');
    for (const part of parts) {
      if (part) tokens.add(part.toLowerCase());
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

function lineContainsCompiledTerm(line: string, entry: CompiledAvoidedTerm): boolean {
  if (entry.singleToken) {
    return tokenizeLine(line).has(entry.singleToken);
  }
  if (entry.phraseRegex && entry.phraseRegex.test(line)) {
    return true;
  }
  if (entry.joinedCompact) {
    return tokenizeLine(line).has(entry.joinedCompact);
  }
  return false;
}

function compilePattern(raw: string, ruleName: string): RegExp {
  const regexLiteral = raw.match(/^\/(.+)\/([dgimsuvy]*)$/);
  if (regexLiteral) {
    try {
      const flags = regexLiteral[2].replace(/[gy]/g, '');
      return new RegExp(regexLiteral[1], flags);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      throw new Error(`Invalid regex "${raw}" in invariant "${ruleName}": ${msg}`);
    }
  }
  return new RegExp(escapeRegex(raw));
}

function findLineNumber(lines: string[], pattern: RegExp): number | undefined {
  for (let i = 0; i < lines.length; i++) {
    if (pattern.test(lines[i])) return i + 1;
  }
  return undefined;
}

function resolveInsideRoot(rootDir: string, rawFile: string): { fullPath: string; relPath: string } | null {
  const resolvedRoot = resolve(rootDir);
  const fullPath = isAbsolute(rawFile) ? resolve(rawFile) : resolve(resolvedRoot, rawFile);
  const rel = relative(resolvedRoot, fullPath);
  if (!rel || rel.startsWith('..') || isAbsolute(rel)) {
    return null;
  }
  return { fullPath, relPath: normalizeRelPath(rel) };
}

function isBinaryBuffer(buf: Buffer): boolean {
  const limit = Math.min(buf.length, 8192);
  for (let i = 0; i < limit; i++) {
    if (buf[i] === 0) return true;
  }
  return false;
}

/**
 * Recursively list repository files, ignoring build, dependency, and binary files.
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
    } else if (entry.isFile() && !BINARY_EXTENSIONS.has(extname(entry.name).toLowerCase())) {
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

  const compiledInvariants = index.invariants.map((inv) => ({
    inv,
    forbid: inv.forbid.map((raw) => ({ raw, regex: compilePattern(raw, inv.name) })),
    require: inv.require.map((raw) => ({ raw, regex: compilePattern(raw, inv.name) })),
  }));

  const compiledTerms: CompiledAvoidedTerm[] = [];
  for (const term of index.terms) {
    for (const avoided of term.avoid) {
      const compiled = compileAvoidedTerm(avoided, term.name, term.source, term.paths);
      if (compiled) compiledTerms.push(compiled);
    }
  }

  for (const rawFile of targetFiles) {
    const resolved = resolveInsideRoot(rootDir, rawFile);
    if (!resolved || !existsSync(resolved.fullPath)) continue;

    const info = await stat(resolved.fullPath);
    if (!info.isFile()) continue;
    if (BINARY_EXTENSIONS.has(extname(resolved.fullPath).toLowerCase())) continue;

    const rawBuf = await readFile(resolved.fullPath);
    if (isBinaryBuffer(rawBuf)) continue;

    const file = resolved.relPath;
    const content = rawBuf.toString('utf8');
    const lines = content.split(/\r?\n/);

    for (const { inv, forbid, require } of compiledInvariants) {
      if (!inv.paths.some((pat) => matchesGlob(file, pat))) continue;

      for (const { raw, regex } of forbid) {
        const line = findLineNumber(lines, regex);
        if (line !== undefined) {
          issues.push({
            kind: 'forbidden-pattern',
            file,
            line,
            rule: inv.name,
            message: `Matched forbidden pattern "${raw}". ${inv.reason}`.trim(),
            source: inv.source,
          });
        }
      }

      for (const { raw, regex } of require) {
        if (!regex.test(content)) {
          issues.push({
            kind: 'missing-required-pattern',
            file,
            rule: inv.name,
            message: `Missing required pattern "${raw}". ${inv.reason}`.trim(),
            source: inv.source,
          });
        }
      }
    }

    if (SKIP_GLOSSARY_CHECK_PATTERNS.some((pat) => matchesGlob(file, pat))) continue;

    for (const entry of compiledTerms) {
      if (!entry.paths.some((pat) => matchesGlob(file, pat))) continue;
      const lineIndex = lines.findIndex((l) => lineContainsCompiledTerm(l, entry));
      if (lineIndex !== -1) {
        issues.push({
          kind: 'avoided-term',
          file,
          line: lineIndex + 1,
          rule: entry.termName,
          message: `Avoided term "${entry.avoided}" found; use "${entry.termName}" instead.`,
          source: entry.source,
        });
      }
    }
  }

  return issues;
}
