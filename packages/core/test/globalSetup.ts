import { execFileSync } from 'child_process';
import { fileURLToPath } from 'url';

/** Generates the git repository that the gitExtractor tests read. */
export default function setup(): void {
  const script = fileURLToPath(new URL('./fixtures/setup.sh', import.meta.url));
  execFileSync('bash', [script], { stdio: 'pipe' });
}
