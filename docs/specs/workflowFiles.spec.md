# workflowFiles.spec

Module: `workflowFiles`

## Purpose

Read the current workflow files of a repository so `riskDetector` can scan them.

## Inputs

- `repoPath: string` — absolute path to a local git directory.

## Outputs

`WorkflowFile[]` — `{ filePath: string; content: string }` for each
`.github/workflows/*.yml` and `*.yaml` file at `HEAD`.

## Behavioral rules

- Read from `HEAD`, not the working tree: remote clones have no checkout.
  For local repos this means uncommitted changes are not scanned.
- Files deleted or renamed away in the past are not returned.
- Files in subdirectories are ignored, as GitHub Actions does not run them.

## Errors & edge cases

- No workflow directory → `[]`.
- Git failure → `AnalysisError('GIT_ERROR', { cause })`.

## Acceptance criteria (tests)

1. Returns current `.yml` and `.yaml` files with their content.
2. Excludes deleted, nested and non-YAML files.
3. Ignores uncommitted changes.
4. No workflows → `[]`.
5. Not a git repository → `GIT_ERROR`.
