import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { checkDrift, discoverRepoFiles } from './drift.js';
import { loadAnchor, queryAnchor } from './indexer.js';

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
      const root = rootDir ?? defaultRoot;
      const index = await loadAnchor(root);
      const filtered = queryAnchor(index, paths);

      return {
        content: [
          {
            type: 'text',
            text: JSON.stringify(filtered, null, 2),
          },
        ],
      };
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
      const root = rootDir ?? defaultRoot;
      const index = await loadAnchor(root);
      const targetFiles = files.length > 0 ? files : await discoverRepoFiles(root);
      const issues = await checkDrift(root, index, targetFiles);

      return {
        content: [
          {
            type: 'text',
            text: JSON.stringify({ issueCount: issues.length, issues }, null, 2),
          },
        ],
      };
    },
  );

  return server;
}
