import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { toPosix } from './indexer.js';

const execFileAsync = promisify(execFile);
const GIT_MAX_BUFFER = 10 * 1024 * 1024;

export type CheckMode = 'all' | 'staged' | 'diff';

function validateBaseRef(ref: string): string {
  const trimmed = ref.trim();
  if (!trimmed || trimmed.startsWith('-') || /\s/.test(trimmed) || /[\x00-\x1f\x7f]/.test(trimmed)) {
    throw new Error(`Invalid git ref: "${ref}"`);
  }
  return trimmed;
}

/**
 * List repository-relative paths of files changed in git (staged or diff against ref).
 */
export async function getGitChangedFiles(
  rootDir: string,
  mode: 'staged' | 'diff',
  baseRef?: string,
): Promise<string[]> {
  try {
    await execFileAsync('git', ['rev-parse', '--is-inside-work-tree'], {
      cwd: rootDir,
      maxBuffer: GIT_MAX_BUFFER,
    });
  } catch {
    throw new Error(`Not a git repository: ${rootDir}`);
  }

  let args: string[];
  if (mode === 'staged') {
    args = ['-c', 'core.quotepath=false', 'diff', '--cached', '--name-only', '--diff-filter=ACMR', '--'];
  } else {
    const requestedRef = baseRef !== undefined ? validateBaseRef(baseRef) : 'HEAD';
    let resolvedCommit: string;
    try {
      const { stdout } = await execFileAsync(
        'git',
        ['rev-parse', '--verify', '--end-of-options', `${requestedRef}^{commit}`],
        { cwd: rootDir, maxBuffer: GIT_MAX_BUFFER },
      );
      resolvedCommit = stdout.trim();
    } catch {
      if (baseRef === undefined) {
        // Unborn HEAD (repository has no commits yet)
        return [];
      }
      throw new Error(`Failed to resolve git ref "${requestedRef}" to a commit.`);
    }
    args = ['-c', 'core.quotepath=false', 'diff', '--name-only', '--diff-filter=ACMR', resolvedCommit, '--'];
  }

  try {
    const { stdout } = await execFileAsync('git', args, {
      cwd: rootDir,
      maxBuffer: GIT_MAX_BUFFER,
    });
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
