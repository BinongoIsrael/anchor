import { existsSync } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import { extname, join } from 'node:path';
import {
  discoverRepoFiles,
  isBinaryBuffer,
  SKIP_GLOSSARY_CHECK_PATTERNS,
  splitIdentifierWords,
} from './drift.js';
import { loadAnchor, matchesGlob, normalizeRelPath } from './indexer.js';
import type {
  AnchorIndex,
  AnchorSetupAssessment,
  DecisionPrompt,
  DirectorySummary,
  DiscoverOptions,
  DiscoveryReport,
  Invariant,
  InvariantSuggestion,
  SynonymCluster,
  SynonymOccurrence,
  Term,
} from './types.js';

const DEFAULT_MAX_FILES = 500;
const DEFAULT_MAX_BYTES_PER_FILE = 128 * 1024;
const MAX_SAMPLE_FILES = 3;

export const STARTER_GLOSSARY = `# Project Glossary

Canonical domain terms for this repository.

## Language

**ExampleTerm**:
Replace this with your first domain term.
_Avoid_: SynonymA, SynonymB
`;

export const STARTER_INVARIANTS = `# Invariants

## No console.log in source files
- **paths**: \`src/**/*.ts\`
- **forbid**: \`/console\\.log\\(/\`
- **reason**: Use a structured logger or explicit stderr output instead of console.log.
`;

const STARTER_TERM_DEFAULT = {
  name: 'ExampleTerm',
  definition: 'Replace this with your first domain term.',
  avoid: ['SynonymA', 'SynonymB'],
  paths: ['**/*'],
};

const STARTER_INVARIANT_DEFAULT = {
  name: 'No console.log in source files',
  paths: ['src/**/*.ts'],
  forbid: ['/console\\.log\\(/'],
  require: [] as string[],
  severity: 'error' as const,
  reason: 'Use a structured logger or explicit stderr output instead of console.log.',
};

const SOURCE_EXTENSIONS = new Set([
  '.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs',
  '.py', '.go', '.rs', '.java', '.kt', '.cs', '.rb', '.php',
]);

interface SynonymFamily {
  family: string;
  words: string[];
}

const SYNONYM_FAMILIES: SynonymFamily[] = [
  { family: 'Account / User identity', words: ['user', 'account', 'member', 'profile', 'customer'] },
  { family: 'Tenant / Workspace container', words: ['workspace', 'organization', 'org', 'tenant', 'team'] },
  { family: 'Project / Repository', words: ['project', 'repo', 'repository'] },
  { family: 'Execution / Session', words: ['session', 'run', 'job', 'task', 'execution'] },
  { family: 'Commerce / Billing', words: ['order', 'purchase', 'invoice', 'subscription', 'plan'] },
  { family: 'Catalog item', words: ['item', 'product', 'sku', 'listing'] },
  { family: 'Messaging / Signals', words: ['message', 'event', 'notification', 'alert'] },
  { family: 'Failure / Diagnostic', words: ['error', 'issue', 'fault', 'violation', 'failure'] },
];

interface InvariantDetector {
  id: string;
  name: string;
  extensions?: Set<string>;
  pattern: RegExp;
  forbid: string[];
  severity: 'error' | 'warn';
  reason: string;
  suggestWhenZero?: boolean;
  zeroReason?: string;
}

