#!/usr/bin/env node
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { renderPixelAnchor } from './banner.js';
import { formatIssues, initRepo, parseCheckArgs, runCheck, shouldFailCheck } from './cli.js';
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
    const parsed = parseCheckArgs(args);
    const issues = await runCheck(rootDir, parsed.files, {
      mode: parsed.mode,
      baseRef: parsed.baseRef,
    });
    console.log(formatIssues(issues));
    process.exitCode = shouldFailCheck(issues, parsed.strict) ? 1 : 0;
    return;
  }

  if (command === '--help' || command === '-h') {
    console.log(
      `anchor - Prevent AI coding agent context and decision drift\n\nUsage:\n  anchor           Start the MCP server over stdio\n  anchor mcp       Start the MCP server over stdio\n  anchor init      Scaffold GLOSSARY.md, docs/adr/, and .anchor/invariants.md\n  anchor check [--strict] [--staged | --diff [ref]] [files...]  Check files for drift`,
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
