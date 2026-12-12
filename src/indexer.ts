import { existsSync, realpathSync } from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';
import type { AnchorIndex, Decision, Invariant, Term } from './types.js';

const globRegexCache = new Map<string, RegExp>();

export function toPosix(p: string): string {
  return p.replace(/\\/g, '/');
}

export function normalizeRelPath(p: string): string {
  return toPosix(p).replace(/^\.\//, '');
}

/**
 * Match a relative file path against a simple glob pattern supporting `*`, `**`, and `?`.
 */
export function matchesGlob(filePath: string, pattern: string): boolean {
  const normalizedPath = normalizeRelPath(filePath);
  const normalizedPattern = normalizeRelPath(pattern);

  if (normalizedPattern === '**/*' || normalizedPattern === '**') {
    return true;
  }

  let compiled = globRegexCache.get(normalizedPattern);
  if (!compiled) {
    let regex = '^';
    for (let i = 0; i < normalizedPattern.length; i++) {
      const ch = normalizedPattern[i];
      if (ch === '*') {
        if (normalizedPattern[i + 1] === '*') {
          if (normalizedPattern[i + 2] === '/') {
            regex += '(?:.*/)?';
            i += 2;
          } else {
            regex += '.*';
            i += 1;
          }
        } else {
          regex += '[^/]*';
        }
      } else if (ch === '?') {
        regex += '[^/]';
      } else if ('\\^$.|+()[]{}'.includes(ch)) {
        regex += '\\' + ch;
      } else {
        regex += ch;
      }
    }
    regex += '$';
    compiled = new RegExp(regex);
    globRegexCache.set(normalizedPattern, compiled);
  }

  return compiled.test(normalizedPath);
}

function matchesAnyGlob(filePaths: string[], patterns: string[]): boolean {
  if (filePaths.length === 0) return true;
  return filePaths.some((fp) => patterns.some((pat) => matchesGlob(fp, pat)));
}

function splitBacktickList(raw: string): string[] {
  const matches = [...raw.matchAll(/`([^`]+)`/g)].map((m) => m[1].trim());
  if (matches.length > 0) return matches.filter(Boolean);
  return raw
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

function stripQuotes(val: string): string {
  const trimmed = val.trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    return trimmed.slice(1, -1).trim();
  }
  return trimmed;
}

function parseFrontmatter(content: string): { meta: Record<string, string[]>; body: string } {
  const clean = content.replace(/^\uFEFF/, '');
  const match = clean.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/);
  if (!match) return { meta: {}, body: clean };

  const meta: Record<string, string[]> = {};
  let currentKey: string | null = null;

  for (const line of match[1].split(/\r?\n/)) {
    const listItem = line.match(/^\s*-\s+(.+)$/);
    if (listItem && currentKey) {
      meta[currentKey].push(stripQuotes(listItem[1]));
      continue;
    }

    const colon = line.indexOf(':');
    if (colon === -1) {
      currentKey = null;
      continue;
    }

    const key = line.slice(0, colon).trim().toLowerCase();
    const val = line.slice(colon + 1).trim();
    if (!key) continue;

    currentKey = key;
    meta[key] = val ? splitBacktickList(val).map(stripQuotes) : [];
  }

  return { meta, body: match[2] };
}

function stripWrappingDelimiters(val: string): string {
  let current = val.trim();
  while (
    (current.startsWith('`') && current.endsWith('`') && current.length >= 2) ||
    (current.startsWith('"') && current.endsWith('"') && current.length >= 2) ||
    (current.startsWith("'") && current.endsWith("'") && current.length >= 2)
  ) {
    current = current.slice(1, -1).trim();
  }
  return current;
}

/**
 * Parse a GLOSSARY.md file into canonical Terms.
 */
export function parseGlossary(content: string, source: string, scopedPaths?: string[]): Term[] {
  const { meta, body } = parseFrontmatter(content);
  const effectivePaths = scopedPaths ?? (meta.paths?.length ? meta.paths : meta.scope?.length ? meta.scope : ['**/*']);
  const terms: Term[] = [];
  const blocks = body.split(/\r?\n(?=\*\*[^*\n]+\*\*:)/);

  for (const block of blocks) {
    const headerMatch = block.match(/^\*\*([^*\n]+)\*\*:[ \t]*(?:\r?\n)?([\s\S]*)$/);
    if (!headerMatch) continue;

    const name = headerMatch[1].trim();
    const withoutNextHeading = headerMatch[2].split(/\r?\n#{1,6}\s+/)[0].trim();
    const avoidMatch = withoutNextHeading.match(/(?:^|\r?\n)_Avoid_:\s*(.+)$/im);
    const avoid = avoidMatch
      ? avoidMatch[1]
          .split(',')
          .map(stripWrappingDelimiters)
          .filter(Boolean)
      : [];

    const definition = (avoidMatch ? withoutNextHeading.slice(0, avoidMatch.index) : withoutNextHeading)
      .replace(/\r?\n+/g, ' ')
      .trim();

    terms.push({ name, definition, avoid, paths: effectivePaths, source: toPosix(source) });
  }

  return terms;
}

/**
 * Parse an ADR Markdown file into a Decision.
 */
export function parseAdr(content: string, source: string, defaultPaths: string[] = ['**/*']): Decision {
  const { meta, body } = parseFrontmatter(content);
  const titleMatch = body.match(/^#\s+(.+)$/m);
  const id = basename(source, '.md');
  const title = titleMatch ? titleMatch[1].trim() : id;

  const statusSection = body.match(/(?:^|\r?\n)##\s+Status\s*\r?\n+([^\r\n]+)/i);
  const status = meta.status?.[0] ?? (statusSection ? statusSection[1].trim() : 'Unknown');

  const rawPaths = meta.paths?.length ? meta.paths : meta.scope?.length ? meta.scope : undefined;
  const paths = rawPaths ?? defaultPaths;

  const decisionSection = body.match(/(?:^|\r?\n)##\s+Decision\s*\r?\n+([\s\S]*?)(?=\r?\n##\s+|$)/i);
  const summarySource = decisionSection
    ? decisionSection[1]
    : body.replace(/^#\s+.+$/m, '');
  const summary = summarySource.replace(/\r?\n+/g, ' ').trim().slice(0, 280);

  return { id, title, status, summary, paths, source: toPosix(source) };
}

/**
 * Parse .anchor/invariants.md into checkable Invariants.
 */
export function parseInvariants(content: string, source: string): Invariant[] {
  const invariants: Invariant[] = [];
  const sections = content.replace(/^\uFEFF/, '').split(/\r?\n(?=##\s+)/);

  for (const section of sections) {
    const headingMatch = section.match(/^##\s+(.+)\r?\n([\s\S]*)$/);
    if (!headingMatch) continue;

    const name = headingMatch[1].trim();
    const body = headingMatch[2];
    const paths: string[] = [];
    const forbid: string[] = [];
    const require: string[] = [];
    let severity: 'error' | 'warn' = 'error';
    let reason = '';

    for (const line of body.split(/\r?\n/)) {
      const field = line.match(/^\s*[-*]\s*\*\*([a-zA-Z]+)\*\*:\s*(.+)$/);
      if (!field) continue;
      const key = field[1].toLowerCase();
      const val = field[2].trim();

      if (key === 'paths' || key === 'scope') paths.push(...splitBacktickList(val));
      else if (key === 'forbid') forbid.push(...splitBacktickList(val));
      else if (key === 'require') require.push(...splitBacktickList(val));
      else if (key === 'severity') {
        const normalized = stripQuotes(val).toLowerCase();
        if (normalized === 'warn' || normalized === 'warning') severity = 'warn';
        else if (normalized === 'error') severity = 'error';
      } else if (key === 'reason') reason = val;
    }

    if (forbid.length > 0 || require.length > 0) {
      invariants.push({
        name,
        paths: paths.length > 0 ? paths : ['**/*'],
        forbid,
        require,
        severity,
        reason,
        source: toPosix(source),
      });
    }
  }

  return invariants;
}

async function collectMarkdownFiles(dir: string): Promise<string[]> {
  if (!existsSync(dir)) return [];
  const entries = await readdir(dir, { withFileTypes: true });
  const files: string[] = [];
  for (const entry of entries) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...(await collectMarkdownFiles(full)));
    } else if (entry.isFile() && entry.name.endsWith('.md')) {
      files.push(full);
    }
  }
  return files;
}

function parseGlossaryMapLinks(content: string): string[] {
  const links: string[] = [];
  for (const match of content.matchAll(/\[[^\]]+\]\(([^)]+)\)/g)) {
    const target = normalizeRelPath(match[1].trim());
    if (target.endsWith('GLOSSARY.md') && !links.includes(target)) {
      links.push(target);
    }
  }
  return links;
}

function pathSpecificity(paths: string[]): number {
  let best = 0;
  for (const p of paths) {
    const norm = normalizeRelPath(p);
    if (norm === '**/*' || norm === '**') continue;
    const prefix = norm.split('*')[0];
    best = Math.max(best, prefix.length);
  }
  return best;
}

/**
 * Filter Terms for targetPaths, letting more-specific context scopes win on Term name collisions.
 */
export function resolveTermsForPaths(terms: Term[], targetPaths: string[]): Term[] {
  const matching = terms.filter((t) => matchesAnyGlob(targetPaths, t.paths));
  const byName = new Map<string, Term>();

  for (const term of matching) {
    const key = term.name.toLowerCase();
    const existing = byName.get(key);
    if (!existing || pathSpecificity(term.paths) > pathSpecificity(existing.paths)) {
      byName.set(key, term);
    }
  }

  return [...byName.values()];
}

function isPathInsideRoot(resolvedRoot: string, candidatePath: string): boolean {
  const rel = relative(resolvedRoot, candidatePath);
  if (!rel || rel.startsWith('..') || isAbsolute(rel)) {
    return false;
  }
  if (existsSync(candidatePath)) {
    try {
      const realRoot = realpathSync(resolvedRoot);
      const realCandidate = realpathSync(candidatePath);
      const realRel = relative(realRoot, realCandidate);
      if (!realRel || realRel.startsWith('..') || isAbsolute(realRel)) {
        return false;
      }
    } catch {
      return false;
    }
  }
  return true;
}

/**
 * Load all Terms, Decisions, and Invariants from a repository root.
 */
export async function loadAnchor(rootDir: string): Promise<AnchorIndex> {
  const resolvedRoot = resolve(rootDir);
  const terms: Term[] = [];
  const decisions: Decision[] = [];
  const invariants: Invariant[] = [];

  const glossaryPath = join(resolvedRoot, 'GLOSSARY.md');
  if (existsSync(glossaryPath)) {
    const content = await readFile(glossaryPath, 'utf8');
    terms.push(...parseGlossary(content, 'GLOSSARY.md'));
  }

  const adrFiles = await collectMarkdownFiles(join(resolvedRoot, 'docs', 'adr'));
  for (const file of adrFiles.sort()) {
    const content = await readFile(file, 'utf8');
    decisions.push(parseAdr(content, relative(resolvedRoot, file)));
  }

  const glossaryMapPath = join(resolvedRoot, 'GLOSSARY-MAP.md');
  if (existsSync(glossaryMapPath)) {
    const mapContent = await readFile(glossaryMapPath, 'utf8');
    const contextGlossaries = parseGlossaryMapLinks(mapContent);

    for (const relGlossary of contextGlossaries) {
      if (relGlossary === 'GLOSSARY.md' || isAbsolute(relGlossary)) continue;
      const fullGlossary = resolve(resolvedRoot, relGlossary);
      if (!isPathInsideRoot(resolvedRoot, fullGlossary) || !existsSync(fullGlossary)) continue;

      const safeRelGlossary = toPosix(relative(resolvedRoot, fullGlossary));
      const contextDir = normalizeRelPath(dirname(safeRelGlossary));
      const contextScope = contextDir && contextDir !== '.' ? [`${contextDir}/**`] : ['**/*'];
      const content = await readFile(fullGlossary, 'utf8');
      terms.push(...parseGlossary(content, safeRelGlossary, contextScope));

      const contextAdrDir = resolve(resolvedRoot, contextDir, 'docs', 'adr');
      if (isPathInsideRoot(resolvedRoot, contextAdrDir)) {
        const contextAdrs = await collectMarkdownFiles(contextAdrDir);
        for (const adrFile of contextAdrs.sort()) {
          const adrContent = await readFile(adrFile, 'utf8');
          decisions.push(parseAdr(adrContent, relative(resolvedRoot, adrFile), contextScope));
        }
      }
    }
  }

  const invariantsPath = join(resolvedRoot, '.anchor', 'invariants.md');
  if (existsSync(invariantsPath)) {
    const content = await readFile(invariantsPath, 'utf8');
    invariants.push(...parseInvariants(content, '.anchor/invariants.md'));
  }

  return { terms, decisions, invariants };
}

