import { existsSync } from 'node:fs';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { runCheck } from './cli.js';
import { loadAnchor, queryAnchor } from './indexer.js';

function assertRootExists(rootDir: string): void {
  if (!existsSync(rootDir)) {
    throw new Error(`Repository root does not exist: ${rootDir}`);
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
    version: '0.1.0',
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
      },
    },
    async ({ paths, rootDir }) => {
      try {
        const root = rootDir ?? defaultRoot;
        assertRootExists(root);
        const index = await loadAnchor(root);
        const filtered = queryAnchor(index, paths);

        return {
          content: [{ type: 'text', text: JSON.stringify(filtered, null, 2) }],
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
          .describe('Relative file paths to check. If empty, checks all repository files.'),
        rootDir: z
          .string()
          .optional()
          .describe('Repository root directory (defaults to current working directory).'),
      },
    },
    async ({ files, rootDir }) => {
      try {
        const root = rootDir ?? defaultRoot;
        assertRootExists(root);
        const issues = await runCheck(root, files);

        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify({ issueCount: issues.length, issues }, null, 2),
            },
          ],
        };
      } catch (err) {
        return errorResult(err);
      }
    },
  );

  return server;
}
