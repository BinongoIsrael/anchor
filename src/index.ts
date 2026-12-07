#!/usr/bin/env node
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { renderPixelAnchor } from './banner.js';
import { formatIssues, initRepo, runCheck, shouldFailCheck } from './cli.js';
import { createAnchorServer } from './server.js';

async function main(): Promise<void> {
  const [, , command, ...args] = process.argv;
  const rootDir = process.cwd();

  if (command === 'init') {
    const created = await initRepo(rootDir);
    console.log(`\n${renderPixelAnchor()}\n`);
    if (created.length === 0) {
      console.log('Anchor already initialized; no files overwritten.');
    } else {
      console.log(`Initialized Anchor:\n${created.map((f) => `- ${f}`).join('\n')}`);
    }
    return;
  }

  if (command === 'check') {
    const strict = args.includes('--strict');
    const files = args.filter((a) => a !== '--strict');
    const issues = await runCheck(rootDir, files);
    console.log(formatIssues(issues));
    process.exitCode = shouldFailCheck(issues, strict) ? 1 : 0;
    return;
  }

  if (command === '--help' || command === '-h') {
    console.log(
      `anchor - Prevent AI coding agent context and decision drift\n\nUsage:\n  anchor           Start the MCP server over stdio\n  anchor mcp       Start the MCP server over stdio\n  anchor init      Scaffold GLOSSARY.md, docs/adr/, and .anchor/invariants.md\n  anchor check [--strict] [files...]  Check files (or whole repo) for drift`,
    );
    return;
  }

  if (!command || command === 'mcp') {
    const server = createAnchorServer(rootDir);
    const transport = new StdioServerTransport();
    await server.connect(transport);
    return;
  }

  console.error(`Unknown command: ${command}\nRun "anchor --help" for usage.`);
  process.exitCode = 1;
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
