# Workflow Archaeologist

[![CI](https://github.com/andrenormanlang/workflow-archaeologist/actions/workflows/ci.yml/badge.svg)](https://github.com/andrenormanlang/workflow-archaeologist/actions/workflows/ci.yml)

Workflow Archaeologist analyses a repository's Git history and reverse-engineers
the reasons behind CI/workflow configuration choices.

> "This 45-minute timeout was added after a flaky Selenium test in March 2026,
> commit abc123. It is likely safe to reduce it now."

Built for teams that inherit pipelines without institutional memory of past
decisions — it reduces time spent investigating CI issues and supports informed
configuration changes.

---

## Monorepo structure

```bash
workflow-archaeologist/
├── packages/
│   ├── core/        — engine: git extraction, AI analysis, risk detection
│   └── cli/         — CLI consumer of the core engine
├── .github/
│   └── workflows/   — CI: build and tests
├── docs/
│   └── specs/       — spec-driven module contracts
├── turbo.json
└── pnpm-workspace.yaml
```

## Getting started

**Prerequisites:** Node.js 22+, pnpm 8+

```bash
pnpm install
pnpm build
```

Set your Anthropic API key, either by exporting `ANTHROPIC_API_KEY` or with a
`.env` file:

```bash
cp .env.example .env   # then fill in ANTHROPIC_API_KEY
```

Make the `dig` command available everywhere, by linking it into a folder on your
`PATH`:

```bash
ln -s "$PWD/packages/cli/bin/dig.js" ~/.local/bin/dig
```

> `dig` is also the name of a common DNS lookup tool. If you use that one, link this
> under another name, such as `~/.local/bin/wa-dig`.

Analyse a repository on your computer:

```bash
dig local ./path/to/repo
```

Or a remote one, by URL, SSH address or GitHub shorthand:

```bash
dig remote https://gitlab.com/group/repo.git
dig remote git@github.com:owner/private-repo.git
dig remote owner/repo
```

The report is saved in the folder you run `dig` from. The command loads the `.env`
file of this project, whichever folder that is.

Remote repositories are cloned to a temp directory (full history, but only
workflow file contents) and removed afterwards. Private repositories use your
existing git credentials or SSH keys. For GitHub remotes, `--github-token` is
enough to enable PR enrichment; the owner and repo are inferred.

AI results are cached in `~/.cache/workflow-archaeologist/cache.db` (or under
`$XDG_CACHE_HOME`), so re-runs only pay for new commits, and a failed run picks up
where it stopped. Use `--no-cache` to re-analyse everything.

Reports are Markdown by default. `--format pdf` needs Chrome, which Puppeteer
downloads during `pnpm install`. If it reports that Chrome is missing, run
`npx puppeteer browsers install chrome` in `packages/cli`. With the current
Puppeteer version that download fails on Node.js 26 but works on 22, or you can
point `PUPPETEER_EXECUTABLE_PATH` at an existing Chrome.

Risk flags are based on the workflow files at `HEAD`, so uncommitted changes
are not included.

### Options

| Option | Description |
| --- | --- |
| `--format <format>` | `md` (default) or `pdf` |
| `--output <path>` | Report path (default: `report.md` or `report.pdf`) |
| `--max-commits <number>` | Maximum workflow changes to analyse (default: 50) |
| `--github-token <token>` | Adds pull request context from GitHub |
| `--github-owner <owner>`, `--github-repo <repo>` | `dig local` only: needed with a token. Inferred for GitHub remotes |
| `--anthropic-key <key>` | Overrides `ANTHROPIC_API_KEY` |
| `--no-cache` | Re-analyses everything and replaces cached results |

### Cost

Each workflow change that isn't cached takes one request to `claude-sonnet-5-6`,
typically around one US cent at December 2026 prices. A commit that changes several
workflow files counts once per file. Use `--max-commits` to limit a first run.

---

## Development

This project follows a **spec-driven** workflow — every module has a written
spec in `docs/specs/` before any implementation is written. Tests are written
against the spec, then the implementation is written to pass the tests.

```bash
spec → review → tests → implement → review → merge
```

### Running tests

```bash
# all packages
pnpm test

# core engine only
pnpm --filter @workflow-archaeologist/core run test
```

### Building

```bash
pnpm build
```

### Contributing changes

`main` is protected: changes go through a pull request, and CI must pass on
Node.js 22 and 26. CI doesn't download Chrome, so check PDF output locally.

---

## Implementation status

| Module | Spec | Tests | Implementation |
| --- | --- | --- | --- |
| `gitExtractor` | ✅ | ✅ | ✅ |
| `repoResolver` | ✅ | ✅ | ✅ |
| `workflowFiles` | ✅ | ✅ | ✅ |
| `riskDetector` | ✅ | ✅ | ✅ |
| `githubEnricher` | ✅ | ✅ | ✅ |
| `analyzer` | ✅ | ✅ | ✅ |
| `cache/db` | ✅ | ✅ | ✅ |
| `assembler` | ✅ | ✅ | ✅ |
| `cli reporter` | ⬜ | ⬜ | ✅ |

---

## Roadmap

1. ~~**`githubEnricher`**~~ — ✅ done
2. ~~**`analyzer`**~~ — ✅ done
3. ~~**`cache/db`**~~ — ✅ done
4. ~~**Report renderer**~~ — ✅ done (spec and tests still to be written)
5. **GitHub App** — post analysis comments automatically on PRs that touch
   `.github/workflows/`.

---

## Specs

Module contracts live in `docs/specs/`. Each spec defines inputs, outputs,
behavioral rules, error cases, and acceptance criteria before any code is
written.

- [gitExtractor.spec.md](docs/specs/gitExtractor.spec.md)
- [repoResolver.spec.md](docs/specs/repoResolver.spec.md)
- [workflowFiles.spec.md](docs/specs/workflowFiles.spec.md)
- [riskDetector.spec.md](docs/specs/riskDetector.spec.md)
- [githubEnricher.spec.md](docs/specs/githubEnricher.spec.md)
- [analyzer.spec.md](docs/specs/analyzer.spec.md)
- [cache-db.spec.md](docs/specs/cache-db.spec.md)
- [assembler.spec.md](docs/specs/assembler.spec.md)

---

## Tech stack

| Concern | Library |
| --- | --- |
| Git traversal | `simple-git` |
| GitHub API | `@octokit/rest` |
| AI reasoning | `@anthropic-ai/sdk` |
| YAML parsing | `js-yaml` |
| Local cache | `sql.js` |
| PDF export | `puppeteer` |
| CLI framework | `commander` |
| Tests | `vitest` |
| Build | `turbo` + `tsc` |
| CI | GitHub Actions |
