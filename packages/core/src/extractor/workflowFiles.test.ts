import { afterEach, describe, expect, it } from 'vitest';
import fs from 'fs';
import { readWorkflowFiles } from './workflowFiles.js';
import { commitAll, makeRepo, makeTempDir, write } from '../testUtils/tempRepo.js';

const dirs: string[] = [];
const track = (dir: string) => (dirs.push(dir), dir);

afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe('readWorkflowFiles', () => {
  it('returns only current, top-level YAML workflows as committed', async () => {
    const repo = track(makeRepo());
    write(repo, '.github/workflows/old.yml', 'name: old\n');
    commitAll(repo, 'old');
    fs.rmSync(`${repo}/.github/workflows/old.yml`);
    write(repo, '.github/workflows/a.yml', 'name: a\n');
    write(repo, '.github/workflows/b c.yaml', 'name: b\n');
    write(repo, '.github/workflows/README.md', 'docs\n');
    write(repo, '.github/workflows/nested/c.yml', 'name: c\n');
    commitAll(repo, 'new');
    write(repo, '.github/workflows/a.yml', 'name: uncommitted\n');

    expect(await readWorkflowFiles(repo)).toEqual([
      { filePath: '.github/workflows/a.yml', content: 'name: a\n' },
      { filePath: '.github/workflows/b c.yaml', content: 'name: b\n' },
    ]);
  });

  it('returns [] when there are no workflows', async () => {
    const repo = track(makeRepo());
    write(repo, 'README.md', 'hi\n');
    commitAll(repo, 'init');
    expect(await readWorkflowFiles(repo)).toEqual([]);
  });

  it('throws GIT_ERROR outside a git repository', async () => {
    await expect(readWorkflowFiles(track(makeTempDir())))
      .rejects.toMatchObject({ code: 'GIT_ERROR' });
  });
});
