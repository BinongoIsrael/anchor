import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadAnchor, queryAnchor, matchesGlob } from '../src/indexer.js';

describe('matchesGlob', () => {
  it('matches wildcard and double-star globs', () => {
    expect(matchesGlob('src/api/users.ts', 'src/api/**')).toBe(true);
    expect(matchesGlob('src/ui/Button.tsx', 'src/api/**')).toBe(false);
    expect(matchesGlob('src/api/v1/users.ts', 'src/**/*.ts')).toBe(true);
    expect(matchesGlob('README.md', '**/*')).toBe(true);
  });

  it('normalizes Windows backslashes', () => {
    expect(matchesGlob('src\\api\\users.ts', 'src/api/**')).toBe(true);
  });
});

describe('loadAnchor', () => {
  let root: string;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'anchor-test-'));
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it('parses GLOSSARY.md terms and _Avoid_ synonyms', async () => {
    writeFileSync(
      join(root, 'GLOSSARY.md'),
      `# App\n\n## Language\n\n**Anchor**:\nThe authoritative set of rules.\n_Avoid_: Brain, memory\n\n**Invariant**:\nA checkable rule.\n_Avoid_: Guideline\n`,
    );

    const index = await loadAnchor(root);
    expect(index.terms).toHaveLength(2);
    expect(index.terms[0]).toMatchObject({
      name: 'Anchor',
      definition: 'The authoritative set of rules.',
      avoid: ['Brain', 'memory'],
      source: 'GLOSSARY.md',
    });
    expect(index.terms[1]).toMatchObject({
      name: 'Invariant',
      avoid: ['Guideline'],
    });
  });

  it('parses same-line definitions and stops at next heading', async () => {
    writeFileSync(
      join(root, 'GLOSSARY.md'),
      `# App\n\n## Language\n\n**Term**: Inline definition.\n\n## Other Section\n\nShould not be part of Term.\n`,
    );

    const index = await loadAnchor(root);
    expect(index.terms).toHaveLength(1);
    expect(index.terms[0]).toMatchObject({
      name: 'Term',
      definition: 'Inline definition.',
      avoid: [],
    });
  });

  it('parses docs/adr/*.md decisions with multi-line Decision and YAML list frontmatter', async () => {
    mkdirSync(join(root, 'docs', 'adr'), { recursive: true });
    writeFileSync(
      join(root, 'docs', 'adr', '0001-use-zod.md'),
      `---\nstatus: "Accepted"\npaths:\n  - src/api/**\n  - src/schemas/**\n---\n# Use Zod for Runtime Validation\n\n## Decision\n\nFirst line of decision.\nSecond line of decision.\n\n## Consequences\n\nLater section.\n`,
    );

    const index = await loadAnchor(root);
    expect(index.decisions).toHaveLength(1);
    expect(index.decisions[0]).toMatchObject({
      id: '0001-use-zod',
      title: 'Use Zod for Runtime Validation',
      status: 'Accepted',
      paths: ['src/api/**', 'src/schemas/**'],
      source: 'docs/adr/0001-use-zod.md',
    });
    expect(index.decisions[0].summary).toContain('First line of decision. Second line of decision.');
    expect(index.decisions[0].summary).not.toContain('Later section');
  });

  it('parses .anchor/invariants.md rules', async () => {
    mkdirSync(join(root, '.anchor'), { recursive: true });
    writeFileSync(
      join(root, '.anchor', 'invariants.md'),
      `# Invariants\n\n## No direct DB in UI\n- **paths**: \`src/ui/**\`\n- **forbid**: \`../db\`, \`prisma.\`\n- **reason**: UI must call service hooks.\n\n## Require Zod in API\n- **paths**: \`src/api/**\`\n- **require**: \`z.object(\`\n- **reason**: Validate all inputs.\n`,
    );

    const index = await loadAnchor(root);
    expect(index.invariants).toHaveLength(2);
    expect(index.invariants[0]).toMatchObject({
      name: 'No direct DB in UI',
      paths: ['src/ui/**'],
      forbid: ['../db', 'prisma.'],
      require: [],
      severity: 'error',
      reason: 'UI must call service hooks.',
    });
    expect(index.invariants[1]).toMatchObject({
      name: 'Require Zod in API',
      paths: ['src/api/**'],
      require: ['z.object('],
      severity: 'error',
    });
  });

  it('parses optional severity field on invariants', async () => {
    mkdirSync(join(root, '.anchor'), { recursive: true });
    writeFileSync(
      join(root, '.anchor', 'invariants.md'),
      `## Soft rule\n- **paths**: \`src/**\`\n- **severity**: warn\n- **forbid**: \`TODO\`\n- **reason**: Avoid lingering TODOs.\n`,
    );

    const index = await loadAnchor(root);
    expect(index.invariants[0].severity).toBe('warn');
  });

  it('filters context by target paths via queryAnchor', async () => {
    mkdirSync(join(root, '.anchor'), { recursive: true });
    writeFileSync(
      join(root, '.anchor', 'invariants.md'),
      `## UI rule\n- **paths**: \`src/ui/**\`\n- **forbid**: \`prisma.\`\n- **reason**: No DB in UI.\n\n## API rule\n- **paths**: \`src/api/**\`\n- **require**: \`z.object(\`\n- **reason**: Validate inputs.\n`,
    );

    const index = await loadAnchor(root);
    const filtered = queryAnchor(index, ['src/ui/Card.tsx']);
    expect(filtered.invariants.map((i) => i.name)).toEqual(['UI rule']);
  });

  it('excludes Deprecated and Superseded Decisions from queryAnchor by default', async () => {
    mkdirSync(join(root, 'docs', 'adr'), { recursive: true });
    writeFileSync(
      join(root, 'docs', 'adr', '0001-old.md'),
      `---\nstatus: Deprecated\n---\n# Old Approach\n`,
    );
    writeFileSync(
      join(root, 'docs', 'adr', '0002-replaced.md'),
      `---\nstatus: Superseded by ADR-0003\n---\n# Replaced Approach\n`,
    );
    writeFileSync(
      join(root, 'docs', 'adr', '0003-current.md'),
      `---\nstatus: Accepted\n---\n# Current Approach\n`,
    );

    const index = await loadAnchor(root);
    expect(queryAnchor(index, []).decisions.map((d) => d.id)).toEqual(['0003-current']);
    expect(queryAnchor(index, [], { includeRetired: true }).decisions).toHaveLength(3);
  });

  it('loads GLOSSARY-MAP.md sub-contexts with folder scoping and precedence', async () => {
    mkdirSync(join(root, 'src', 'billing', 'docs', 'adr'), { recursive: true });
    writeFileSync(
      join(root, 'GLOSSARY.md'),
      `# Root\n\n**Account**:\nGlobal account.\n_Avoid_: Profile\n`,
    );
    writeFileSync(
      join(root, 'GLOSSARY-MAP.md'),
      `# Glossary Map\n\n## Contexts\n\n- [Billing](./src/billing/GLOSSARY.md): invoices and payments\n`,
    );
    writeFileSync(
      join(root, 'src', 'billing', 'GLOSSARY.md'),
      `# Billing\n\n**Account**:\nBilling ledger account.\n_Avoid_: Wallet\n`,
    );
    writeFileSync(
      join(root, 'src', 'billing', 'docs', 'adr', '0001-cents.md'),
      `---\nstatus: Accepted\n---\n# Store Money in Cents\n`,
    );

    const index = await loadAnchor(root);
    const billingContext = queryAnchor(index, ['src/billing/pay.ts']);
    expect(billingContext.terms).toHaveLength(1);
    expect(billingContext.terms[0]).toMatchObject({
      name: 'Account',
      definition: 'Billing ledger account.',
      avoid: ['Wallet'],
      source: 'src/billing/GLOSSARY.md',
    });
    expect(billingContext.decisions.map((d) => d.title)).toEqual(['Store Money in Cents']);

    const otherContext = queryAnchor(index, ['src/orders/cart.ts']);
    expect(otherContext.terms).toHaveLength(1);
    expect(otherContext.terms[0].avoid).toEqual(['Profile']);
    expect(otherContext.decisions).toHaveLength(0);
  });

  it('strips backticks and quotes from _Avoid_ terms in GLOSSARY.md', async () => {
    writeFileSync(
      join(root, 'GLOSSARY.md'),
      `# App\n\n**Workspace**:\nA customer container.\n_Avoid_: \`Org\`, "Tenant", 'Account'\n`,
    );

    const index = await loadAnchor(root);
    expect(index.terms).toHaveLength(1);
    expect(index.terms[0].avoid).toEqual(['Org', 'Tenant', 'Account']);
  });

  it('rejects GLOSSARY-MAP.md links that traverse outside rootDir', async () => {
    const outerDir = mkdtempSync(join(tmpdir(), 'anchor-outer-'));
    try {
      writeFileSync(
        join(outerDir, 'GLOSSARY.md'),
        `# Secret\n\n**Leak**:\nOutside root.\n_Avoid_: Escape\n`,
      );
      const repoDir = join(outerDir, 'repo');
      mkdirSync(repoDir, { recursive: true });
      writeFileSync(
        join(repoDir, 'GLOSSARY-MAP.md'),
        `# Map\n\n- [Outside](../GLOSSARY.md)\n- [Abs](${join(outerDir, 'GLOSSARY.md').replace(/\\/g, '/')})\n`,
      );

      const index = await loadAnchor(repoDir);
      expect(index.terms).toHaveLength(0);
    } finally {
      rmSync(outerDir, { recursive: true, force: true });
    }
  });
});
