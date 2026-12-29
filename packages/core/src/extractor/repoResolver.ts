import { simpleGit } from 'simple-git';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { AnalysisError } from '../index.js';

export type RepoSource = 'local' | 'remote';

export type GitHubRepo = { owner: string; repo: string };

export type Remote = {
  url: string;
  /** The URL without credentials, safe for logs and reports. */
  displayName: string;
  github?: GitHubRepo;
};

export type ResolvedRepo = {
  repoPath: string;
  displayName: string;
  isRemote: boolean;
  github?: GitHubRepo;
  /** Removes the temporary clone. No-op for local repos. */
  cleanup(): void;
};

const URL_REMOTE = /^(https?|ssh|git|file):\/\//i;
const SCP_REMOTE = /^(?:[\w.-]+@)([A-Za-z0-9][\w.-]*):(?!:)(.+)$/;
const GITHUB_SHORTHAND = /^[A-Za-z0-9][A-Za-z0-9-]*\/(?!\.{1,2}$)[\w.-]+$/;
const FETCH_BATCH_SIZE = 500;

function parseGitHub(host: string, repoPath: string): GitHubRepo | undefined {
  if (!/^(www\.)?github\.com$/i.test(host)) return undefined;
  const match = repoPath.match(/^\/?([^/]+)\/([^/]+?)(?:\.git)?\/?$/);
  return match ? { owner: match[1], repo: match[2] } : undefined;
}

/** Returns null if the input is not a recognised remote form. */
export function parseRemote(input: string): Remote | null {
  if (URL_REMOTE.test(input)) {
    let parsed: URL;
    try {
      parsed = new URL(input);
    } catch {
      return null;
    }
    const github = parseGitHub(parsed.hostname, parsed.pathname);
    parsed.username = '';
    parsed.password = '';
    return { url: input, displayName: parsed.href, github };
  }

  const scp = input.match(SCP_REMOTE);
  if (scp) {
    return { url: input, displayName: input, github: parseGitHub(scp[1], scp[2]) };
  }

  if (GITHUB_SHORTHAND.test(input)) {
    return parseRemote(`https://github.com/${input.replace(/\.git$/, '')}.git`);
  }

  return null;
}

function redactCredentials(text: string): string {
  return text.replace(/(\w+:\/\/)[^\s/@]+@/g, '$1');
}

async function cloneWorkflowHistory(url: string, dir: string): Promise<void> {
  // full history, but no file contents
  await simpleGit().clone(url, dir, ['--filter=blob:none', '--no-checkout']);

  // Fetch the workflow blobs now: git would otherwise fetch them one by one as
  // gitExtractor diffs them, and it reports failures there as binary files.
  const git = simpleGit(dir);
  const objects = await git.raw([
    'rev-list', '--objects', '--missing=print', 'HEAD', '--', '.github/workflows',
  ]);
  const blobs = objects
    .split('\n')
    .filter(line => line.startsWith('?')) // "?<oid>" marks a missing object
    .map(line => line.slice(1).trim());
  for (let i = 0; i < blobs.length; i += FETCH_BATCH_SIZE) {
    await git.raw([
      '-c', 'fetch.negotiationAlgorithm=noop',
      'fetch', '--no-tags', '--filter=blob:none', 'origin',
      ...blobs.slice(i, i + FETCH_BATCH_SIZE),
    ]);
  }
}

function repoNotFound(message: string): AnalysisError {
  return new AnalysisError('REPO_NOT_FOUND', {
    cause: new Error(redactCredentials(message)),
  });
}

export async function resolveRepo(
  input: string,
  source: RepoSource
): Promise<ResolvedRepo> {
  if (source === 'local') {
    const repoPath = path.resolve(input);
    if (!fs.existsSync(path.join(repoPath, '.git'))) {
      throw repoNotFound(`No git repository at ${repoPath}`);
    }
    return { repoPath, displayName: repoPath, isRemote: false, cleanup: () => {} };
  }

  const remote = parseRemote(input);
  if (!remote) {
    throw repoNotFound(`Not a git URL or GitHub owner/repo: ${input}`);
  }

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'workflow-archaeologist-'));
  const cleanup = () => {
    process.off('exit', cleanup);
    fs.rmSync(dir, { recursive: true, force: true });
  };
  process.on('exit', cleanup);

  try {
    await cloneWorkflowHistory(remote.url, dir);
  } catch (err) {
    cleanup();
    const message = err instanceof Error ? err.message : String(err);
    throw new AnalysisError('CLONE_FAILED', {
      cause: new Error(redactCredentials(message.trim())),
    });
  }

  return {
    repoPath: dir,
    displayName: remote.displayName,
    isRemote: true,
    github: remote.github,
    cleanup,
  };
}
