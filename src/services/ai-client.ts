import { getAllResumeSkills } from '../shared/storage';
import type {
  AIAnalysisResult,
  AIProvider,
  AISettings,
  JobContext,
  MatchAnalysisResult,
  ResumeProfile,
} from '../shared/types';

type ActiveAIProvider = Exclude<AIProvider, 'none'>;

const DEFAULT_MODELS: Record<ActiveAIProvider, string> = {
  gemini: 'gemini-4-hydrogen',
  openai: 'gpt-6.2-sol',
};

const MAX_PROMPT_TEXT_LENGTH = 12_000;
const ANALYSIS_TIMEOUT_MS = 60_000;
const TEST_TIMEOUT_MS = 25_000;
const RETRYABLE_STATUS_CODES = new Set([429, 500, 502, 503, 504]);
const RETRY_DELAYS_MS = [800, 1_600];

function resolveProviderConfig(ai: AISettings): {
  provider: ActiveAIProvider;
  apiKey: string;
  model: string;
} {
  if (ai.provider === 'none') {
    throw new Error('AI analysis is disabled. Choose Gemini or OpenAI in Settings.');
  }

  const apiKey = ai.apiKey.trim();
  if (!apiKey) {
    throw new Error('Missing API key. Enter your API key in Settings before running AI analysis.');
  }

  const model = ai.model.trim() || DEFAULT_MODELS[ai.provider];
  return {
    provider: ai.provider,
    apiKey,
    model,
  };
}

function stripMarkdownCodeFences(rawText: string): string {
  const trimmed = rawText.trim();
  const fencedMatch = /```(?:json)?\s*\r?\n?([\s\S]*?)\r?\n?```/i.exec(trimmed);
  if (fencedMatch) {
    return fencedMatch[1].trim();
  }
  if (!trimmed.startsWith('{')) {
    const firstBrace = trimmed.indexOf('{');
    const lastBrace = trimmed.lastIndexOf('}');
    if (firstBrace !== -1 && lastBrace > firstBrace) {
      return trimmed.slice(firstBrace, lastBrace + 1).trim();
    }
  }
  return trimmed;
}

function sanitizeStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) {
    return [];
  }
  return value
    .filter((item): item is string => typeof item === 'string')
    .map((item) => item.trim())
    .filter((item) => item.length > 0);
}

function clampFitScore(value: unknown): number {
  const numeric =
    typeof value === 'number'
      ? value
      : typeof value === 'string' && value.trim() !== ''
        ? Number(value)
        : NaN;

  if (!Number.isFinite(numeric)) {
    return 0;
  }
  return Math.max(0, Math.min(100, Math.round(numeric)));
}

/**
 * Strips optional markdown code fences, parses JSON, and sanitizes an AI analysis payload.
 */
export function parseAIJsonResponse(
  rawText: string,
  provider: ActiveAIProvider,
  model: string,
): AIAnalysisResult {
  const cleaned = stripMarkdownCodeFences(rawText);
  if (!cleaned) {
    throw new Error('AI returned an empty response.');
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(cleaned);
  } catch {
    throw new Error('AI returned invalid JSON. Please retry or check the selected model.');
  }

  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new Error('AI response must be a JSON object.');
  }

  const record = parsed as Record<string, unknown>;

  return {
    provider,
    model,
    fitScore: clampFitScore(record.fitScore),
    summary: typeof record.summary === 'string' ? record.summary.trim() : '',
    strengths: sanitizeStringArray(record.strengths),
    criticalGaps: sanitizeStringArray(record.criticalGaps),
    niceToHaveGaps: sanitizeStringArray(record.niceToHaveGaps),
    resumeTips: sanitizeStringArray(record.resumeTips),
    analyzedAt: Date.now(),
  };
}

function truncateText(text: string, maxLength: number): string {
  const trimmed = text.trim();
  if (trimmed.length <= maxLength) {
    return trimmed;
  }
  return `${trimmed.slice(0, maxLength)}\n...[truncated]`;
}

