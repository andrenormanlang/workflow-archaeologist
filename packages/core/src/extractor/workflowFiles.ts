import { simpleGit } from 'simple-git';
import { AnalysisError } from '../index.js';

export type WorkflowFile = { filePath: string; content: string };

/** Reads workflow files at HEAD, so it also works on clones without a checkout. */
export async function readWorkflowFiles(repoPath: string): Promise<WorkflowFile[]> {
  try {
    const git = simpleGit(repoPath);
    const listing = await git.raw([
      'ls-tree', '--name-only', '-z', 'HEAD', '--', '.github/workflows/',
    ]);
    const files: WorkflowFile[] = [];
    for (const filePath of listing.split('\0')) {
      if (!/\.ya?ml$/.test(filePath)) continue;
      files.push({ filePath, content: await git.raw(['show', `HEAD:${filePath}`]) });
    }
    return files;
  } catch (err) {
    throw new AnalysisError('GIT_ERROR', { cause: err });
  }
}