/**
 * Return true if an ADR status indicates it is no longer active.
 */
export function isRetiredDecision(status: string): boolean {
  return /^(?:deprecated|superseded)\b/i.test(status.trim());
}

/**
 * Filter an AnchorIndex to items relevant to the given file paths.
 */
export function queryAnchor(
  index: AnchorIndex,
  targetPaths: string[],
  options: { includeRetired?: boolean } = {},
): AnchorIndex {
  return {
    terms: resolveTermsForPaths(index.terms, targetPaths),
    decisions: index.decisions.filter(
      (d) =>
        (options.includeRetired || !isRetiredDecision(d.status)) &&
        matchesAnyGlob(targetPaths, d.paths),
    ),
    invariants: index.invariants.filter((i) => matchesAnyGlob(targetPaths, i.paths)),
  };
}

export interface ContextBudgetOptions {
  maxItems?: number;
  summaryOnly?: boolean;
}

export interface CompactContextResult {
  summaryOnly?: true;
  truncated?: true;
  totalCounts?: {
    terms: number;
    decisions: number;
    invariants: number;
  };
  terms: AnchorIndex['terms'] | Array<{ name: string; paths: string[]; source: string }>;
  decisions: AnchorIndex['decisions'] | Array<{ id: string; title: string; status: string; paths: string[]; source: string }>;
  invariants: AnchorIndex['invariants'] | Array<{ name: string; severity: 'error' | 'warn'; paths: string[]; source: string }>;
}

