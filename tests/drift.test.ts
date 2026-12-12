import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadAnchor } from '../src/indexer.js';
import { checkDrift, checkStaleScopes, discoverRepoFiles } from '../src/drift.js';

describe('checkDrift', () => {
  let root: string;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'anchor-drift-'));
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it('flags forbidden patterns and missing required patterns with line numbers', async () => {
    mkdirSync(join(root, '.anchor'), { recursive: true });
    mkdirSync(join(root, 'src', 'ui'), { recursive: true });
    mkdirSync(join(root, 'src', 'api'), { recursive: true });

    writeFileSync(
      join(root, '.anchor', 'invariants.md'),
      `## No DB in UI\n- **paths**: \`src/ui/**\`\n- **forbid**: \`../db\`\n- **reason**: Use service hooks.\n\n## Validate API\n- **paths**: \`src/api/**\`\n- **require**: \`z.object(\`\n- **reason**: Validate all inputs.\n`,
    );

    writeFileSync(join(root, 'src', 'ui', 'Panel.tsx'), `import { db } from '../db';\nexport const Panel = () => null;\n`);
    writeFileSync(join(root, 'src', 'api', 'users.ts'), `export function createUser(body: unknown) { return body; }\n`);

    const index = await loadAnchor(root);
    const issues = await checkDrift(root, index, ['src/ui/Panel.tsx', 'src/api/users.ts']);

    expect(issues).toHaveLength(2);
    expect(issues[0]).toMatchObject({
      kind: 'forbidden-pattern',
      file: 'src/ui/Panel.tsx',
      line: 1,
      rule: 'No DB in UI',
    });
    expect(issues[1]).toMatchObject({
      kind: 'missing-required-pattern',
      file: 'src/api/users.ts',
      rule: 'Validate API',
    });
  });

  it('flags _Avoid_ glossary terms in code while skipping GLOSSARY.md itself', async () => {
    mkdirSync(join(root, 'src'), { recursive: true });
    writeFileSync(
      join(root, 'GLOSSARY.md'),
      `# App\n\n## Language\n\n**Anchor**:\nThe canonical rule set.\n_Avoid_: Brain, memory\n`,
    );
    writeFileSync(join(root, 'src', 'agent.ts'), `export const anchorRules = [];\nexport const getMemory = () => [];\n`);

    const index = await loadAnchor(root);
    const issues = await checkDrift(root, index, ['GLOSSARY.md', 'src/agent.ts']);

    expect(issues).toHaveLength(1);
    expect(issues[0]).toMatchObject({
      kind: 'avoided-term',
      file: 'src/agent.ts',
      line: 2,
      rule: 'Anchor',
    });
  });

  it('does not false-positive when an avoided term is a prefix of another word', async () => {
    mkdirSync(join(root, 'src'), { recursive: true });
    writeFileSync(
      join(root, 'GLOSSARY.md'),
      `# App\n\n## Language\n\n**Decision**:\nA recorded choice.\n_Avoid_: memo\n`,
    );
    writeFileSync(join(root, 'src', 'index.ts'), `export const inMemory = true;\n`);

    const index = await loadAnchor(root);
    const issues = await checkDrift(root, index, ['src/index.ts']);
    expect(issues).toHaveLength(0);
  });

  it('catches acronym camelCase and multi-word avoided terms, and skips directories and binary files', async () => {
    mkdirSync(join(root, 'src'), { recursive: true });
    writeFileSync(
      join(root, 'GLOSSARY.md'),
      `# App\n\n## Language\n\n**Decision**:\nA recorded choice.\n_Avoid_: note\n\n**Anchor**:\nCanonical rules.\n_Avoid_: context store\n`,
    );
    writeFileSync(join(root, 'src', 'db.ts'), `export const DBNote = 'ok';\nexport const contextStore = {};\n`);
    writeFileSync(join(root, 'src', 'logo.bin'), Buffer.from([0x00, 0x01, 0x02]));

    const index = await loadAnchor(root);
    const issues = await checkDrift(root, index, ['src', 'src/db.ts', 'src/logo.bin']);
    expect(issues).toHaveLength(2);
    expect(issues.map((i) => i.rule)).toEqual(['Decision', 'Anchor']);
  });

  it('supports inline anchor-ignore and anchor-ignore-next-line with optional rule targeting', async () => {
    mkdirSync(join(root, '.anchor'), { recursive: true });
    mkdirSync(join(root, 'src'), { recursive: true });
    writeFileSync(
      join(root, '.anchor', 'invariants.md'),
      `## No console.log\n- **paths**: \`src/**\`\n- **severity**: warn\n- **forbid**: \`/console\\.log\\(/\`\n- **reason**: Use logger.\n\n## No eval\n- **paths**: \`src/**\`\n- **forbid**: \`eval(\`\n- **reason**: Never use eval.\n`,
    );
    writeFileSync(
      join(root, 'src', 'sample.ts'),
      [
        `console.log('ignored blanket'); // anchor-ignore`,
        `// anchor-ignore-next-line: No console.log`,
        `console.log('ignored targeted'); eval('still caught');`,
        `console.log('caught on line 4');`,
      ].join('\n'),
    );

    const index = await loadAnchor(root);
    const issues = await checkDrift(root, index, ['src/sample.ts']);
    expect(issues).toHaveLength(2);
    expect(issues[0]).toMatchObject({
      rule: 'No console.log',
      severity: 'warn',
      line: 4,
    });
    expect(issues[1]).toMatchObject({
      rule: 'No eval',
      severity: 'error',
      line: 3,
    });
  });

  it('supports regex patterns in forbid rules', async () => {
    mkdirSync(join(root, '.anchor'), { recursive: true });
    mkdirSync(join(root, 'src'), { recursive: true });
    writeFileSync(
      join(root, '.anchor', 'invariants.md'),
      `## No console.log\n- **paths**: \`src/**/*.ts\`\n- **forbid**: \`/console\\.log\\(/\`\n- **reason**: Use structured logger.\n`,
    );
    writeFileSync(join(root, 'src', 'app.ts'), `console.log('hi');\n`);

    const index = await loadAnchor(root);
    const issues = await checkDrift(root, index, ['src/app.ts']);
    expect(issues).toHaveLength(1);
    expect(issues[0].kind).toBe('forbidden-pattern');
  });

  it('discovers repo files while ignoring node_modules, dist, and .git', async () => {
    mkdirSync(join(root, 'src'), { recursive: true });
    mkdirSync(join(root, 'node_modules', 'pkg'), { recursive: true });
    mkdirSync(join(root, 'dist'), { recursive: true });
    writeFileSync(join(root, 'src', 'index.ts'), 'export {};');
    writeFileSync(join(root, 'node_modules', 'pkg', 'a.js'), '');
    writeFileSync(join(root, 'dist', 'index.js'), '');

    const files = await discoverRepoFiles(root);
    expect(files).toEqual(['src/index.ts']);
  });

  it('warns when an ADR or Invariant paths glob matches zero files', async () => {
    mkdirSync(join(root, '.anchor'), { recursive: true });
    mkdirSync(join(root, 'docs', 'adr'), { recursive: true });
    mkdirSync(join(root, 'src'), { recursive: true });
    writeFileSync(join(root, 'src', 'app.ts'), 'export const ok = true;\n');
    writeFileSync(
      join(root, '.anchor', 'invariants.md'),
      `## Legacy rule\n- **paths**: \`src/legacy/**\`\n- **forbid**: \`foo\`\n- **reason**: Old folder.\n`,
    );
    writeFileSync(
      join(root, 'docs', 'adr', '0001-renamed.md'),
      `---\nstatus: Accepted\npaths: src/missing/**\n---\n# Renamed Module\n`,
    );
    writeFileSync(
      join(root, 'docs', 'adr', '0002-retired.md'),
      `---\nstatus: Deprecated\npaths: src/gone/**\n---\n# Retired Module\n`,
    );

    const index = await loadAnchor(root);
    const repoFiles = await discoverRepoFiles(root);
    const stale = checkStaleScopes(index, repoFiles);
    expect(stale).toHaveLength(2);
    expect(stale.every((i) => i.kind === 'stale-scope' && i.severity === 'warn')).toBe(true);
    expect(stale.map((i) => i.rule)).toEqual(['Renamed Module', 'Legacy rule']);
  });

  it('applies more-specific sub-context glossary precedence during checkDrift', async () => {
    mkdirSync(join(root, 'src', 'billing'), { recursive: true });
    writeFileSync(
      join(root, 'GLOSSARY.md'),
      `# Root\n\n**Account**:\nGlobal account.\n_Avoid_: Profile\n`,
    );
    writeFileSync(
      join(root, 'GLOSSARY-MAP.md'),
      `# Glossary Map\n\n- [Billing](./src/billing/GLOSSARY.md): billing\n`,
    );
    writeFileSync(
      join(root, 'src', 'billing', 'GLOSSARY.md'),
      `# Billing\n\n**Account**:\nBilling account.\n_Avoid_: Wallet\n`,
    );
    writeFileSync(
      join(root, 'src', 'billing', 'charge.ts'),
      `export const userProfile = true;\nexport const userWallet = true;\n`,
    );

    const index = await loadAnchor(root);
    const issues = await checkDrift(root, index, ['src/billing/charge.ts']);
    expect(issues).toHaveLength(1);
    expect(issues[0]).toMatchObject({
      kind: 'avoided-term',
      line: 2,
      rule: 'Account',
      source: 'src/billing/GLOSSARY.md',
    });
  });

  it('rejects unsafe nested-quantifier regex patterns in invariants', async () => {
    mkdirSync(join(root, '.anchor'), { recursive: true });
    mkdirSync(join(root, 'src'), { recursive: true });
    writeFileSync(
      join(root, '.anchor', 'invariants.md'),
      `## Bad regex\n- **paths**: \`src/**\`\n- **forbid**: \`/(a+)+$/\`\n- **reason**: ReDoS test.\n`,
    );
    writeFileSync(join(root, 'src', 'app.ts'), `const x = 'aaaaaaaaaaaaaaaaaaaaaaaaa!';\n`);

    const index = await loadAnchor(root);
    await expect(checkDrift(root, index, ['src/app.ts'])).rejects.toThrow(/nested-quantifier/i);
  });

  it('reports all unsuppressed violations across multiple lines in a single file', async () => {
    mkdirSync(join(root, '.anchor'), { recursive: true });
    mkdirSync(join(root, 'src'), { recursive: true });
    writeFileSync(
      join(root, '.anchor', 'invariants.md'),
      `## No console.log\n- **paths**: \`src/**\`\n- **forbid**: \`/console\\.log\\(/\`\n- **reason**: Use logger.\n`,
    );
    writeFileSync(
      join(root, 'GLOSSARY.md'),
      `# App\n\n**Workspace**:\nTenant container.\n_Avoid_: Org\n`,
    );
    writeFileSync(
      join(root, 'src', 'multi.ts'),
      [
        `console.log('line 1');`,
        `console.log('ignored'); // anchor-ignore`,
        `console.log('line 3');`,
        `export const orgOne = 1;`,
        `export const orgTwo = 2;`,
      ].join('\n'),
    );

    const index = await loadAnchor(root);
    const issues = await checkDrift(root, index, ['src/multi.ts']);

    const forbidLines = issues.filter((i) => i.kind === 'forbidden-pattern').map((i) => i.line);
    const termLines = issues.filter((i) => i.kind === 'avoided-term').map((i) => i.line);
    expect(forbidLines).toEqual([1, 3]);
    expect(termLines).toEqual([4, 5]);
  });

  it('supports bare and rule-targeted anchor-ignore-file suppressions for require rules', async () => {
    mkdirSync(join(root, '.anchor'), { recursive: true });
    mkdirSync(join(root, 'src', 'api'), { recursive: true });
    writeFileSync(
      join(root, '.anchor', 'invariants.md'),
      [
        `## Validate API`,
        `- **paths**: \`src/api/**\``,
        `- **require**: \`z.object(\``,
        `- **reason**: Validate inputs.`,
        ``,
        `## Auth Check`,
        `- **paths**: \`src/api/**\``,
        `- **require**: \`requireAuth(\``,
        `- **reason**: Require auth.`,
      ].join('\n'),
    );

    writeFileSync(
      join(root, 'src', 'api', 'health.ts'),
      `// anchor-ignore-file\nexport const health = () => 'ok';\n`,
    );
    writeFileSync(
      join(root, 'src', 'api', 'webhook.ts'),
      `// anchor-ignore-file: Auth Check\nexport const webhook = () => 'ok';\n`,
    );

    const index = await loadAnchor(root);
    const issues = await checkDrift(root, index, ['src/api/health.ts', 'src/api/webhook.ts']);

    expect(issues).toHaveLength(1);
    expect(issues[0]).toMatchObject({
      kind: 'missing-required-pattern',
      file: 'src/api/webhook.ts',
      rule: 'Validate API',
    });
  });

  it('treats plain multi-segment /path/ patterns as literals while keeping regexes with metacharacters or flags', async () => {
    mkdirSync(join(root, '.anchor'), { recursive: true });
    mkdirSync(join(root, 'src'), { recursive: true });
    writeFileSync(
      join(root, '.anchor', 'invariants.md'),
      [
        `## No legacy route`,
        `- **paths**: \`src/**\``,
        `- **forbid**: \`/api/v1/users/\``,
        `- **reason**: Use v2 route.`,
        ``,
        `## Case-insensitive route`,
        `- **paths**: \`src/**\``,
        `- **forbid**: \`/api/v0/users/i\``,
        `- **reason**: Use v2 route.`,
        ``,
        `## Regex route`,
        `- **paths**: \`src/**\``,
        `- **forbid**: \`/api\\/v[0-9]+\\/legacy/\``,
        `- **reason**: Use v2 route.`,
      ].join('\n'),
    );
    writeFileSync(
      join(root, 'src', 'routes.ts'),
      [
        `const withoutTrailingSlash = 'api/v1/users';`,
        `const withTrailingSlash = '/api/v1/users/';`,
        `const caseInsensitive = 'API/V0/USERS';`,
        `const regexMatch = 'api/v9/legacy';`,
      ].join('\n'),
    );

    const index = await loadAnchor(root);
    const issues = await checkDrift(root, index, ['src/routes.ts']);

    expect(issues).toHaveLength(3);
    expect(issues.map((i) => ({ rule: i.rule, line: i.line }))).toEqual([
      { rule: 'No legacy route', line: 2 },
      { rule: 'Case-insensitive route', line: 3 },
      { rule: 'Regex route', line: 4 },
    ]);
  });

  it('supports multiline forbid regexes with line-number mapping and suppressions', async () => {
    mkdirSync(join(root, '.anchor'), { recursive: true });
    mkdirSync(join(root, 'src'), { recursive: true });
    writeFileSync(
      join(root, '.anchor', 'invariants.md'),
      [
        `## No empty catch`,
        `- **paths**: \`src/**\``,
        `- **forbid**: \`/catch\\s*\\([^)]*\\)\\s*\\{\\s*\\}/s\``,
        `- **reason**: Handle or log caught errors.`,
        ``,
        `## No multi-line eval`,
        `- **paths**: \`src/**\``,
        `- **forbid**: \`/eval\\([\\s\\S]*?\\)/m\``,
        `- **reason**: Never call eval.`,
      ].join('\n'),
    );
    writeFileSync(
      join(root, 'src', 'handlers.ts'),
      [
        `export function ok() {`,
        `  try { doWork(); } catch (err) {`,
        `  }`,
        `}`,
        `// anchor-ignore-next-line: No empty catch`,
        `try { doWork(); } catch (err) {`,
        `}`,
        `eval(`,
        `  '1 + 1'`,
        `);`,
      ].join('\n'),
    );

    const index = await loadAnchor(root);
    const issues = await checkDrift(root, index, ['src/handlers.ts']);

    expect(issues).toHaveLength(2);
    expect(issues[0]).toMatchObject({
      rule: 'No empty catch',
      line: 2,
    });
    expect(issues[1]).toMatchObject({
      rule: 'No multi-line eval',
      line: 8,
    });
  });
});
