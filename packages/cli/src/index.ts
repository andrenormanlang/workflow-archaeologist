import { Command } from "commander";
import fs from "fs";
import os from "os";
import path from "path";
import { fileURLToPath } from "url";
import {
  extractWorkflowCommits,
  enrichCommits,
  analyzeCommits,
  detectRisks,
  assembleReport,
  createCache,
  decisionCacheKey,
  readWorkflowFiles,
  resolveRepo,
  AnalysisError,
} from "@workflow-archaeologist/core";
import { generateMarkdown } from "./reporter/markdown.js";
import { generatePdf } from "./reporter/pdf.js";
import type {
  Cache,
  Decision,
  EnrichedCommit,
  RepoSource,
  ResolvedRepo,
} from "@workflow-archaeologist/core";

// Load this project's .env, so dig works from any folder. Variables that are
// already set take precedence.
const ENV_PATH = fileURLToPath(new URL("../../../.env", import.meta.url));
if (fs.existsSync(ENV_PATH)) process.loadEnvFile(ENV_PATH);

// Fail on missing credentials instead of prompting in the middle of a run.
process.env.GIT_TERMINAL_PROMPT ??= "0";

// Exit normally on interruption so temporary clones are removed.
process.once("SIGINT", () => process.exit(130));
process.once("SIGTERM", () => process.exit(143));

const CACHE_PATH = path.join(
  process.env.XDG_CACHE_HOME || path.join(os.homedir(), ".cache"),
  "workflow-archaeologist",
  "cache.db",
);

function warnCacheUnavailable(err: unknown): void {
  const cause = err instanceof AnalysisError ? err.cause : err;
  const reason = cause instanceof Error ? cause.message : String(cause);
  console.warn(
    `⚠️  Cache at ${CACHE_PATH} is unavailable (${reason}) — results won't be saved`,
  );
}

/** Falls back to memory: a broken cache shouldn't prevent an analysis. */
async function openCache(): Promise<Cache> {
  try {
    fs.mkdirSync(path.dirname(CACHE_PATH), { recursive: true, mode: 0o700 });
    return await createCache(CACHE_PATH);
  } catch (err) {
    warnCacheUnavailable(err);
    return createCache();
  }
}

type AnalyzeOptions = {
  format: string;
  output?: string;
  maxCommits: string;
  githubToken?: string;
  githubOwner?: string;
  githubRepo?: string;
  anthropicKey?: string;
  cache: boolean;
};