function buildAnalysisPrompts(
  job: JobContext,
  resume: ResumeProfile,
  localMatch: MatchAnalysisResult,
): { systemPrompt: string; userPrompt: string } {
  const systemPrompt = [
    'You are an expert technical recruiter and career coach.',
    'Analyze how well the candidate resume matches the job description.',
    'Respond ONLY with a valid JSON object matching this exact schema:',
    '{',
    '  "fitScore": <integer 0-100>,',
    '  "summary": "<concise 2-3 sentence assessment>",',
    '  "strengths": ["<matched strength or relevant experience>", ...],',
    '  "criticalGaps": ["<important missing requirement>", ...],',
    '  "niceToHaveGaps": ["<bonus or preferred missing skill>", ...],',
    '  "resumeTips": ["<specific actionable resume improvement>", ...]',
    '}',
  ].join('\n');

  const resumeSkills = getAllResumeSkills(resume);
  const matchedNames = localMatch.matchedSkills.map((item) => item.name);
  const missingNames = localMatch.missingSkills.map(
    (item) => `${item.name}${item.isPreferredOnly ? ' (preferred)' : ''}`,
  );

  const userPrompt = [
    `JOB TITLE: ${job.title || 'Unknown'}`,
    `COMPANY: ${job.company || 'Unknown'}`,
    `SOURCE: ${job.source}`,
    '',
    'LOCAL SKILL MATCH SUMMARY:',
    `- Local keyword score: ${localMatch.score}% (${localMatch.matchedSkills.length}/${localMatch.totalJobSkills} skills matched)`,
    `- Matched skills: ${matchedNames.length > 0 ? matchedNames.join(', ') : 'None'}`,
    `- Missing skills: ${missingNames.length > 0 ? missingNames.join(', ') : 'None'}`,
    '',
    'JOB DESCRIPTION:',
    truncateText(job.description, MAX_PROMPT_TEXT_LENGTH),
    '',
    'CANDIDATE SKILLS:',
    resumeSkills.length > 0 ? resumeSkills.join(', ') : 'None listed',
    '',
    'CANDIDATE RESUME TEXT:',
    resume.rawText.trim()
      ? truncateText(resume.rawText, MAX_PROMPT_TEXT_LENGTH)
      : 'No raw resume text provided; evaluate based on candidate skills list.',
  ].join('\n');

  return { systemPrompt, userPrompt };
}

function formatRetryDelayHint(rawDetail: string): string {
  const match = /retry in\s+(?:(\d+)h)?(?:(\d+)m)?(\d+(?:\.\d+)?)s/i.exec(rawDetail);
  if (!match) return '';
  const hours = Number(match[1] ?? 0);
  const mins = Number(match[2] ?? 0);
  const secs = Math.round(Number(match[3] ?? 0));
  const parts: string[] = [];
  if (hours > 0) parts.push(`${hours}h`);
  if (mins > 0) parts.push(`${mins}m`);
  if (parts.length === 0 && secs > 0) parts.push(`${secs}s`);
  return parts.length > 0 ? ` Retry in ~${parts.join(' ')}.` : '';
}

function summarizeProviderDetail(rawDetail: string, maxLength = 160): string {
  if (!rawDetail) return '';
  // Strip verbose Google quota bullets and documentation URLs before truncating
  const cleaned = rawDetail
    .split(/\s*\*\s*Quota exceeded for metric:/i)[0]
    .replace(/\b(?:For more information|To monitor your current usage|See)[^.\n]*https?:\/\/\S+\.?/gi, '')
    .replace(/https?:\/\/\S+/gi, '')
    .replace(/\s+/g, ' ')
    .trim();

  if (!cleaned) return '';
  if (cleaned.length <= maxLength) return cleaned;
  return `${cleaned.slice(0, maxLength - 3).trimEnd()}...`;
}