const INVARIANT_DETECTORS: InvariantDetector[] = [
  {
    id: 'console-log',
    name: 'No console.log in source files',
    extensions: new Set(['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs']),
    pattern: /\bconsole\.log\s*\(/,
    forbid: ['/\\bconsole\\.log\\s*\\(/'],
    severity: 'error',
    reason: 'Use a structured logger or explicit stderr output instead of console.log.',
    suggestWhenZero: true,
    zeroReason: 'Your source files currently have zero console.log calls; lock this in as an Invariant.',
  },
  {
    id: 'explicit-any',
    name: 'Avoid explicit any in TypeScript',
    extensions: new Set(['.ts', '.tsx']),
    pattern: /(?::\s*any\b|\bas\s+any\b)/,
    forbid: ['/(?::\\s*any\\b|\\bas\\s+any\\b)/'],
    severity: 'warn',
    reason: 'Prefer unknown or explicit types instead of any to keep type safety intact.',
  },
  {
    id: 'env-access',
    name: 'Centralize environment variable access',
    extensions: new Set(['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs']),
    pattern: /\bprocess\.env\b/,
    forbid: ['/\\bprocess\\.env\\b/'],
    severity: 'warn',
    reason: 'Read environment variables in a single config module instead of scattering env lookups across source files.',
  },
];

const DECLARATION_PATTERNS = [
  /^\s*(?:export\s+(?:default\s+)?)?(?:declare\s+)?(?:abstract\s+)?(?:interface|type|class|enum)\s+([A-Za-z_][A-Za-z0-9_]*)/gm,
  /^\s*(?:export\s+(?:default\s+)?)?(?:async\s+)?function\s+([A-Za-z_][A-Za-z0-9_]*)/gm,
  /^\s*(?:async\s+)?def\s+([A-Za-z_][A-Za-z0-9_]*)/gm,
  /^\s*(?:pub\s+)?(?:struct|enum|trait|fn)\s+([A-Za-z_][A-Za-z0-9_]*)/gm,
];

function stringArrayEquals(a: string[], b: string[]): boolean {
  return a.length === b.length && a.every((val, i) => val === b[i]);
}

function isStarterTerm(term: Term): boolean {
  return (
    term.name === STARTER_TERM_DEFAULT.name &&
    term.definition === STARTER_TERM_DEFAULT.definition &&
    stringArrayEquals(term.avoid, STARTER_TERM_DEFAULT.avoid) &&
    stringArrayEquals(term.paths, STARTER_TERM_DEFAULT.paths)
  );
}

function isStarterInvariant(inv: Invariant): boolean {
  return (
    inv.name === STARTER_INVARIANT_DEFAULT.name &&
    stringArrayEquals(inv.paths, STARTER_INVARIANT_DEFAULT.paths) &&
    stringArrayEquals(inv.forbid, STARTER_INVARIANT_DEFAULT.forbid) &&
    stringArrayEquals(inv.require, STARTER_INVARIANT_DEFAULT.require) &&
    inv.severity === STARTER_INVARIANT_DEFAULT.severity &&
    inv.reason === STARTER_INVARIANT_DEFAULT.reason
  );
}

/**
 * Assess whether a repository's Anchor files are uninitialized, starter-only, or configured.
 */
export function assessAnchorSetup(index: AnchorIndex): AnchorSetupAssessment {
  const totalCount = index.terms.length + index.decisions.length + index.invariants.length;

  if (totalCount === 0) {
    return {
      status: 'uninitialized',
      needsBootstrap: true,
      hint: {
        status: 'uninitialized',
        message:
          'No Anchor Terms, Decisions, or Invariants were found in this repository yet.',
        nextSteps: [
          'Run `anchor init` to scaffold GLOSSARY.md, docs/adr/, and .anchor/invariants.md.',
          'Run `anchor discover` (or scan the codebase) to propose starter Terms, Decisions, and Invariants for the developer to approve.',
        ],
      },
    };
  }

  const hasCustomTerm = index.terms.some((t) => !isStarterTerm(t));
  const hasCustomDecision = index.decisions.length > 0;
  const hasCustomInvariant = index.invariants.some((inv) => !isStarterInvariant(inv));

  if (!hasCustomTerm && !hasCustomDecision && !hasCustomInvariant) {
    return {
      status: 'starter',
      needsBootstrap: true,
      hint: {
        status: 'starter',
        message:
          'This repository only contains default starter Anchor templates (ExampleTerm / starter invariant).',
        nextSteps: [
          'Run `anchor discover --json` or inspect the codebase to surface real naming collisions and boundary rules.',
          'Ask the developer 3-5 targeted questions and replace starter placeholders with approved Terms, Decisions, and Invariants.',
        ],
      },
    };
  }

  return {
    status: 'configured',
    needsBootstrap: false,
  };
}

function isScannableSourceFile(relPath: string): boolean {
  const norm = normalizeRelPath(relPath);
  if (!SOURCE_EXTENSIONS.has(extname(norm).toLowerCase())) {
    return false;
  }
  return !SKIP_GLOSSARY_CHECK_PATTERNS.some((pat) => matchesGlob(norm, pat));
}

function summarizeDirectories(sourceFiles: string[]): DirectorySummary[] {
  const counts = new Map<string, number>();

  for (const file of sourceFiles) {
    const parts = normalizeRelPath(file).split('/');
    const dirKey =
      parts.length >= 3
        ? `${parts[0]}/${parts[1]}`
        : parts.length === 2
          ? parts[0]
          : '.';
    counts.set(dirKey, (counts.get(dirKey) ?? 0) + 1);
  }

  return [...counts.entries()]
    .map(([path, fileCount]) => ({ path, fileCount }))
    .sort((a, b) => b.fileCount - a.fileCount || a.path.localeCompare(b.path))
    .slice(0, 8);
}

function extractDeclaredIdentifiers(content: string): string[] {
  const ids: string[] = [];
  for (const pat of DECLARATION_PATTERNS) {
    pat.lastIndex = 0;
    for (const match of content.matchAll(pat)) {
      if (match[1]) ids.push(match[1]);
    }
  }
  return ids;
}

function inferScopePaths(files: string[]): string[] {
  if (files.length === 0) return ['**/*'];
  const allUnderSrc = files.every((f) => normalizeRelPath(f).startsWith('src/'));
  const prefix = allUnderSrc ? 'src/' : '';
  const exts = [...new Set(files.map((f) => extname(f).toLowerCase()).filter(Boolean))].sort();

  if (exts.length > 0 && exts.length <= 2) {
    return exts.map((ext) => `${prefix}**/*${ext}`);
  }
  return [`${prefix}**/*`];
}

function buildSynonymClusters(
  wordStats: Map<string, { count: number; files: Set<string> }>,
): SynonymCluster[] {
  const clusters: SynonymCluster[] = [];

  for (const family of SYNONYM_FAMILIES) {
    const matches: SynonymOccurrence[] = [];

    for (const word of family.words) {
      const singular = wordStats.get(word);
      const plural = wordStats.get(`${word}s`);
      if (!singular && !plural) continue;

      const combinedFiles = new Set<string>();
      if (singular) for (const f of singular.files) combinedFiles.add(f);
      if (plural) for (const f of plural.files) combinedFiles.add(f);

      if (combinedFiles.size > 0) {
        matches.push({
          word,
          count: combinedFiles.size,
          sampleFiles: [...combinedFiles].sort().slice(0, MAX_SAMPLE_FILES),
        });
      }
    }

    if (matches.length >= 2) {
      matches.sort((a, b) => b.count - a.count || a.word.localeCompare(b.word));
      const names = matches.map((m) => `\`${m.word}\``).join(', ');
      clusters.push({
        family: family.family,
        matches,
        suggestedQuestion: `Multiple ${family.family.toLowerCase()} terms appear (${names}). Which is the canonical Term, and should the others go under _Avoid_?`,
      });
    }
  }

  return clusters;
}

async function detectDecisionPrompts(
  rootDir: string,
  topDirectories: DirectorySummary[],
): Promise<DecisionPrompt[]> {
  const prompts: DecisionPrompt[] = [];
  const pkgPath = join(rootDir, 'package.json');

  if (existsSync(pkgPath)) {
    try {
      const raw = await readFile(pkgPath, 'utf8');
      const pkg = JSON.parse(raw) as {
        type?: string;
        dependencies?: Record<string, string>;
        workspaces?: unknown;
      };

      const depCount = Object.keys(pkg.dependencies ?? {}).length;
      if (depCount <= 3) {
        prompts.push({
          title: 'Minimal runtime dependencies',
          signal: `package.json lists ${depCount} runtime ${depCount === 1 ? 'dependency' : 'dependencies'}`,
          question:
            'Is keeping runtime dependencies minimal a deliberate architectural Decision that AI agents should preserve?',
        });
      }

      if (pkg.type === 'module') {
        prompts.push({
          title: 'ESM-only module format',
          signal: 'package.json sets "type": "module"',
          question:
            'Record why this repository uses native ESM (e.g., NodeNext imports with `.js` extensions) so agents do not introduce CommonJS patterns.',
        });
      }

      if (pkg.workspaces) {
        prompts.push({
          title: 'Monorepo workspace boundaries',
          signal: 'package.json defines workspaces',
          question:
            'Which packages are allowed to depend on each other, and should each workspace have its own scoped GLOSSARY.md via GLOSSARY-MAP.md?',
        });
      }
    } catch {
      // Ignore malformed package.json to keep discovery resilient.
    }
  }

  if (topDirectories.length >= 2) {
    const dirs = topDirectories
      .slice(0, 4)
      .map((d) => d.path)
      .join(', ');
    prompts.push({
      title: 'Module layering and boundaries',
      signal: `Detected source areas: ${dirs}`,
      question:
        'Which directories represent strict architectural layers (e.g., core logic vs. transport/UI) that must not import each other?',
    });
  }

  return prompts;
}

/**
 * Scan a repository for deterministic signals that help populate
 * GLOSSARY.md, docs/adr/, and .anchor/invariants.md.
 */
export async function discoverRepoSignals(
  rootDir: string,
  options: DiscoverOptions = {},
): Promise<DiscoveryReport> {
  if (!existsSync(rootDir)) {
    throw new Error(`Repository root does not exist: ${rootDir}`);
  }

  const maxFiles = Math.max(1, options.maxFiles ?? DEFAULT_MAX_FILES);
  const maxBytesPerFile = Math.max(1024, options.maxBytesPerFile ?? DEFAULT_MAX_BYTES_PER_FILE);

  const index = await loadAnchor(rootDir);
  const setup = assessAnchorSetup(index);

  const allRepoFiles = await discoverRepoFiles(rootDir);
  const sourceFiles = allRepoFiles.filter(isScannableSourceFile).sort();
  const truncated = sourceFiles.length > maxFiles;
  const boundedFiles = sourceFiles.slice(0, maxFiles);

  const wordStats = new Map<string, { count: number; files: Set<string> }>();
  const detectorStats = INVARIANT_DETECTORS.map((detector) => ({
    detector,
    safePattern: new RegExp(detector.pattern.source, detector.pattern.flags.replace(/[gy]/g, '')),
    eligibleFiles: [] as string[],
    hitCount: 0,
    hitFiles: [] as string[],
  }));

  let scannedFiles = 0;

  for (const relPath of boundedFiles) {
    const absPath = join(rootDir, relPath);
    let content: string;
    try {
      const info = await stat(absPath);
      if (info.size > maxBytesPerFile) continue;
      const buf = await readFile(absPath);
      if (isBinaryBuffer(buf)) continue;
      content = buf.toString('utf8');
    } catch {
      continue;
    }

    const normPath = normalizeRelPath(relPath);
    const ext = extname(normPath).toLowerCase();
    scannedFiles += 1;

    // 1. Collect per-file identifier words from path segments and line-start declarations.
    const tokens = new Set<string>();
    for (const segment of normPath.split('/')) {
      const stem = segment.replace(/\.[^.]+$/, '');
      for (const word of splitIdentifierWords(stem)) {
        if (word.length >= 2) tokens.add(word);
      }
    }
    for (const id of extractDeclaredIdentifiers(content)) {
      for (const word of splitIdentifierWords(id)) {
        if (word.length >= 2) tokens.add(word);
      }
    }
    for (const token of tokens) {
      const entry = wordStats.get(token) ?? { count: 0, files: new Set<string>() };
      entry.count += 1;
      entry.files.add(normPath);
      wordStats.set(token, entry);
    }

    // 2. Run eligible invariant detectors in a single line-split pass per file.
    const activeDetectors = detectorStats.filter(
      (entry) => !entry.detector.extensions || entry.detector.extensions.has(ext),
    );
    if (activeDetectors.length > 0) {
      const fileMatched = new Set<string>();
      for (const entry of activeDetectors) {
        entry.eligibleFiles.push(normPath);
      }
      for (const line of content.split(/\r?\n/)) {
        for (const entry of activeDetectors) {
          if (entry.safePattern.test(line)) {
            entry.hitCount += 1;
            fileMatched.add(entry.detector.id);
          }
        }
      }
      for (const entry of activeDetectors) {
        if (fileMatched.has(entry.detector.id)) {
          entry.hitFiles.push(normPath);
        }
      }
    }
  }

  const invariantSuggestions: InvariantSuggestion[] = [];
  for (const entry of detectorStats) {
    if (entry.eligibleFiles.length === 0) continue;

    if (entry.hitCount > 0) {
      invariantSuggestions.push({
        name: entry.detector.name,
        paths: inferScopePaths(entry.hitFiles),
        forbid: entry.detector.forbid,
        severity: entry.detector.severity,
        reason: entry.detector.reason,
        evidenceCount: entry.hitCount,
        sampleFiles: entry.hitFiles.slice(0, MAX_SAMPLE_FILES),
      });
    } else if (entry.detector.suggestWhenZero && !truncated && entry.eligibleFiles.length >= 2) {
      invariantSuggestions.push({
        name: entry.detector.name,
        paths: inferScopePaths(entry.eligibleFiles),
        forbid: entry.detector.forbid,
        severity: entry.detector.severity,
        reason: entry.detector.zeroReason ?? entry.detector.reason,
        evidenceCount: 0,
        sampleFiles: [],
      });
    }
  }

  const topDirectories = summarizeDirectories(sourceFiles);
  const synonymClusters = buildSynonymClusters(wordStats);
  const decisionPrompts = await detectDecisionPrompts(rootDir, topDirectories);

  return {
    scannedFiles,
    truncated,
    setup,
    topDirectories,
    synonymClusters,
    invariantSuggestions,
    decisionPrompts,
  };
}

/**
 * Format a DiscoveryReport for human-readable terminal output or JSON.
 */
export function formatDiscoveryReport(
  report: DiscoveryReport,
  format: 'text' | 'json' = 'text',
): string {
  if (format === 'json') {
    return JSON.stringify(report, null, 2);
  }

  const lines: string[] = [];
  lines.push(
    `Anchor Discover — scanned ${report.scannedFiles} source ${report.scannedFiles === 1 ? 'file' : 'files'}${report.truncated ? ' (truncated to max-files limit)' : ''}`,
  );
  lines.push(`Anchor status: ${report.setup.status}`);
  if (report.setup.hint) {
    lines.push(`Hint: ${report.setup.hint.message}`);
  }

  if (report.topDirectories.length > 0) {
    lines.push('');
    lines.push('Source Areas (useful for `paths:` scopes):');
    for (const dir of report.topDirectories) {
      lines.push(`  - ${dir.path} (${dir.fileCount} ${dir.fileCount === 1 ? 'file' : 'files'})`);
    }
  }

  lines.push('');
  lines.push('Suggested Glossary Terms (naming collisions found):');
  if (report.synonymClusters.length === 0) {
    lines.push('  - None detected automatically. Add Terms when an AI uses a synonym you want to avoid.');
  } else {
    for (const cluster of report.synonymClusters) {
      const breakdown = cluster.matches
        .map((m) => `${m.word} (${m.count})`)
        .join(', ');
      lines.push(`  - ${cluster.family}: ${breakdown}`);
      lines.push(`    Question: ${cluster.suggestedQuestion}`);
    }
  }

  lines.push('');
  lines.push('Suggested Invariants (.anchor/invariants.md):');
  if (report.invariantSuggestions.length === 0) {
    lines.push('  - None detected automatically.');
  } else {
    for (const inv of report.invariantSuggestions) {
      const evidence =
        inv.evidenceCount === 0
          ? '0 current matches (clean baseline)'
          : `${inv.evidenceCount} match(es) in ${inv.sampleFiles.join(', ')}`;
      lines.push(`  - ## ${inv.name} [${inv.severity}] (${evidence})`);
      lines.push(`    - **paths**: ${inv.paths.map((p) => `\`${p}\``).join(', ')}`);
      lines.push(`    - **forbid**: ${inv.forbid.map((f) => `\`${f}\``).join(', ')}`);
      lines.push(`    - **reason**: ${inv.reason}`);
    }
  }

  lines.push('');
  lines.push('Suggested Decision Prompts (docs/adr/):');
  if (report.decisionPrompts.length === 0) {
    lines.push('  - None detected automatically.');
  } else {
    for (const prompt of report.decisionPrompts) {
      lines.push(`  - ${prompt.title} (${prompt.signal})`);
      lines.push(`    Question: ${prompt.question}`);
    }
  }

  return lines.join('\n');
}
