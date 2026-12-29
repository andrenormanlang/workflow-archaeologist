# repoResolver.spec

Module: `repoResolver`

## Purpose

Turn a user-supplied repository reference (local path or remote) into a local
git directory that the rest of the pipeline can read.

## Inputs

- `input: string` — one of:
  - a local path
  - a remote URL: `https://`, `http://`, `ssh://`, `git://` or `file://`
  - an scp-style SSH address: `git@host:owner/repo.git`
  - GitHub shorthand: `owner/repo`

## Outputs

```ts
type ResolvedRepo = {
  repoPath: string;      // absolute path to a local git directory
  displayName: string;   // for logs and reports; never contains credentials
  isRemote: boolean;
  github?: { owner: string; repo: string };  // remote github.com repos only
  cleanup(): void;       // removes the temp clone; no-op for local repos
};
```

## Behavioral rules

- An existing local path always wins over GitHub shorthand.
- Input that matches no remote form is treated as a local path. It is not
  validated here; `gitExtractor` reports `REPO_NOT_FOUND`.
- Remotes are cloned to a temp directory with
  `--filter=blob:none --no-checkout`: full history, no file contents. Shallow
  clones are not used because history is what is being analysed.
- All historical blobs under `.github/workflows` are then fetched in batches.
  `gitExtractor` reports a failed `git show` as `BINARY_FILE_SKIPPED`, so a
  network failure during lazy fetching would otherwise be silent.
- Authentication is left to the user's git configuration (credential helper,
  SSH keys). The GitHub API token is never placed in the clone URL.
- `cleanup()` is idempotent and also runs on process exit.

## Errors & edge cases

- Clone or fetch failure → remove the temp directory and throw
  `AnalysisError('CLONE_FAILED', { cause })`. Credentials embedded in the URL
  are redacted from the cause's message.
- Other transports (e.g. `ext::`) are never passed to git.

## Acceptance criteria (tests)

1. URL, scp-style and shorthand inputs are recognised as remotes.
2. `github` is inferred for github.com only.
3. Existing local path wins over shorthand; other input is local.
4. `ext::` and option-like input are not treated as remotes.
5. Credentials do not appear in `displayName` or in clone errors.
6. A remote clone yields the same commits as the source repo, with workflow
   blobs present and other blobs absent.
7. `cleanup()` removes a clone, is idempotent, and never touches a local repo.
8. Failed clone → `CLONE_FAILED`, with no temp directory left behind.
