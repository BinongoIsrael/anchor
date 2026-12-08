import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { initRepo, parseDiscoverArgs, runDiscover } from '../src/cli.js';
import { assessAnchorSetup, formatDiscoveryReport } from '../src/discover.js';
import { checkDrift } from '../src/drift.js';
import { loadAnchor } from '../src/indexer.js';
import type { AnchorIndex } from '../src/types.js';

describe('Anchor discovery & setup assessment', () => {
  let root: string;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'anchor-discover-'));
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it('classifies uninitialized, starter, and customized/configured Anchor indices', async () => {
    const empty: AnchorIndex = { terms: [], decisions: [], invariants: [] };
    expect(assessAnchorSetup(empty).status).toBe('uninitialized');
    expect(assessAnchorSetup(empty).needsBootstrap).toBe(true);
    expect(assessAnchorSetup(empty).hint?.status).toBe('uninitialized');

    await initRepo(root);
    const starterIndex = await loadAnchor(root);
    expect(assessAnchorSetup(starterIndex).status).toBe('starter');
    expect(assessAnchorSetup(starterIndex).needsBootstrap).toBe(true);
    expect(assessAnchorSetup(starterIndex).hint?.status).toBe('starter');

    // Customizing even the starter invariant's paths/reason should mark the repo as configured.
    const customizedInvariant: AnchorIndex = {
      ...starterIndex,
      invariants: [
        {
          ...starterIndex.invariants[0],
          paths: ['src/core/**/*.ts'],
        },
      ],
    };
    expect(assessAnchorSetup(customizedInvariant).status).toBe('configured');
    expect(assessAnchorSetup(customizedInvariant).needsBootstrap).toBe(false);
    expect(assessAnchorSetup(customizedInvariant).hint).toBeUndefined();
  });

  it('detects synonym collisions, invariant candidates, and decision prompts while ignoring tests', async () => {
    mkdirSync(join(root, 'src', 'models'), { recursive: true });
    mkdirSync(join(root, 'src', 'ui'), { recursive: true });
    mkdirSync(join(root, 'packages', 'core', 'tests'), { recursive: true });

    writeFileSync(
      join(root, 'package.json'),
      JSON.stringify({ name: 'demo', type: 'module', dependencies: { zod: '^4.0.0' } }),
    );
    writeFileSync(
      join(root, 'src', 'models', 'workspaces.ts'),
      'export interface Workspace { id: string; }\nexport function loadOrganization(data: any) { return process.env.ORG_ID; }\n',
    );
    writeFileSync(
      join(root, 'src', 'ui', 'TenantPanel.tsx'),
      'export class TenantPanel { render(x: any) { console.log("hi"); return x; } }\n',
    );
    // Nested test files should be excluded from discovery scans.
    writeFileSync(
      join(root, 'packages', 'core', 'tests', 'user.test.ts'),
      'export interface User { id: string }\nexport interface Customer { id: string }\n',
    );

    const report = await runDiscover(root);
    expect(report.scannedFiles).toBe(2);
    expect(report.truncated).toBe(false);
    expect(report.setup.status).toBe('uninitialized');

    // Synonym cluster: workspace (plural filename) / organization / tenant detected; nested tests ignored.
    const tenantCluster = report.synonymClusters.find((c) => c.family.includes('Workspace'));
    expect(tenantCluster).toBeDefined();
    expect(tenantCluster!.matches.map((m) => m.word).sort()).toEqual([
      'organization',
      'tenant',
      'workspace',
    ]);
    expect(report.synonymClusters.find((c) => c.family.includes('User'))).toBeUndefined();

    // Invariants detected: console.log, explicit any (covering both .ts and .tsx), env access.
    const invNames = report.invariantSuggestions.map((i) => i.name);
    expect(invNames).toContain('No console.log in source files');
    expect(invNames).toContain('Avoid explicit any in TypeScript');
    expect(invNames).toContain('Centralize environment variable access');

    const anyInv = report.invariantSuggestions.find((i) => i.name.includes('explicit any'))!;
    expect(anyInv.paths).toEqual(['src/**/*.ts', 'src/**/*.tsx']);

    // Every suggested invariant must compile and match under checkDrift.
    const syntheticIndex: AnchorIndex = {
      terms: [],
      decisions: [],
      invariants: report.invariantSuggestions.map((s) => ({
        name: s.name,
        paths: s.paths,
        forbid: s.forbid,
        require: s.require ?? [],
        severity: s.severity,
        reason: s.reason,
        source: '.anchor/invariants.md',
      })),
    };
    const driftIssues = await checkDrift(root, syntheticIndex, [
      'src/models/workspaces.ts',
      'src/ui/TenantPanel.tsx',
    ]);
    expect(driftIssues.length).toBeGreaterThanOrEqual(4);

    // Decision prompts detected from package.json and directory structure.
    const decisionTitles = report.decisionPrompts.map((d) => d.title);
    expect(decisionTitles).toContain('Minimal runtime dependencies');
    expect(decisionTitles).toContain('ESM-only module format');
    expect(decisionTitles).toContain('Module layering and boundaries');

    // Text and JSON formatters both succeed.
    const text = formatDiscoveryReport(report, 'text');
    expect(text).toContain('Anchor Discover — scanned 2 source files');
    expect(text).toContain('Suggested Glossary Terms');
    const json = JSON.parse(formatDiscoveryReport(report, 'json'));
    expect(json.scannedFiles).toBe(2);
  });

  it('respects maxFiles truncation, suppresses truncated zero-match claims, and tolerates malformed package.json', async () => {
    await initRepo(root);
    mkdirSync(join(root, 'src'), { recursive: true });
    writeFileSync(join(root, 'package.json'), '{not valid json');
    writeFileSync(join(root, 'src', 'a.ts'), 'export const a = 1;\n');
    writeFileSync(join(root, 'src', 'b.ts'), 'export const b = 2;\n');
    writeFileSync(join(root, 'src', 'c.ts'), 'export const c = 3;\n');

    const truncatedReport = await runDiscover(root, { maxFiles: 2 });
    expect(truncatedReport.scannedFiles).toBe(2);
    expect(truncatedReport.truncated).toBe(true);
    expect(truncatedReport.setup.status).toBe('starter');
    // Zero-match baseline claim is suppressed when truncated.
    expect(truncatedReport.invariantSuggestions.find((i) => i.name.includes('console.log'))).toBeUndefined();

    // When not truncated, zero-match baseline suggestion is emitted.
    const fullReport = await runDiscover(root, { maxFiles: 10 });
    expect(fullReport.truncated).toBe(false);
    const consoleInv = fullReport.invariantSuggestions.find((i) => i.name.includes('console.log'));
    expect(consoleInv?.evidenceCount).toBe(0);
  });

  it('throws on non-existent rootDir and rejects invalid CLI flags', async () => {
    await expect(runDiscover(join(root, 'does-not-exist'))).rejects.toThrow(/does not exist/);

    expect(parseDiscoverArgs([])).toEqual({ format: 'text', maxFiles: undefined });
    expect(parseDiscoverArgs(['--json', '--max-files', '50'])).toEqual({
      format: 'json',
      maxFiles: 50,
    });
    expect(parseDiscoverArgs(['--max-files=25'])).toEqual({
      format: 'text',
      maxFiles: 25,
    });

    expect(() => parseDiscoverArgs(['--max-files'])).toThrow(/Missing value/);
    expect(() => parseDiscoverArgs(['--max-files', '0'])).toThrow(/Invalid --max-files/);
    expect(() => parseDiscoverArgs(['--max-files=abc'])).toThrow(/Invalid --max-files/);
    expect(() => parseDiscoverArgs(['--unknown'])).toThrow(/Unknown discover option/);
  });
});
