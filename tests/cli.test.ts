import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { initRepo, runCheck, formatIssues } from '../src/cli.js';
import { createAnchorServer } from '../src/server.js';

describe('CLI helpers', () => {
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
    expect(formatIssues(issues)).toContain('[forbidden-pattern] src/bad.ts:1');
  });

  it('createAnchorServer constructs an McpServer instance', () => {
    const server = createAnchorServer(root);
    expect(server).toBeDefined();
  });
});
