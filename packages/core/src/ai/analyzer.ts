import Anthropic from '@anthropic-ai/sdk';
import { createHash } from 'crypto';
import type { EnrichedCommit } from '../extractor/githubEnricher.js';
import { AnalysisError } from '../index.js';
import type { Decision } from '../types/index.js';
import { buildAnalysisPrompt } from './prompts.js';


export interface AnalyzeOptions {
  model?: string;
  maxTokens?: number;
  apiKey?: string;
  /** Called as each decision completes, before the next API call. */
  onDecision?: (decision: Decision, commit: EnrichedCommit) => void;
}

const DEFAULT_MODEL = 'claude-sonnet-5-6';
// The model always thinks, and thinking counts towards this limit. The JSON
// answer itself only needs a few hundred tokens.
const DEFAULT_MAX_TOKENS = 4096;
const EFFORT = 'low';
const DELAY_MS = 200;
const VALID_CONFIDENCE = new Set(['high', 'medium', 'low']);
const FENCE_PATTERN = /^```(?:json)?\n?([\s\S]*?)\n?```$/m;

/**
 * Cache key covering everything that shapes a decision: a new model, prompt
 * template or PR context gives a new key. The diff is left out because sha and
 * filePath already determine it, while its text varies with git's settings.
 */
export function decisionCacheKey(commit: EnrichedCommit, model = DEFAULT_MODEL): string {
  const hash = createHash('sha256')
    .update(`${model}\n${buildAnalysisPrompt({ ...commit, diff: '' })}`)
    .digest('hex')
    .slice(0, 16);
  return `${commit.sha}::${commit.filePath}::${hash}`;
}

function sleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function stripFences(text: string): string {
  const match = text.match(FENCE_PATTERN);
  return match ? match[1].trim() : text.trim();
}

function parseResponse(raw: string): {
  reason: string;
  confidence: Decision['confidence'];
  recommendation: string | null;
} | null {
  // first attempt — parse as-is
  try {
    const parsed = JSON.parse(raw);
    return parsed;
  } catch {
    // second attempt — strip markdown fences
    try {
      const stripped = stripFences(raw);
      const parsed = JSON.parse(stripped);
      return parsed;
    } catch {
      return null;
    }
  }
}

function coerceConfidence(value: unknown): Decision['confidence'] {
  if (value === 'high' || value === 'medium' || value === 'low') return value;
  return 'low';
}

function makePlaceholder(commit: EnrichedCommit): Decision {
  return {
    commitSha: commit.sha,
    filePath: commit.filePath,
    reason: 'Analysis could not be completed for this commit.',
    confidence: 'low',
    recommendation: null,
    isPlaceholder: true,
  };
}

async function analyzeOne(
  client: Anthropic,
  commit: EnrichedCommit,
  opts: AnalyzeOptions
): Promise<Decision> {
  const prompt = buildAnalysisPrompt(commit);

  // built separately because the installed SDK's types predate output_config
  const request = {
    model: opts.model ?? DEFAULT_MODEL,
    max_tokens: opts.maxTokens ?? DEFAULT_MAX_TOKENS,
    messages: [{ role: 'user' as const, content: prompt }],
    output_config: { effort: EFFORT },
  };

  let response;
  try {
    response = await client.messages.create(request);
  } catch (err: unknown) {
    if (err instanceof AnalysisError) throw err;
    throw new AnalysisError('AI_API_ERROR', { cause: err });
  }

  // A refusal concerns this commit only, and would recur on every run, so it
  // must not abort the analysis.
  const stopReason = response.stop_reason as string | null;
  if (stopReason === 'refusal') return makePlaceholder(commit);

  // thinking blocks can come before the text
  const raw = (response.content ?? [])
    .filter(block => block.type === 'text')
    .map(block => block.text)
    .join('');

  if (!raw.trim()) {
    // the whole token budget went on thinking
    if (stopReason === 'max_tokens') return makePlaceholder(commit);
    throw new AnalysisError('AI_EMPTY_RESPONSE');
  }

  const parsed = parseResponse(raw);

  if (!parsed) {
    return makePlaceholder(commit);
  }

  return {
    commitSha: commit.sha,
    filePath: commit.filePath,
    reason: typeof parsed.reason === 'string' && parsed.reason.trim()
      ? parsed.reason
      : 'Analysis could not be completed for this commit.',
    confidence: coerceConfidence(parsed.confidence),
    recommendation: typeof parsed.recommendation === 'string'
      ? parsed.recommendation
      : null,
    isPlaceholder: false,
  };
}

export async function analyzeCommits(
  commits: EnrichedCommit[],
  opts: AnalyzeOptions
): Promise<Decision[]> {
  if (!commits.length) return [];

  const apiKey = opts.apiKey ?? process.env.ANTHROPIC_API_KEY;
  if (!apiKey) {
    throw new AnalysisError('AI_AUTH_ERROR');
  }

  const client = new Anthropic({ apiKey });
  const results: Decision[] = [];

  for (let i = 0; i < commits.length; i++) {
    if (i > 0) await sleep(DELAY_MS);
    const decision = await analyzeOne(client, commits[i], opts);
    results.push(decision);
    opts.onDecision?.(decision, commits[i]);
  }

  return results;
}