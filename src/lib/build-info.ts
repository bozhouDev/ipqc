/**
 * 构建信息解析（提交号 + 构建时间）：
 * 由 next.config.ts 在构建时计算并内联，供 /api/version 返回核对线上版本。
 */
import fs from 'node:fs';
import path from 'node:path';

export const UNKNOWN_COMMIT = 'unknown';

const COMMIT_RE = /^[0-9a-f]{7,40}$/i;

const COMMIT_ENV_KEYS = [
  'GIT_COMMIT_SHA',
  'SOURCE_COMMIT',
  'VERCEL_GIT_COMMIT_SHA',
  'CF_PAGES_COMMIT_SHA',
  'GITHUB_SHA',
] as const;

export interface BuildInfo {
  commit: string;
  builtAt: string;
}

function normalizeCommit(value: string | null | undefined): string | null {
  const text = (value ?? '').trim();
  return COMMIT_RE.test(text) ? text.toLowerCase() : null;
}

function readText(file: string): string | null {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch {
    return null;
  }
}

export function readGitCommit(rootDir: string): string | null {
  try {
    let gitDir = path.join(rootDir, '.git');
    const stat = fs.statSync(gitDir, { throwIfNoEntry: false });
    if (!stat) return null;
    if (stat.isFile()) {
      const pointer = readText(gitDir)?.match(/^gitdir:\s*(.+)$/m)?.[1];
      if (!pointer) return null;
      gitDir = path.resolve(rootDir, pointer.trim());
    }
    const head = readText(path.join(gitDir, 'HEAD'))?.trim();
    if (!head) return null;
    const ref = head.match(/^ref:\s*(.+)$/)?.[1]?.trim();
    if (!ref) return normalizeCommit(head);

    const common = readText(path.join(gitDir, 'commondir'))?.trim();
    const refDirs = common ? [gitDir, path.resolve(gitDir, common)] : [gitDir];
    for (const dir of refDirs) {
      const loose = normalizeCommit(readText(path.join(dir, ref)));
      if (loose) return loose;
      const packed = readText(path.join(dir, 'packed-refs'));
      for (const line of packed?.split('\n') ?? []) {
        const [sha, name] = line.trim().split(/\s+/);
        if (name === ref) {
          const commit = normalizeCommit(sha);
          if (commit) return commit;
        }
      }
    }
    return null;
  } catch {
    return null;
  }
}

export function resolveBuildInfo(
  env: Record<string, string | undefined>,
  rootDir: string,
  now: Date = new Date()
): BuildInfo {
  let commit: string | null = null;
  for (const key of COMMIT_ENV_KEYS) {
    commit = normalizeCommit(env[key]);
    if (commit) break;
  }
  return {
    commit: commit ?? readGitCommit(rootDir) ?? UNKNOWN_COMMIT,
    builtAt: now.toISOString(),
  };
}
