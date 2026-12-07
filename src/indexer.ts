import { existsSync } from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';
import { basename, join, relative } from 'node:path';
import type { AnchorIndex, Decision, Invariant, Term } from './types.js';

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

  return new RegExp(regex).test(normalizedPath);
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
          .map((s) => s.trim())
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
export function parseAdr(content: string, source: string): Decision {
  const { meta, body } = parseFrontmatter(content);
  const titleMatch = body.match(/^#\s+(.+)$/m);
  const id = basename(source, '.md');
  const title = titleMatch ? titleMatch[1].trim() : id;

  const statusSection = body.match(/(?:^|\r?\n)##\s+Status\s*\r?\n+([^\r\n]+)/i);
  const status = meta.status?.[0] ?? (statusSection ? statusSection[1].trim() : 'Unknown');

  const rawPaths = meta.paths?.length ? meta.paths : meta.scope?.length ? meta.scope : undefined;
  const paths = rawPaths ?? ['**/*'];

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

/**
 * Load all Terms, Decisions, and Invariants from a repository root.
 */
export async function loadAnchor(rootDir: string): Promise<AnchorIndex> {
  const terms: Term[] = [];
  const decisions: Decision[] = [];
  const invariants: Invariant[] = [];

  const glossaryPath = join(rootDir, 'GLOSSARY.md');
  if (existsSync(glossaryPath)) {
    const content = await readFile(glossaryPath, 'utf8');
    terms.push(...parseGlossary(content, 'GLOSSARY.md'));
  }

  const adrFiles = await collectMarkdownFiles(join(rootDir, 'docs', 'adr'));
  for (const file of adrFiles.sort()) {
    const content = await readFile(file, 'utf8');
    decisions.push(parseAdr(content, relative(rootDir, file)));
  }

  const invariantsPath = join(rootDir, '.anchor', 'invariants.md');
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
    terms: index.terms.filter((t) => matchesAnyGlob(targetPaths, t.paths)),
    decisions: index.decisions.filter(
      (d) =>
        (options.includeRetired || !isRetiredDecision(d.status)) &&
        matchesAnyGlob(targetPaths, d.paths),
    ),
    invariants: index.invariants.filter((i) => matchesAnyGlob(targetPaths, i.paths)),
  };
}
