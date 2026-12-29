import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';

export function git(cwd: string, ...args: string[]): string {
  return execFileSync(
    'git',
    ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args],
    { cwd, encoding: 'utf-8', stdio: 'pipe' }
  );
}

export function makeTempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'wa-test-'));
}

export function makeRepo(): string {
  const dir = makeTempDir();
  git(dir, 'init', '-q');
  // lets file:// clones honour --filter, as hosted remotes do
  git(dir, 'config', 'uploadpack.allowFilter', 'true');
  git(dir, 'config', 'uploadpack.allowAnySHA1InWant', 'true');
  return dir;
}

export function write(repo: string, file: string, content: string): void {
  const full = path.join(repo, file);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, content);
}

export function commitAll(repo: string, message: string): void {
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', message);
}
