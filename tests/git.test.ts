import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { initRepo, parseCheckArgs, runCheck } from '../src/cli.js';
import { getGitChangedFiles } from '../src/git.js';
import { createAnchorServer } from '../src/server.js';

function git(cwd: string, ...args: string[]): void {
  execFileSync('git', args, { cwd, stdio: 'ignore' });
}

describe('git-aware Drift Check', () => {
  let root: string;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'anchor-git-'));
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it('parses --strict, --staged, and --diff [ref] CLI flags', () => {
    expect(parseCheckArgs(['--staged', '--strict'])).toEqual({
      strict: true,
      mode: 'staged',
      baseRef: undefined,
      format: 'text',
      files: [],
    });
    expect(parseCheckArgs(['--diff', 'main'])).toEqual({
      strict: false,
      mode: 'diff',
      baseRef: 'main',
      format: 'text',
      files: [],
    });
    expect(parseCheckArgs(['--diff=HEAD~1'])).toEqual({
      strict: false,
      mode: 'diff',
      baseRef: 'HEAD~1',
      format: 'text',
      files: [],
    });
    expect(() => parseCheckArgs(['--unknown-flag'])).toThrow(/Unknown check option/i);
    expect(() => parseCheckArgs(['-x'])).toThrow(/Unknown check option/i);
  });

  it('rejects baseRef option injection and invalid refs', async () => {
    git(root, 'init', '-b', 'main');
    git(root, 'config', 'user.email', 'test@example.com');
    git(root, 'config', 'user.name', 'Test User');
    writeFileSync(join(root, 'a.ts'), 'export const a = 1;\n');
    git(root, 'add', '.');
    git(root, 'commit', '-m', 'init');

    await expect(getGitChangedFiles(root, 'diff', '--output=/tmp/pwned')).rejects.toThrow(
      /Invalid git ref/i,
    );
    await expect(getGitChangedFiles(root, 'diff', 'main --cached')).rejects.toThrow(
      /Invalid git ref/i,
    );
  });

  it('throws a clear error when run in a non-git directory', async () => {
    await expect(getGitChangedFiles(root, 'staged')).rejects.toThrow(/Not a git repository/i);
  });

  it('checks only staged or diffed files via runCheck and MCP check_drift', async () => {
    git(root, 'init', '-b', 'main');
    git(root, 'config', 'user.email', 'test@example.com');
    git(root, 'config', 'user.name', 'Test User');

    await initRepo(root);
    mkdirSync(join(root, 'src'), { recursive: true });
    writeFileSync(join(root, 'src', 'legacy.ts'), `console.log('old violation');\n`);
    writeFileSync(join(root, 'src', 'clean.ts'), `export const ok = true;\n`);
    git(root, 'add', '.');
    git(root, 'commit', '-m', 'initial');

    // Stage a clean edit — legacy.ts violation should NOT be flagged in staged mode
    writeFileSync(join(root, 'src', 'clean.ts'), `export const ok = 1;\n`);
    git(root, 'add', 'src/clean.ts');

    expect(await runCheck(root, [], { mode: 'staged' })).toEqual([]);

    // Verify MCP check_drift supports mode="staged"
    const server = createAnchorServer(root);
    const client = new Client({ name: 'git-test-client', version: '0.1.0' });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);

    const stagedRes = await client.callTool({
      name: 'check_drift',
      arguments: { mode: 'staged' },
    });
    const text = (stagedRes.content as Array<{ type: string; text: string }>)[0].text;
    expect(JSON.parse(text).issueCount).toBe(0);

    // Now modify clean.ts with a violation (unstaged) and check diff mode
    writeFileSync(join(root, 'src', 'clean.ts'), `console.log('new violation');\n`);
    const diffIssues = await runCheck(root, [], { mode: 'diff' });
    expect(diffIssues).toHaveLength(1);
    expect(diffIssues[0].file).toBe('src/clean.ts');

    await client.close();
  });

  it('expands --staged and --diff to a full repo check when Anchor definition files change', async () => {
    git(root, 'init');
    git(root, 'config', 'user.email', 'test@example.com');
    git(root, 'config', 'user.name', 'Test User');

    mkdirSync(join(root, '.anchor'), { recursive: true });
    mkdirSync(join(root, 'src'), { recursive: true });
    writeFileSync(
      join(root, '.anchor', 'invariants.md'),
      `## No console.log\n- **paths**: \`src/**\`\n- **forbid**: \`/console\\.log\\(/\`\n- **reason**: Use logger.\n`,
    );
    writeFileSync(join(root, 'src', 'existing.ts'), `export const clean = true;\n`);
    git(root, 'add', '.');
    git(root, 'commit', '-m', 'initial');

    // Introduce an unstaged/committed violation in existing.ts, then modify only GLOSSARY.md in staged
    writeFileSync(join(root, 'src', 'existing.ts'), `console.log('drift');\n`);
    git(root, 'add', 'src/existing.ts');
    git(root, 'commit', '-m', 'add existing drift');

    writeFileSync(
      join(root, 'GLOSSARY.md'),
      `# Glossary\n\n**Anchor**:\nCanonical rules.\n_Avoid_: Memory\n`,
    );
    git(root, 'add', 'GLOSSARY.md');

    const stagedIssues = await runCheck(root, [], { mode: 'staged' });
    expect(stagedIssues.some((i) => i.file === 'src/existing.ts' && i.rule === 'No console.log')).toBe(true);
  });
});