async function analyze(
  source: RepoSource,
  repoInput: string,
  opts: AnalyzeOptions,
): Promise<void> {
  let repo: ResolvedRepo | undefined;
  let cache: Cache | undefined;
  try {
    const format = opts.format === "pdf" ? "pdf" : "md";
    const outputPath = opts.output ?? `report.${format}`;
    const maxCommits = parseInt(opts.maxCommits, 10);

    console.log(`\n🔍 Analysing ${repoInput.replace(/\/\/[^/@]+@/, "//")}...\n`);

    // step 0 — resolve (clones remote repositories to a temp directory)
    repo = await resolveRepo(repoInput, source);
    if (repo.isRemote) console.log(`🌐 Cloned ${repo.displayName}`);

    // step 1 — extract
    console.log("📂 Extracting workflow commits...");
    const commits = await extractWorkflowCommits(repo.repoPath, {
      maxCommits,
    });
    console.log(`   Found ${commits.length} workflow commits`);

    if (commits.length === 0) {
      console.log("\n⚠️  No workflow commits found. Nothing to analyse.\n");
      return;
    }

    // step 2 — enrich (optional — requires GitHub credentials)
    let enriched: EnrichedCommit[];

    const githubOwner = opts.githubOwner ?? repo.github?.owner;
    const githubRepo = opts.githubRepo ?? repo.github?.repo;

    if (opts.githubToken && githubOwner && githubRepo) {
      console.log("🐙 Enriching with GitHub PR context...");
      enriched = await enrichCommits(commits, {
        token: opts.githubToken,
        owner: githubOwner,
        repo: githubRepo,
      });
      console.log("   Done");
    } else {
      console.log("ℹ️  No GitHub credentials — skipping PR enrichment");
      enriched = commits.map((c) => ({ ...c, pullRequest: null as null }));
    }

    // step 3 — cache lookup + AI analysis
    cache = await openCache();
    const decisionsByKey = new Map<string, Decision>();
    if (opts.cache) {
      for (const c of enriched) {
        const key = decisionCacheKey(c);
        const cached = cache.getDecision(key);
        if (cached) decisionsByKey.set(key, cached);
      }
    }
    const toAnalyze = enriched.filter(
      (c) => !decisionsByKey.has(decisionCacheKey(c)),
    );

    console.log(
      `🤖 Analysing ${toAnalyze.length} commits with AI (${decisionsByKey.size} cached)...`,
    );

    if (toAnalyze.length > 0) {
      const apiKey = opts.anthropicKey ?? process.env.ANTHROPIC_API_KEY;
      if (!apiKey) {
        throw new Error(
          `No Anthropic API key found. Set ANTHROPIC_API_KEY in ${ENV_PATH} or your shell, or pass --anthropic-key.`,
        );
      }

      const store = cache;
      let canSave = true;
      await analyzeCommits(toAnalyze, {
        apiKey,
        // save as we go, so a later failure doesn't lose finished work
        onDecision: (decision, commit) => {
          const key = decisionCacheKey(commit);
          decisionsByKey.set(key, decision);
          // placeholders are failed analyses: retry them next run
          if (decision.isPlaceholder || !canSave) return;
          try {
            store.setDecision(key, decision);
          } catch (err) {
            canSave = false;
            warnCacheUnavailable(err);
          }
        },
      });
    }

    const decisions = enriched.flatMap(
      (c) => decisionsByKey.get(decisionCacheKey(c)) ?? [],
    );

    // step 4 — risk detection
    console.log("🛡️  Running risk detector...");
    const workflowFiles = await readWorkflowFiles(repo.repoPath);
    const risks = workflowFiles.flatMap((f) =>
      detectRisks(f.content, f.filePath),
    );
    console.log(`   Found ${risks.length} risk flags`);

    // step 5 — assemble report
    const report = assembleReport(
      repo.displayName,
      enriched,
      decisions,
      risks,
    );

    // step 6 — render
    console.log(`\n📄 Generating ${format.toUpperCase()} report...`);
    if (format === "pdf") {
      await generatePdf(report, outputPath);
    } else {
      await generateMarkdown(report, outputPath);
    }

    console.log(`\n✅ Report saved to: ${outputPath}`);
    console.log(
      `   ${decisions.length} decisions · ${risks.length} risks · ${report.quickWins.length} quick wins\n`,
    );
  } catch (err: unknown) {
    console.error(
      "\n❌ Analysis failed:",
      err instanceof Error ? err.message : err,
    );
    if (
      err instanceof AnalysisError &&
      ["REPO_NOT_FOUND", "CLONE_FAILED", "AI_API_ERROR"].includes(err.code) &&
      err.cause instanceof Error
    ) {
      console.error(err.cause.message);
    }
    process.exitCode = 1;
  } finally {
    cache?.close();
    repo?.cleanup();
  }
}

function withSharedOptions(command: Command): Command {
  return command
    .option("--format <format>", "output format: md or pdf", "md")
    .option("--output <path>", "output file path")
    .option("--max-commits <number>", "maximum commits to analyse", "50")
    .option("--github-token <token>", "GitHub token for PR enrichment")
    .option("--anthropic-key <key>", "Anthropic API key")
    .option("--no-cache", "re-analyse all commits, replacing cached results");
}

const program = new Command();

program
  .name("dig")
  .description(
    "Analyses git history to explain why your CI config looks the way it does",
  )
  .version("0.1.0");

withSharedOptions(program.command("local <path>"))
  .description("Analyse a repository on this computer")
  .option("--github-owner <owner>", "GitHub repository owner, for PR enrichment")
  .option("--github-repo <repo>", "GitHub repository name, for PR enrichment")
  .action((path: string, opts: AnalyzeOptions) => analyze("local", path, opts));

withSharedOptions(program.command("remote <repo>"))
  .description("Analyse a remote repository: git URL, SSH address, or GitHub owner/repo")
  .action((repo: string, opts: AnalyzeOptions) => analyze("remote", repo, opts));

program.parse();
