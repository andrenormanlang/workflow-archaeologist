import { afterEach, describe, expect, it } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { pathToFileURL } from 'url';
import { parseRemote, resolveRepo } from './repoResolver.js';
import { extractWorkflowCommits } from './gitExtractor.js';
import { commitAll, git, makeRepo, write } from '../testUtils/tempRepo.js';

const CI = '.github/workflows/ci.yml';
const dirs: string[] = [];
const track = (dir: string) => (dirs.push(dir), dir);

afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function sourceRepo(): string {
  const repo = track(makeRepo());
  write(repo, CI, 'name: one\n');
  write(repo, 'big.txt', 'not a workflow\n');
  commitAll(repo, 'Add CI');
  write(repo, CI, 'name: two\n');
  commitAll(repo, 'Change CI');
  return repo;
}

const tempClones = () =>
  fs.readdirSync(os.tmpdir()).filter(d => d.startsWith('workflow-archaeologist-')).sort();

describe('parseRemote', () => {
  const github = { owner: 'octo', repo: 'my.repo' };

  it.each([
    'https://github.com/octo/my.repo',
    'https://github.com/octo/my.repo.git',
    'https://github.com/octo/my.repo/',
    'ssh://git@github.com/octo/my.repo.git',
    'git@github.com:octo/my.repo.git',
    'octo/my.repo',
  ])('infers GitHub owner and repo from %s', input => {
    expect(parseRemote(input)?.github).toEqual(github);
  });

  it('expands shorthand to a GitHub URL', () => {
    expect(parseRemote('octo/my.repo')?.url).toBe('https://github.com/octo/my.repo.git');
  });

  it.each(['https://gitlab.com/octo/repo.git', 'git@gitlab.com:octo/repo.git'])(
    'does not infer GitHub details for %s',
    input => {
      expect(parseRemote(input)).toMatchObject({ url: input });
      expect(parseRemote(input)?.github).toBeUndefined();
    }
  );

  it.each([
    '.', '..', './a/b', '../repo', '/abs/repo', 'a/b/c', 'octo/..', 'repo',
    'ext::sh -c whoami', '--upload-pack=x/y', '-a/b',
  ])('does not treat %s as a remote', input => {
    expect(parseRemote(input)).toBeNull();
  });

  it('strips credentials from displayName', () => {
    const remote = parseRemote('https://user:s3cret@github.com/octo/repo.git');
    expect(remote?.displayName).toBe('https://github.com/octo/repo.git');
  });
});

describe('resolveRepo', () => {
  it('resolves a local repo to its absolute path', async () => {
    const repo = sourceRepo();
    const resolved = await resolveRepo(path.relative(process.cwd(), repo), 'local');
    expect(resolved).toMatchObject({ repoPath: repo, displayName: repo, isRemote: false });
  });

  it.each(['/nonexistent/repo', 'octo/repo', 'https://github.com/octo/repo'])(
    'throws REPO_NOT_FOUND for local %s',
    async input => {
      const err = await resolveRepo(input, 'local').catch(e => e);
      expect(err.code).toBe('REPO_NOT_FOUND');
      expect(err.cause.message).toContain('No git repository at');
    }
  );

  it.each(['./repo', 'repo', 'ext::sh -c whoami'])(
    'throws REPO_NOT_FOUND for remote %s',
    async input => {
      const err = await resolveRepo(input, 'remote').catch(e => e);
      expect(err.code).toBe('REPO_NOT_FOUND');
      expect(err.cause.message).toContain('Not a git URL');
    }
  );

  it('never deletes a local repo on cleanup', async () => {
    const repo = sourceRepo();
    (await resolveRepo(repo, 'local')).cleanup();
    expect(fs.existsSync(path.join(repo, CI))).toBe(true);
  });

  it('clones a remote with workflow blobs only, then cleans up', async () => {
    const source = sourceRepo();
    const resolved = await resolveRepo(pathToFileURL(source).href, 'remote');
    try {
      expect(resolved.isRemote).toBe(true);

      const missing = git(
        resolved.repoPath, 'rev-list', '--objects', '--missing=print', 'HEAD'
      ).split('\n').filter(l => l.startsWith('?')).map(l => l.slice(1));
      expect(missing).toEqual([git(source, 'rev-parse', 'HEAD:big.txt').trim()]);

      expect(await extractWorkflowCommits(resolved.repoPath))
        .toEqual(await extractWorkflowCommits(source));
    } finally {
      resolved.cleanup();
    }
    expect(fs.existsSync(resolved.repoPath)).toBe(false);
    expect(() => resolved.cleanup()).not.toThrow();
  });

  it('clones a remote that has no workflows', async () => {
    const repo = track(makeRepo());
    write(repo, 'README.md', 'hi\n');
    commitAll(repo, 'init');
    const resolved = await resolveRepo(pathToFileURL(repo).href, 'remote');
    try {
      expect(await extractWorkflowCommits(resolved.repoPath)).toEqual([]);
    } finally {
      resolved.cleanup();
    }
  });

  it('throws CLONE_FAILED and leaves no temp directory', async () => {
    const before = tempClones();
    await expect(resolveRepo('file:///nonexistent/repo', 'remote'))
      .rejects.toMatchObject({ code: 'CLONE_FAILED' });
    expect(tempClones()).toEqual(before);
  });

  it('redacts URL credentials from clone errors', async () => {
    // port 1 refuses connections, so this fails without leaving the machine
    const err = await resolveRepo('http://user:s3cret@127.0.0.1:1/o/r.git', 'remote').catch(e => e);
    expect(err.code).toBe('CLONE_FAILED');
    expect(err.cause.message).toContain('127.0.0.1');
    expect(err.cause.message).not.toContain('s3cret');
  });
});
