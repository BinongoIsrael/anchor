import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { toPosix } from './indexer.js';

const execFileAsync = promisify(execFile);

export type CheckMode = 'all' | 'staged' | 'diff';

/**
 * List repository-relative paths of files changed in git (staged or diff against ref).
 */
export async function getGitChangedFiles(
  rootDir: string,
  mode: 'staged' | 'diff',
  baseRef?: string,
): Promise<string[]> {
  try {
    await execFileAsync('git', ['rev-parse', '--is-inside-work-tree'], { cwd: rootDir });
  } catch {
    throw new Error(`Not a git repository: ${rootDir}`);
  }

  const args =
    mode === 'staged'
      ? ['diff', '--cached', '--name-only', '--diff-filter=ACMR']
      : ['diff', '--name-only', '--diff-filter=ACMR', baseRef || 'HEAD'];

  try {
    const { stdout } = await execFileAsync('git', args, { cwd: rootDir });
    return stdout
      .split(/\r?\n/)
      .map((line) => toPosix(line.trim()))
      .filter(Boolean);
  } catch (err) {
    const stderr =
      typeof err === 'object' && err !== null && 'stderr' in err
        ? String((err as { stderr: unknown }).stderr)
        : '';
    const msg = err instanceof Error ? err.message : String(err);
    throw new Error(`Failed to list git changed files (${mode}): ${stderr.trim() || msg}`);
  }
}
