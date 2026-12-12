import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import {
  initRepo,
  runCheck,
  formatIssues,
  formatIssuesJson,
  formatIssuesSarif,
  parseCheckArgs,
  shouldFailCheck,
} from '../src/cli.js';
import { ANCHOR_PIXEL_GRID, renderPixelAnchor } from '../src/banner.js';
import { createAnchorServer } from '../src/server.js';

describe('CLI helpers & MCP server', () => {
  let root: string;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'anchor-cli-'));
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it('initRepo scaffolds starter files without overwriting existing GLOSSARY.md', async () => {
    writeFileSync(join(root, 'GLOSSARY.md'), '# Existing Glossary\n');

    const created = await initRepo(root);
    expect(created).toEqual(['docs/adr/', '.anchor/invariants.md']);
    expect(readFileSync(join(root, 'GLOSSARY.md'), 'utf8')).toBe('# Existing Glossary\n');
    expect(existsSync(join(root, '.anchor', 'invariants.md'))).toBe(true);
  });

  it('runCheck discovers repo files when no files are passed', async () => {
    await initRepo(root);
    mkdirSync(join(root, 'src'), { recursive: true });
    writeFileSync(join(root, 'src', 'bad.ts'), `console.log('oops');\n`);

    const issues = await runCheck(root, []);
    expect(issues).toHaveLength(1);
    expect(formatIssues(issues)).toContain('[ERROR][forbidden-pattern] src/bad.ts:1');
    expect(shouldFailCheck(issues, false)).toBe(true);
  });

  it('shouldFailCheck exits 0 for warn unless strict mode is enabled', () => {
    const warnOnly = [
      {
        kind: 'forbidden-pattern' as const,
        severity: 'warn' as const,
        file: 'src/a.ts',
        line: 1,
        rule: 'Soft rule',
        message: 'warn msg',
        source: '.anchor/invariants.md',
      },
    ];
    expect(shouldFailCheck(warnOnly, false)).toBe(false);
    expect(shouldFailCheck(warnOnly, true)).toBe(true);
    expect(formatIssues(warnOnly)).toContain('[WARN][forbidden-pattern]');
  });

  it('serves get_context and check_drift over MCP and returns isError on missing rootDir', async () => {
    await initRepo(root);
    mkdirSync(join(root, 'src'), { recursive: true });
    writeFileSync(join(root, 'src', 'bad.ts'), `console.log('oops');\n`);

    const server = createAnchorServer(root);
    const client = new Client({ name: 'test-client', version: '0.1.0' });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);

    const contextRes = await client.callTool({
      name: 'get_context',
      arguments: { paths: ['src/bad.ts'] },
    });
    const contextText = (contextRes.content as Array<{ type: string; text: string }>)[0].text;
    const contextJson = JSON.parse(contextText);
    expect(contextJson.invariants).toHaveLength(1);
    expect(contextJson.bootstrapHint?.status).toBe('starter');

    // Once a real domain Term is added, bootstrapHint should disappear.
    writeFileSync(
      join(root, 'GLOSSARY.md'),
      '# Glossary\n\n**Workspace**:\nA customer container.\n_Avoid_: Org\n',
    );
    const configuredRes = await client.callTool({
      name: 'get_context',
      arguments: { paths: ['src/bad.ts'] },
    });
    const configuredText = (configuredRes.content as Array<{ type: string; text: string }>)[0].text;
    expect(JSON.parse(configuredText).bootstrapHint).toBeUndefined();

    const driftRes = await client.callTool({
      name: 'check_drift',
      arguments: { files: ['src/bad.ts'] },
    });
    const driftText = (driftRes.content as Array<{ type: string; text: string }>)[0].text;
    expect(JSON.parse(driftText).issueCount).toBe(1);

    const discoverRes = await client.callTool({
      name: 'discover_signals',
      arguments: { maxFiles: 50 },
    });
    const discoverText = (discoverRes.content as Array<{ type: string; text: string }>)[0].text;
    const discoverJson = JSON.parse(discoverText);
    expect(discoverJson.scannedFiles).toBe(1);
    expect(discoverJson.setup.status).toBe('configured');

    const errRes = await client.callTool({
      name: 'check_drift',
      arguments: { rootDir: join(root, 'does-not-exist') },
    });
    expect(errRes.isError).toBe(true);

    // Reject multi-repo container directories lacking repo root markers
    const containerDir = mkdtempSync(join(tmpdir(), 'anchor-container-'));
    try {
      mkdirSync(join(containerDir, 'repo-a', '.git'), { recursive: true });
      const containerContextRes = await client.callTool({
        name: 'get_context',
        arguments: { rootDir: containerDir },
      });
      expect(containerContextRes.isError).toBe(true);
      const containerDriftRes = await client.callTool({
        name: 'check_drift',
        arguments: { rootDir: containerDir },
      });
      expect(containerDriftRes.isError).toBe(true);
      const containerDiscoverRes = await client.callTool({
        name: 'discover_signals',
        arguments: { rootDir: containerDir },
      });
      expect(containerDiscoverRes.isError).toBe(true);
    } finally {
      rmSync(containerDir, { recursive: true, force: true });
    }

    // Support maxItems and summaryOnly when paths is empty
    const cappedRes = await client.callTool({
      name: 'get_context',
      arguments: { paths: [], maxItems: 1, summaryOnly: true },
    });
    const cappedJson = JSON.parse(
      (cappedRes.content as Array<{ type: string; text: string }>)[0].text,
    );
    expect(cappedJson.summaryOnly).toBe(true);
    expect(cappedJson.terms).toHaveLength(1);
    expect(cappedJson.terms[0].definition).toBeUndefined();

    await client.close();
  });

  it('parses --json and --sarif flags and formats valid JSON and SARIF 2.1.0 output', () => {
    expect(parseCheckArgs(['--json', 'src/a.ts']).format).toBe('json');
    expect(parseCheckArgs(['--sarif', '--strict']).format).toBe('sarif');
    expect(parseCheckArgs(['src/a.ts']).format).toBe('text');

    const issues = [
      {
        kind: 'forbidden-pattern' as const,
        severity: 'error' as const,
        file: 'src/a.ts',
        line: 3,
        rule: 'No console.log',
        message: 'Matched forbidden pattern.',
        source: '.anchor/invariants.md',
      },
      {
        kind: 'missing-required-pattern' as const,
        severity: 'warn' as const,
        file: 'src/b.ts',
        rule: 'Validate API',
        message: 'Missing required pattern.',
        source: '.anchor/invariants.md',
      },
    ];

    const jsonOut = JSON.parse(formatIssuesJson(issues));
    expect(jsonOut.issueCount).toBe(2);
    expect(jsonOut.issues).toHaveLength(2);

    const sarif = JSON.parse(formatIssuesSarif(issues));
    expect(sarif.version).toBe('2.1.0');
    expect(sarif.runs).toHaveLength(1);
    expect(sarif.runs[0].tool.driver.name).toBe('anchor');
    expect(sarif.runs[0].tool.driver.rules.map((r: { id: string }) => r.id)).toEqual([
      'No console.log',
      'Validate API',
    ]);
    expect(sarif.runs[0].results).toHaveLength(2);
    expect(sarif.runs[0].results[0]).toMatchObject({
      ruleId: 'No console.log',
      level: 'error',
      locations: [
        {
          physicalLocation: {
            artifactLocation: { uri: 'src/a.ts' },
            region: { startLine: 3 },
          },
        },
      ],
    });
    expect(sarif.runs[0].results[1]).toMatchObject({
      ruleId: 'Validate API',
      level: 'warning',
      locations: [
        {
          physicalLocation: {
            artifactLocation: { uri: 'src/b.ts' },
          },
        },
      ],
    });
  });

  it('renderPixelAnchor renders an 8-line half-block anchor in color and monochrome modes', () => {
    const mono = renderPixelAnchor({ color: false });
    const monoLines = mono.split('\n');
    expect(monoLines).toHaveLength(ANCHOR_PIXEL_GRID.length / 2);
    expect(mono).not.toContain('\x1b[');
    expect(mono).toMatch(/[▀▄█]/);

    const colored = renderPixelAnchor({ color: true });
    expect(colored.split('\n')).toHaveLength(ANCHOR_PIXEL_GRID.length / 2);
    expect(colored).toContain('\x1b[38;2;');
    expect(colored).toContain('\x1b[0m');
  });
});