async function extractProviderError(response: Response, provider: ActiveAIProvider): Promise<string> {
  const label = provider === 'gemini' ? 'Gemini' : 'OpenAI';
  let rawDetail = '';

  try {
    const body = (await response.json()) as { error?: { message?: string } };
    if (body?.error?.message) {
      rawDetail = body.error.message;
    }
  } catch {
    // Ignore non-JSON error bodies
  }

  const detail = summarizeProviderDetail(rawDetail);

  if (
    response.status === 401 ||
    response.status === 403 ||
    (response.status === 400 && /api[_ ]?key/i.test(rawDetail))
  ) {
    return `${label} authentication failed (${response.status}). Check your API key.${detail ? ` ${detail}` : ''}`;
  }
  if (response.status === 404) {
    return `${label} model not found (404). Verify the model name.${detail ? ` ${detail}` : ''}`;
  }
  if (response.status === 429) {
    const retryHint = formatRetryDelayHint(rawDetail);
    const isFreeTierZero = /free\s*tier|limit:\s*0/i.test(rawDetail);
    if (isFreeTierZero) {
      return `${label} free-tier quota reached (429). Try another model or check your billing/limits.${retryHint}`;
    }
    return `${label} rate limit or quota exceeded (429). Try again shortly or switch to another model.${retryHint}`;
  }
  if (response.status === 503) {
    return `${label} service temporarily overloaded (503).${detail ? ` ${detail}` : ''} Try again shortly or switch to another model (e.g. gemini-4-hydrogen or gemini-3.5-flash-lite).`;
  }

  return `${label} API error (${response.status})${detail ? `: ${detail}` : '.'}`;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function fetchWithTimeout(
  url: string,
  init: RequestInit,
  timeoutMs: number,
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    return await fetch(url, {
      ...init,
      signal: controller.signal,
    });
  } catch (err) {
    if (err instanceof Error && err.name === 'AbortError') {
      throw new Error('AI request timed out. Please try again.');
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Retries transient provider errors (429/5xx) with short backoff before failing.
 */
async function fetchWithRetry(
  url: string,
  init: RequestInit,
  timeoutMs: number,
): Promise<Response> {
  let attempt = 0;

  while (true) {
    const response = await fetchWithTimeout(url, init, timeoutMs);
    if (!RETRYABLE_STATUS_CODES.has(response.status) || attempt >= RETRY_DELAYS_MS.length) {
      return response;
    }

    const delayMs = RETRY_DELAYS_MS[attempt];
    attempt += 1;
    await sleep(delayMs);
  }
}

async function callGemini(params: {
  apiKey: string;
  model: string;
  systemPrompt: string;
  userPrompt: string;
  maxOutputTokens?: number;
  timeoutMs: number;
}): Promise<string> {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(params.model)}:generateContent`;

  const supportsThinkingLevel = /^gemini-(?:[3-9]|\d{2,})/i.test(params.model);
  const response = await fetchWithRetry(
    url,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': params.apiKey,
      },
      body: JSON.stringify({
        systemInstruction: {
          parts: [{ text: params.systemPrompt }],
        },
        contents: [
          {
            role: 'user',
            parts: [{ text: params.userPrompt }],
          },
        ],
        generationConfig: {
          responseMimeType: 'application/json',
          temperature: 0.2,
          ...(supportsThinkingLevel ? { thinkingConfig: { thinkingLevel: 'LOW' } } : {}),
          ...(typeof params.maxOutputTokens === 'number'
            ? { maxOutputTokens: params.maxOutputTokens }
            : {}),
        },
      }),
    },
    params.timeoutMs,
  );

  if (!response.ok) {
    throw new Error(await extractProviderError(response, 'gemini'));
  }

  const data = (await response.json()) as {
    promptFeedback?: { blockReason?: string };
    candidates?: Array<{
      content?: { parts?: Array<{ text?: string; thought?: boolean }> };
      finishReason?: string;
    }>;
  };

  const candidate = data.candidates?.[0];
  const text = candidate?.content?.parts
    ?.filter((part) => !part.thought && typeof part.text === 'string')
    .map((part) => part.text ?? '')
    .join('')
    .trim();

  if (!text) {
    if (data.promptFeedback?.blockReason) {
      throw new Error(`Gemini blocked the request (blockReason: ${data.promptFeedback.blockReason}).`);
    }
    const reason = candidate?.finishReason ? ` (reason: ${candidate.finishReason})` : '';
    throw new Error(`Gemini returned an empty response${reason}.`);
  }

  return text;
}

async function callOpenAI(params: {
  apiKey: string;
  model: string;
  systemPrompt: string;
  userPrompt: string;
  maxTokens?: number;
  timeoutMs: number;
}): Promise<string> {
  const isReasoningModel = /^(?:o\d|gpt-[5-9])/i.test(params.model);
  const response = await fetchWithRetry(
    'https://api.openai.com/v1/chat/completions',
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${params.apiKey}`,
      },
      body: JSON.stringify({
        model: params.model,
        messages: [
          { role: 'system', content: params.systemPrompt },
          { role: 'user', content: params.userPrompt },
        ],
        response_format: { type: 'json_object' },
        ...(isReasoningModel ? {} : { temperature: 0.2 }),
        ...(typeof params.maxTokens === 'number'
          ? { max_completion_tokens: params.maxTokens }
          : {}),
      }),
    },
    params.timeoutMs,
  );

  if (!response.ok) {
    throw new Error(await extractProviderError(response, 'openai'));
  }

  const data = (await response.json()) as {
    choices?: Array<{
      message?: { content?: string | null; refusal?: string | null };
      finish_reason?: string;
    }>;
  };

  const message = data.choices?.[0]?.message;
  const content = message?.content?.trim();
  if (!content) {
    if (message?.refusal) {
      throw new Error(`OpenAI refused the request: ${message.refusal}`);
    }
    throw new Error('OpenAI returned an empty response.');
  }

  return content;
}

