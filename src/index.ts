#!/usr/bin/env node
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { renderPixelAnchor } from './banner.js';
import {
  formatDiscoveryReport,
  formatIssues,
  formatIssuesJson,
  formatIssuesSarif,
  initRepo,
  parseCheckArgs,
  parseDiscoverArgs,
  parseInitArgs,
  runCheck,
  runDiscover,
  shouldFailCheck,
} from './cli.js';
import { createAnchorServer, readPackageVersion } from './server.js';

async function main(): Promise<void> {
  const [, , command, ...args] = process.argv;
  const rootDir = process.cwd();

  if (command === '--version' || command === '-v') {
    console.log(readPackageVersion());
    return;
  }

  if (command === 'init') {
    if (args.includes('--help') || args.includes('-h')) {
      console.log(
        `Usage:\n  anchor init [--dir <path>]\n\nScaffold GLOSSARY.md, docs/adr/, and .anchor/invariants.md.`,
      );
      return;
    }
    const parsed = parseInitArgs(args);
    const created = await initRepo(parsed.rootDir ?? rootDir);
    console.log(`\n${renderPixelAnchor()}\n`);
    if (created.length === 0) {
      console.log('Anchor already initialized; no files overwritten.');
    } else {
      console.log(`Initialized Anchor:\n${created.map((f) => `- ${f}`).join('\n')}`);
      console.log('\nNext step: run "anchor discover" to scan your repo for suggested Terms, Decisions, and Invariants.');
    }
    return;
  }

  if (command === 'discover') {
    if (args.includes('--help') || args.includes('-h')) {
      console.log(
        `Usage:\n  anchor discover [--dir <path>] [--json] [--max-files N]\n\nScan the repository for suggested Terms, Decisions, and Invariants.`,
      );
      return;
    }
    const parsed = parseDiscoverArgs(args);
    const report = await runDiscover(parsed.rootDir ?? rootDir, { maxFiles: parsed.maxFiles });
    console.log(formatDiscoveryReport(report, parsed.format));
    return;
  }

  if (command === 'check') {
    if (args.includes('--help') || args.includes('-h')) {
      console.log(
        `Usage:\n  anchor check [--dir <path>] [--strict] [--json | --sarif] [--staged | --diff[=<ref>]] [files...]\n\nCheck files for drift against active Terms, Decisions, and Invariants.`,
      );
      return;
    }
    const parsed = parseCheckArgs(args, rootDir);
    const issues = await runCheck(parsed.rootDir ?? rootDir, parsed.files, {
      mode: parsed.mode,
      baseRef: parsed.baseRef,
    });
    const output =
      parsed.format === 'json'
        ? formatIssuesJson(issues)
        : parsed.format === 'sarif'
          ? formatIssuesSarif(issues)
          : formatIssues(issues);
    console.log(output);
    process.exitCode = shouldFailCheck(issues, parsed.strict) ? 1 : 0;
    return;
  }

  if (command === '--help' || command === '-h') {
    console.log(
      `anchor - Prevent AI coding agent context and decision drift\n\nUsage:\n  anchor           Start the MCP server over stdio\n  anchor mcp       Start the MCP server over stdio\n  anchor init [--dir <path>]      Scaffold GLOSSARY.md, docs/adr/, and .anchor/invariants.md\n  anchor discover [--dir <path>] [--json] [--max-files N]  Scan repo for suggested Terms, Decisions, and Invariants\n  anchor check [--dir <path>] [--strict] [--json | --sarif] [--staged | --diff[=<ref>]] [files...]  Check files for drift\n  anchor --version, -v            Print version`,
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
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