/**
 * Apply optional maxItems and summaryOnly shaping when paths is empty.
 */
export function shapeContextResult(
  index: AnchorIndex,
  paths: string[],
  options: ContextBudgetOptions = {},
): AnchorIndex | CompactContextResult {
  if (paths.length > 0 || (options.maxItems === undefined && !options.summaryOnly)) {
    return index;
  }

  const totalCounts = {
    terms: index.terms.length,
    decisions: index.decisions.length,
    invariants: index.invariants.length,
  };

  const limit = options.maxItems;
  const terms = limit !== undefined ? index.terms.slice(0, limit) : index.terms;
  const decisions = limit !== undefined ? index.decisions.slice(0, limit) : index.decisions;
  const invariants = limit !== undefined ? index.invariants.slice(0, limit) : index.invariants;

  const truncated =
    limit !== undefined &&
    (terms.length < totalCounts.terms ||
      decisions.length < totalCounts.decisions ||
      invariants.length < totalCounts.invariants);

  if (options.summaryOnly) {
    return {
      summaryOnly: true,
      ...(truncated ? { truncated: true, totalCounts } : { totalCounts }),
      terms: terms.map((t) => ({ name: t.name, paths: t.paths, source: t.source })),
      decisions: decisions.map((d) => ({
        id: d.id,
        title: d.title,
        status: d.status,
        paths: d.paths,
        source: d.source,
      })),
      invariants: invariants.map((i) => ({
        name: i.name,
        severity: i.severity,
        paths: i.paths,
        source: i.source,
      })),
    };
  }

  return {
    ...(truncated ? { truncated: true, totalCounts } : {}),
    terms,
    decisions,
    invariants,
  };
}