/**
 * Runs a BYOK AI analysis comparing the user's resume and local match summary against a job posting.
 */
export async function runAIAnalysis(
  ai: AISettings,
  job: JobContext,
  resume: ResumeProfile,
  localMatch: MatchAnalysisResult,
): Promise<AIAnalysisResult> {
  const { provider, apiKey, model } = resolveProviderConfig(ai);
  const { systemPrompt, userPrompt } = buildAnalysisPrompts(job, resume, localMatch);

  const rawText =
    provider === 'gemini'
      ? await callGemini({
          apiKey,
          model,
          systemPrompt,
          userPrompt,
          timeoutMs: ANALYSIS_TIMEOUT_MS,
        })
      : await callOpenAI({
          apiKey,
          model,
          systemPrompt,
          userPrompt,
          timeoutMs: ANALYSIS_TIMEOUT_MS,
        });

  return parseAIJsonResponse(rawText, provider, model);
}

/**
 * Verifies the configured AI provider credentials and model availability via lightweight GET metadata endpoints.
 */
export async function testAIConnection(ai: AISettings): Promise<{ ok: true; model: string }> {
  const { provider, apiKey, model } = resolveProviderConfig(ai);

  const response =
    provider === 'gemini'
      ? await fetchWithTimeout(
          `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}`,
          {
            method: 'GET',
            headers: {
              'x-goog-api-key': apiKey,
            },
          },
          TEST_TIMEOUT_MS,
        )
      : await fetchWithTimeout(
          `https://api.openai.com/v1/models/${encodeURIComponent(model)}`,
          {
            method: 'GET',
            headers: {
              Authorization: `Bearer ${apiKey}`,
            },
          },
          TEST_TIMEOUT_MS,
        );

  if (!response.ok) {
    throw new Error(await extractProviderError(response, provider));
  }

  try {
    await response.json();
  } catch {
    throw new Error('Connected to provider, but received an unexpected non-JSON response.');
  }

  return { ok: true, model };
}
