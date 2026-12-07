import { existsSync } from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';
import { basename, join, relative } from 'node:path';
import type { AnchorIndex, Decision, Invariant, Term } from './types.js';

export function toPosix(p: string): string {
  return p.replace(/\\/g, '/');
}

/**
 * Match a relative file path against a simple glob pattern supporting `*`, `**`, and `?`.
 */
export function matchesGlob(filePath: string, pattern: string): boolean {
  const normalizedPath = toPosix(filePath).replace(/^\.\//, '');
  const normalizedPattern = toPosix(pattern).replace(/^\.\//, '');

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

function parseFrontmatter(content: string): { meta: Record<string, string>; body: string } {
  const match = content.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/);
  if (!match) return { meta: {}, body: content };

  const meta: Record<string, string> = {};
  for (const line of match[1].split(/\r?\n/)) {
    const colon = line.indexOf(':');
    if (colon === -1) continue;
    const key = line.slice(0, colon).trim().toLowerCase();
    const val = line.slice(colon + 1).trim();
    if (key) meta[key] = val;
  }
  return { meta, body: match[2] };
}

/**
 * Parse a GLOSSARY.md file into canonical Terms.
 */
export function parseGlossary(content: string, source: string, scopedPaths: string[] = ['**/*']): Term[] {
  const terms: Term[] = [];
  const blocks = content.split(/\r?\n(?=\*\*[^*\n]+\*\*:)/);

  for (const block of blocks) {
    const headerMatch = block.match(/^\*\*([^*\n]+)\*\*:\s*(?:\r?\n|$)([\s\S]*)$/);
    if (!headerMatch) continue;

    const name = headerMatch[1].trim();
    const rest = headerMatch[2].trim();
    const avoidMatch = rest.match(/(?:^|\r?\n)_Avoid_:\s*(.+)$/im);
    const avoid = avoidMatch
      ? avoidMatch[1]
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean)
      : [];

    const definition = (avoidMatch ? rest.slice(0, avoidMatch.index) : rest)
      .replace(/\r?\n+/g, ' ')
      .trim();

    terms.push({ name, definition, avoid, paths: scopedPaths, source: toPosix(source) });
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

  const statusSection = body.match(/^##\s+Status\s*\r?\n+([^\r\n]+)/im);
  const status = meta.status ?? (statusSection ? statusSection[1].trim() : 'Unknown');

  const rawPaths = meta.paths ?? meta.scope;
  const paths = rawPaths ? splitBacktickList(rawPaths) : ['**/*'];

  const decisionSection = body.match(/^##\s+Decision\s*\r?\n+([\s\S]*?)(?=\r?\n##\s+|$)/im);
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
  const sections = content.split(/\r?\n(?=##\s+)/);

  for (const section of sections) {
    const headingMatch = section.match(/^##\s+(.+)\r?\n([\s\S]*)$/);
    if (!headingMatch) continue;

    const name = headingMatch[1].trim();
    const body = headingMatch[2];
    let paths: string[] = ['**/*'];
    let forbid: string[] = [];
    let require: string[] = [];
    let reason = '';

    for (const line of body.split(/\r?\n/)) {
      const field = line.match(/^\s*[-*]\s*\*\*([a-zA-Z]+)\*\*:\s*(.+)$/);
      if (!field) continue;
      const key = field[1].toLowerCase();
      const val = field[2].trim();

      if (key === 'paths' || key === 'scope') paths = splitBacktickList(val);
      else if (key === 'forbid') forbid = splitBacktickList(val);
      else if (key === 'require') require = splitBacktickList(val);
      else if (key === 'reason') reason = val;
    }

    if (forbid.length > 0 || require.length > 0) {
      invariants.push({ name, paths, forbid, require, reason, source: toPosix(source) });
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
 * Filter an AnchorIndex to items relevant to the given file paths.
 */
export function queryAnchor(index: AnchorIndex, targetPaths: string[]): AnchorIndex {
  return {
    terms: index.terms.filter((t) => matchesAnyGlob(targetPaths, t.paths)),
    decisions: index.decisions.filter((d) => matchesAnyGlob(targetPaths, d.paths)),
    invariants: index.invariants.filter((i) => matchesAnyGlob(targetPaths, i.paths)),
  };
}
