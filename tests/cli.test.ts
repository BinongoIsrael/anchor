import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { initRepo, runCheck, formatIssues, shouldFailCheck } from '../src/cli.js';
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

    const errRes = await client.callTool({
      name: 'check_drift',
      arguments: { rootDir: join(root, 'does-not-exist') },
    });
    expect(errRes.isError).toBe(true);

    await client.close();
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
