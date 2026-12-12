import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { runCheck, runDiscover } from './cli.js';
import { assessAnchorSetup } from './discover.js';
import { loadAnchor, queryAnchor, shapeContextResult } from './indexer.js';

export function readPackageVersion(): string {
  try {
    const pkgPath = join(dirname(fileURLToPath(import.meta.url)), '..', 'package.json');
    const pkg = JSON.parse(readFileSync(pkgPath, 'utf8')) as { version?: string };
    return pkg.version ?? '0.0.0';
  } catch {
    return '0.0.0';
  }
}

const SERVER_VERSION = readPackageVersion();

const REPO_ROOT_MARKERS = ['.git', 'package.json', '.anchor', 'GLOSSARY.md'];

function assertRootExists(rootDir: string): void {
  if (!existsSync(rootDir) || !statSync(rootDir).isDirectory()) {
    throw new Error(`Repository root is not an existing directory: ${rootDir}`);
  }
  const hasRepoMarker = REPO_ROOT_MARKERS.some((marker) => existsSync(join(rootDir, marker)));
  if (!hasRepoMarker) {
    throw new Error(
      `Directory "${rootDir}" does not appear to be a repository root (missing .git, package.json, .anchor, or GLOSSARY.md). Pass a specific repository rootDir instead of a multi-repo container directory.`,
    );
  }
}

function errorResult(err: unknown) {
  const text = err instanceof Error ? err.message : String(err);
  return {
    isError: true as const,
    content: [{ type: 'text' as const, text }],
  };
}

/**
 * Create an Anchor MCP server instance bound to a default repository root.
 */
export function createAnchorServer(defaultRoot = process.cwd()): McpServer {
  const server = new McpServer({
    name: 'anchor',
    version: SERVER_VERSION,
  });

  server.registerTool(
    'get_context',
    {
      title: 'Pre-Flight Context',
      description:
        'Fetch Terms, Decisions, and Invariants relevant to the target file paths before editing.',
      inputSchema: {
        paths: z
          .array(z.string())
          .default([])
          .describe('Relative file paths you plan to inspect or edit.'),
        rootDir: z
          .string()
          .optional()
          .describe('Repository root directory (defaults to current working directory).'),
        maxItems: z
          .number()
          .int()
          .positive()
          .optional()
          .describe('Optional maximum number of items per section when paths is empty.'),
        summaryOnly: z
          .boolean()
          .optional()
          .describe('When true and paths is empty, return compact item summaries instead of full bodies.'),
      },
    },
    async ({ paths, rootDir, maxItems, summaryOnly }) => {
      try {
        const root = rootDir ?? defaultRoot;
        assertRootExists(root);
        const index = await loadAnchor(root);
        const filtered = queryAnchor(index, paths);
        const shaped = shapeContextResult(filtered, paths, { maxItems, summaryOnly });
        const setup = assessAnchorSetup(index);
        const payload = setup.hint
          ? { ...shaped, bootstrapHint: setup.hint }
          : shaped;

        return {
          content: [{ type: 'text', text: JSON.stringify(payload) }],
        };
      } catch (err) {
        return errorResult(err);
      }
    },
  );

  server.registerTool(
    'check_drift',
    {
      title: 'Drift Check',
      description:
        'Check changed or target files against active Invariants and Glossary _Avoid_ terms.',
      inputSchema: {
        files: z
          .array(z.string())
          .default([])
          .describe('Relative file paths to check. If empty, uses mode ("all", "staged", or "diff").'),
        mode: z
          .enum(['all', 'staged', 'diff'])
          .default('all')
          .describe('Scope when files is empty: whole repo ("all"), git staged ("staged"), or git diff ("diff").'),
        baseRef: z
          .string()
          .optional()
          .describe('Optional git ref for mode="diff" (defaults to HEAD).'),
        rootDir: z
          .string()
          .optional()
          .describe('Repository root directory (defaults to current working directory).'),
      },
    },
    async ({ files, mode, baseRef, rootDir }) => {
      try {
        const root = rootDir ?? defaultRoot;
        assertRootExists(root);
        const issues = await runCheck(root, files, { mode, baseRef });

        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify({ issueCount: issues.length, issues }),
            },
          ],
        };
      } catch (err) {
        return errorResult(err);
      }
    },
  );

  server.registerTool(
    'discover_signals',
    {
      title: 'Discover Signals',
      description:
        'Scan the repository for naming collisions, invariant candidates, and architectural decision prompts.',
      inputSchema: {
        rootDir: z
          .string()
          .optional()
          .describe('Repository root directory (defaults to current working directory).'),
        maxFiles: z
          .number()
          .int()
          .positive()
          .default(200)
          .describe('Maximum number of source files to scan (defaults to 200).'),
      },
    },
    async ({ rootDir, maxFiles }) => {
      try {
        const root = rootDir ?? defaultRoot;
        assertRootExists(root);
        const report = await runDiscover(root, { maxFiles });

        return {
          content: [{ type: 'text', text: JSON.stringify(report) }],
        };
      } catch (err) {
        return errorResult(err);
      }
    },
  );

  return server;
}
