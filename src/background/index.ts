import { runAIAnalysis, testAIConnection } from '../services/ai-client';
import type {
  ContentInboundMessage,
  GetStatePayload,
  RunAIAnalysisPayload,
  RuntimeRequest,
  RuntimeResponse,
  ScanFailureReason,
  ScanPagePayload,
  SelectAIAgentPayload,
  SelectResumePayload,
} from '../shared/messages';
import { hasAIHostPermission } from '../shared/permissions';
import {
  DEFAULT_SETTINGS,
  MAX_AGENT_NAME_LENGTH,
  MAX_AI_AGENTS,
  MAX_API_KEY_LENGTH,
  MAX_CUSTOM_SKILLS_COUNT,
  MAX_MODEL_NAME_LENGTH,
  MAX_RESUMES,
  MAX_RESUME_NAME_LENGTH,
  MAX_RESUME_RAW_TEXT_LENGTH,
  MAX_SKILLS_COUNT,
  MAX_SKILL_LENGTH,
  MAX_TAB_COMPANY_LENGTH,
  MAX_TAB_DESCRIPTION_LENGTH,
  MAX_TAB_TITLE_LENGTH,
  MAX_TAB_URL_LENGTH,
  clearAllTabAIAnalyses,
  clearTabState,
  loadPublicSettings,
  loadResume,
  loadResumeLibrary,
  loadSettings,
  loadTabState,
  migrateLegacySecretsIfNeeded,
  reconcileOrphanedTabStates,
  saveHighlightSettings,
  saveResume,
  saveResumeLibrary,
  saveSettings,
  saveTabState,
  saveThemeSetting,
} from '../shared/storage';
import type {
  AIAgentProfile,
  AIProvider,
  AISettings,
  ExtensionSettings,
  HighlightSettings,
  JobContext,
  MatchAnalysisResult,
  ResumeProfile,
  SavedResumeProfile,
  SkillCategory,
  SkillMatchItem,
  TabAnalysisState,
  TextHighlightSpan,
  ThemeMode,
} from '../shared/types';

const UNAUTHORIZED_ERROR = 'Unauthorized sender for this extension action.';
const MAX_ID_LENGTH = 128;
const MAX_FILENAME_LENGTH = 255;
const MAX_SKILL_MATCH_ITEMS = 200;
const MAX_MATCHED_TERMS = 20;
const MAX_HIGHLIGHT_SPANS = 500;
const MAX_TOTAL_JOB_SKILLS = 10_000;
const AI_ANALYSIS_COOLDOWN_MS = 1_500;
const OPEN_OPTIONS_COOLDOWN_MS = 1_000;

const CONTROL_BIDI_RE = /[\u0000-\u001F\u007F\u202A-\u202E\u2066-\u2069]/g;
const MULTILINE_CONTROL_BIDI_RE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F\u202A-\u202E\u2066-\u2069]/g;
const SAFE_MODEL_NAME_RE = /^[A-Za-z0-9._:/-]+$/;
const MISSING_RECEIVER_RE =
  /receiving end does not exist|could not establish connection|message port closed/i;

const ALLOWED_REQUEST_TYPES: ReadonlySet<RuntimeRequest['type']> = new Set<RuntimeRequest['type']>([
  'GET_STATE',
  'SAVE_RESUME',
  'SAVE_RESUME_LIBRARY',
  'SELECT_RESUME',
  'SAVE_SETTINGS',
  'SAVE_HIGHLIGHT_SETTINGS',
  'SELECT_AI_AGENT',
  'SAVE_THEME',
  'JOB_DETECTED',
  'JOB_CLEARED',
  'REQUEST_PAGE_SCAN',
  'TOGGLE_HIGHLIGHTS',
  'RUN_AI_ANALYSIS',
  'TEST_AI_CONNECTION',
  'OPEN_OPTIONS',
]);

const VALID_SKILL_CATEGORIES: ReadonlySet<SkillCategory> = new Set<SkillCategory>([
  'frontend',
  'backend',
  'mobile',
  'devops',
  'database',
  'ai_data',
  'testing',
  'tools',
  'architecture',
]);

let settingsLockChain: Promise<void> = Promise.resolve();
const tabLockChains = new Map<number, Promise<void>>();
const inFlightAIAnalysisTabs = new Set<number>();
const lastAIAnalysisByTab = new Map<number, number>();
let lastContentOpenOptionsAt = 0;

function withSettingsLock<T>(fn: () => Promise<T>): Promise<T> {
  const next = settingsLockChain.then(fn, fn);
  settingsLockChain = next.then(
    () => undefined,
    () => undefined,
  );
  return next;
}

function withTabLock<T>(tabId: number, fn: () => Promise<T>): Promise<T> {
  const prev = tabLockChains.get(tabId) ?? Promise.resolve();
  const next = prev.then(fn, fn);
  const marker = next.then(
    () => undefined,
    () => undefined,
  );
  tabLockChains.set(tabId, marker);
  void marker.finally(() => {
    if (tabLockChains.get(tabId) === marker) {
      tabLockChains.delete(tabId);
    }
  });
  return next;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function isValidTabId(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0;
}

function isThemeMode(value: unknown): value is ThemeMode {
  return value === 'system' || value === 'dark' || value === 'light';
}

function isProvider(value: unknown): value is AIProvider {
  return value === 'none' || value === 'gemini' || value === 'openai';
}

function isSafeModelName(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  if (CONTROL_BIDI_RE.test(value)) {
    CONTROL_BIDI_RE.lastIndex = 0;
    return false;
  }
  CONTROL_BIDI_RE.lastIndex = 0;
  const trimmed = value.trim();
  return (
    trimmed.length > 0 &&
    trimmed.length <= MAX_MODEL_NAME_LENGTH &&
    SAFE_MODEL_NAME_RE.test(trimmed)
  );
}

function sanitizeMetadataString(value: unknown, maxLength: number): string {
  if (typeof value !== 'string') return '';
  return value.replace(CONTROL_BIDI_RE, '').trim().slice(0, maxLength);
}

function sanitizeMultilineString(value: unknown, maxLength: number): string {
  if (typeof value !== 'string') return '';
  return value.replace(MULTILINE_CONTROL_BIDI_RE, '').slice(0, maxLength);
}

function sanitizeStringList(value: unknown, maxCount: number, maxLength: number): string[] {
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  for (const item of value) {
    if (out.length >= maxCount) break;
    const cleaned = sanitizeMetadataString(item, maxLength);
    if (cleaned) {
      out.push(cleaned);
    }
  }
  return out;
}

function sanitizeTimestamp(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : 0;
}

function sanitizeNonNegativeInt(value: unknown, max: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(max, Math.round(value)));
}

function clampScore(value: unknown): number {
  return sanitizeNonNegativeInt(value, 100);
}

function parseHttpUrl(url: unknown): URL | null {
  if (typeof url !== 'string' || url.length === 0 || url.length > MAX_TAB_URL_LENGTH) {
    return null;
  }
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

function isHttpUrl(url?: string): boolean {
  return parseHttpUrl(url) !== null;
}

function isLinkedInJobsUrl(url?: string): boolean {
  const parsed = parseHttpUrl(url);
  if (!parsed) return false;
  const host = parsed.hostname.toLowerCase();
  if (host !== 'linkedin.com' && !host.endsWith('.linkedin.com')) {
    return false;
  }
  return parsed.pathname.toLowerCase().startsWith('/jobs') || parsed.searchParams.has('currentJobId');
}

function isMissingReceiverError(err: unknown): boolean {
  const message = err instanceof Error ? err.message : String(err ?? '');
  return MISSING_RECEIVER_RE.test(message);
}

function matchesExtensionPage(senderUrl: string | undefined, pagePath: string): boolean {
  if (typeof senderUrl !== 'string' || !chrome?.runtime?.getURL) {
    return false;
  }
  try {
    const expected = new URL(chrome.runtime.getURL(pagePath));
    const actual = new URL(senderUrl);
    return actual.origin === expected.origin && actual.pathname === expected.pathname;
  } catch {
    return false;
  }
}

export function isOptionsPageSender(sender: chrome.runtime.MessageSender): boolean {
  if (!chrome?.runtime?.id || sender.id !== chrome.runtime.id) return false;
  return matchesExtensionPage(sender.url, 'options.html');
}

export function isPopupPageSender(sender: chrome.runtime.MessageSender): boolean {
  if (!chrome?.runtime?.id || sender.id !== chrome.runtime.id) return false;
  return matchesExtensionPage(sender.url, 'popup.html');
}

export function isTrustedExtensionPage(sender: chrome.runtime.MessageSender): boolean {
  return isOptionsPageSender(sender) || isPopupPageSender(sender);
}

export function isTopFrameContentScript(sender: chrome.runtime.MessageSender): boolean {
  if (!chrome?.runtime?.id || sender.id !== chrome.runtime.id) return false;
  if (isTrustedExtensionPage(sender)) return false;
  if (!isValidTabId(sender.tab?.id)) return false;
  if (sender.frameId !== undefined && sender.frameId !== 0) return false;
  const senderPageUrl = sender.url ?? sender.tab?.url;
  return isHttpUrl(senderPageUrl);
}

function getSenderOrigin(sender: chrome.runtime.MessageSender): string | null {
  const parsed = parseHttpUrl(sender.url ?? sender.tab?.url);
  return parsed ? parsed.origin : null;
}

function validateId(value: unknown, label: string): string {
  if (typeof value !== 'string') {
    throw new Error(`Invalid ${label}.`);
  }
  const cleaned = sanitizeMetadataString(value, MAX_ID_LENGTH);
  if (!cleaned) {
    throw new Error(`Invalid ${label}.`);
  }
  return cleaned;
}

function validateHighlightSettings(raw: unknown): HighlightSettings {
  if (!isPlainObject(raw)) {
    throw new Error('Invalid highlight settings payload.');
  }
  if (
    typeof raw.enabled !== 'boolean' ||
    typeof raw.autoAnalyzeLinkedIn !== 'boolean' ||
    typeof raw.showFloatingWidget !== 'boolean'
  ) {
    throw new Error('Invalid highlight settings fields.');
  }
  return {
    enabled: raw.enabled,
    autoAnalyzeLinkedIn: raw.autoAnalyzeLinkedIn,
    showFloatingWidget: raw.showFloatingWidget,
  };
}

function validateAISettings(raw: unknown): AISettings {
  if (!isPlainObject(raw)) {
    throw new Error('Invalid AI settings payload.');
  }
  if (!isProvider(raw.provider)) {
    throw new Error('Invalid AI provider.');
  }
  const rawModel = raw.model;
  let model: string;
  if (raw.provider === 'none') {
    model =
      typeof rawModel === 'string' && isSafeModelName(rawModel)
        ? rawModel.trim()
        : DEFAULT_SETTINGS.ai.model;
  } else {
    if (!isSafeModelName(rawModel)) {
      throw new Error('Invalid AI model name.');
    }
    model = rawModel.trim();
  }
  if (typeof raw.apiKey !== 'string') {
    throw new Error('Invalid AI API key.');
  }
  const apiKey = sanitizeMetadataString(raw.apiKey, MAX_API_KEY_LENGTH);
  return {
    provider: raw.provider,
    model,
    apiKey,
  };
}

function validateAgentProfile(raw: unknown): AIAgentProfile {
  if (!isPlainObject(raw)) {
    throw new Error('Invalid AI agent profile.');
  }
  const id = validateId(raw.id, 'AI agent id');
  if (raw.provider !== 'gemini' && raw.provider !== 'openai') {
    throw new Error('Invalid AI agent provider.');
  }
  if (!isSafeModelName(raw.model)) {
    throw new Error('Invalid AI agent model name.');
  }
  if (typeof raw.apiKey !== 'string') {
    throw new Error('Invalid AI agent API key.');
  }
  const model = raw.model.trim();
  const rawName = sanitizeMetadataString(raw.name, MAX_AGENT_NAME_LENGTH);
  const defaultName = `${raw.provider === 'gemini' ? 'Gemini' : 'OpenAI'} (${model})`.slice(
    0,
    MAX_AGENT_NAME_LENGTH,
  );
  return {
    id,
    name: rawName || defaultName,
    provider: raw.provider,
    model,
    apiKey: sanitizeMetadataString(raw.apiKey, MAX_API_KEY_LENGTH),
    updatedAt: sanitizeTimestamp(raw.updatedAt),
  };
}

function validateExtensionSettings(raw: unknown): ExtensionSettings {
  if (!isPlainObject(raw)) {
    throw new Error('Invalid settings payload.');
  }
  if (!isThemeMode(raw.theme)) {
    throw new Error('Invalid theme mode.');
  }
  const ai = validateAISettings(raw.ai);
  const highlight = validateHighlightSettings(raw.highlight);
  if (!Array.isArray(raw.aiAgents)) {
    throw new Error('Invalid AI agents list.');
  }

  const aiAgents: AIAgentProfile[] = [];
  const seenIds = new Set<string>();
  for (const entry of raw.aiAgents) {
    if (aiAgents.length >= MAX_AI_AGENTS) break;
    const agent = validateAgentProfile(entry);
    if (!seenIds.has(agent.id)) {
      seenIds.add(agent.id);
      aiAgents.push(agent);
    }
  }

  let activeAgentId: string | null = null;
  if (raw.activeAgentId !== null && raw.activeAgentId !== undefined) {
    const candidateId = validateId(raw.activeAgentId, 'active AI agent id');
    activeAgentId = seenIds.has(candidateId) ? candidateId : null;
  }

  return {
    theme: raw.theme,
    ai,
    aiAgents,
    activeAgentId,
    highlight,
  };
}

function validateResumeProfile(raw: unknown): ResumeProfile {
  if (!isPlainObject(raw)) {
    throw new Error('Invalid resume payload.');
  }
  if (typeof raw.rawText !== 'string') {
    throw new Error('Invalid resume text.');
  }
  if (!Array.isArray(raw.skills) || !Array.isArray(raw.customSkills)) {
    throw new Error('Invalid resume skills.');
  }
  const fileName = sanitizeMetadataString(raw.fileName, MAX_FILENAME_LENGTH) || undefined;
  return {
    rawText: sanitizeMultilineString(raw.rawText, MAX_RESUME_RAW_TEXT_LENGTH),
    ...(fileName !== undefined ? { fileName } : {}),
    skills: sanitizeStringList(raw.skills, MAX_SKILLS_COUNT, MAX_SKILL_LENGTH),
    customSkills: sanitizeStringList(raw.customSkills, MAX_CUSTOM_SKILLS_COUNT, MAX_SKILL_LENGTH),
    updatedAt: sanitizeTimestamp(raw.updatedAt),
  };
}

function validateSavedResumeProfile(raw: unknown, index: number): SavedResumeProfile {
  if (!isPlainObject(raw)) {
    throw new Error('Invalid saved resume entry.');
  }
  const id = validateId(raw.id, 'resume id');
  const base = validateResumeProfile(raw);
  const rawName = sanitizeMetadataString(raw.name, MAX_RESUME_NAME_LENGTH);
  return {
    id,
    name: rawName || `Resume #${index + 1}`,
    rawText: base.rawText,
    ...(base.fileName !== undefined ? { fileName: base.fileName } : {}),
    skills: base.skills,
    customSkills: base.customSkills,
    updatedAt: base.updatedAt,
  };
}

function validateJobContext(raw: unknown): JobContext {
  if (!isPlainObject(raw)) {
    throw new Error('Invalid job payload.');
  }
  const parsedUrl = parseHttpUrl(raw.url);
  if (!parsedUrl) {
    throw new Error('Invalid job URL.');
  }
  if (raw.source !== 'linkedin' && raw.source !== 'generic') {
    throw new Error('Invalid job source.');
  }
  return {
    url: parsedUrl.href.slice(0, MAX_TAB_URL_LENGTH),
    title: sanitizeMetadataString(raw.title, MAX_TAB_TITLE_LENGTH),
    company: sanitizeMetadataString(raw.company, MAX_TAB_COMPANY_LENGTH),
    description: sanitizeMultilineString(raw.description, MAX_TAB_DESCRIPTION_LENGTH),
    source: raw.source,
    extractedAt: sanitizeTimestamp(raw.extractedAt),
  };
}

function sanitizeSkillMatchItem(raw: unknown): SkillMatchItem | null {
  if (!isPlainObject(raw)) return null;
  const id = sanitizeMetadataString(raw.id, MAX_ID_LENGTH);
  const name = sanitizeMetadataString(raw.name, MAX_SKILL_LENGTH);
  if (!id || !name) return null;
  const category: SkillCategory =
    typeof raw.category === 'string' && VALID_SKILL_CATEGORIES.has(raw.category as SkillCategory)
      ? (raw.category as SkillCategory)
      : 'tools';
  return {
    id,
    name,
    category,
    matchedTerms: sanitizeStringList(raw.matchedTerms, MAX_MATCHED_TERMS, MAX_SKILL_LENGTH),
    occurrences: sanitizeNonNegativeInt(raw.occurrences, 10_000),
    isPreferredOnly: Boolean(raw.isPreferredOnly),
  };
}

function sanitizeHighlightSpan(raw: unknown): TextHighlightSpan | null {
  if (!isPlainObject(raw)) return null;
  const term = sanitizeMetadataString(raw.term, MAX_SKILL_LENGTH);
  const skillName = sanitizeMetadataString(raw.skillName, MAX_SKILL_LENGTH);
  if (!term || !skillName) return null;
  if (raw.status !== 'matched' && raw.status !== 'missing') return null;
  const category: SkillCategory =
    typeof raw.category === 'string' && VALID_SKILL_CATEGORIES.has(raw.category as SkillCategory)
      ? (raw.category as SkillCategory)
      : 'tools';
  const start = sanitizeNonNegativeInt(raw.start, MAX_TAB_DESCRIPTION_LENGTH);
  const end = sanitizeNonNegativeInt(raw.end, MAX_TAB_DESCRIPTION_LENGTH);
  if (end < start) return null;
  return { term, skillName, category, status: raw.status, start, end };
}

function validateMatchResult(raw: unknown): MatchAnalysisResult {
  if (!isPlainObject(raw)) {
    throw new Error('Invalid match result payload.');
  }

  const matchedSkills: SkillMatchItem[] = [];
  if (Array.isArray(raw.matchedSkills)) {
    for (const item of raw.matchedSkills) {
      if (matchedSkills.length >= MAX_SKILL_MATCH_ITEMS) break;
      const sanitized = sanitizeSkillMatchItem(item);
      if (sanitized) matchedSkills.push(sanitized);
    }
  }

  const missingSkills: SkillMatchItem[] = [];
  if (Array.isArray(raw.missingSkills)) {
    for (const item of raw.missingSkills) {
      if (missingSkills.length >= MAX_SKILL_MATCH_ITEMS) break;
      const sanitized = sanitizeSkillMatchItem(item);
      if (sanitized) missingSkills.push(sanitized);
    }
  }

  const spans: TextHighlightSpan[] = [];
  if (Array.isArray(raw.spans)) {
    for (const item of raw.spans) {
      if (spans.length >= MAX_HIGHLIGHT_SPANS) break;
      const sanitized = sanitizeHighlightSpan(item);
      if (sanitized) spans.push(sanitized);
    }
  }

  return {
    score: clampScore(raw.score),
    matchedSkills,
    missingSkills,
    totalJobSkills: sanitizeNonNegativeInt(raw.totalJobSkills, MAX_TOTAL_JOB_SKILLS),
    spans,
    analyzedAt: sanitizeTimestamp(raw.analyzedAt),
  };
}

function redactResumeForContent(resume: ResumeProfile): ResumeProfile {
  return {
    rawText: '',
    skills: resume.skills,
    customSkills: resume.customSkills,
    updatedAt: resume.updatedAt,
  };
}

function redactSavedResumeForContent(resume: SavedResumeProfile): SavedResumeProfile {
  return {
    id: resume.id,
    name: resume.name,
    rawText: '',
    skills: resume.skills,
    customSkills: resume.customSkills,
    updatedAt: resume.updatedAt,
  };
}

function maskSettingsForPopup(settings: ExtensionSettings): ExtensionSettings {
  return {
    theme: settings.theme,
    ai: {
      provider: settings.ai.provider,
      model: settings.ai.model,
      apiKey: '',
      hasApiKey: settings.ai.apiKey.trim().length > 0,
    },
    aiAgents: settings.aiAgents.map((agent) => ({
      id: agent.id,
      name: agent.name,
      provider: agent.provider,
      model: agent.model,
      apiKey: '',
      updatedAt: agent.updatedAt,
    })),
    activeAgentId: settings.activeAgentId,
    highlight: { ...settings.highlight },
  };
}

function getBadgeColor(score: number): string {
  if (score >= 75) return '#10b981';
  if (score >= 45) return '#f59e0b';
  return '#ef4444';
}

async function updateTabBadge(tabId: number, score: number): Promise<void> {
  const safeScore = clampScore(score);
  try {
    await chrome.action.setBadgeText({ tabId, text: `${safeScore}%` });
    await chrome.action.setBadgeBackgroundColor({ tabId, color: getBadgeColor(safeScore) });
    if (typeof chrome.action.setBadgeTextColor === 'function') {
      await chrome.action.setBadgeTextColor({ tabId, color: '#ffffff' });
    }
  } catch {
    // Ignore badge errors if tab closed mid-update
  }
}

async function clearTabBadge(tabId: number): Promise<void> {
  try {
    await chrome.action.setBadgeText({ tabId, text: '' });
  } catch {
    // Ignore badge errors if tab closed mid-update
  }
}

async function resolveTargetTabId(
  explicitTabId?: unknown,
  senderTabId?: number,
): Promise<number | null> {
  if (explicitTabId !== undefined) {
    if (!isValidTabId(explicitTabId)) {
      throw new Error('Invalid tabId.');
    }
    return explicitTabId;
  }
  if (isValidTabId(senderTabId)) {
    return senderTabId;
  }

  const activeTabs = await chrome.tabs.query({ active: true, currentWindow: true });
  const activeId = activeTabs[0]?.id;
  return isValidTabId(activeId) ? activeId : null;
}

async function sendScanNow(tabId: number): Promise<ScanPagePayload> {
  const response = (await chrome.tabs.sendMessage(tabId, { type: 'SCAN_NOW' })) as
    | RuntimeResponse<{ found?: boolean; reason?: ScanFailureReason }>
    | undefined;
  if (response && response.ok) {
    return {
      found: Boolean(response.data?.found),
      ...(response.data?.reason ? { reason: response.data.reason } : {}),
    };
  }
  return { found: false };
}

async function broadcastStateUpdated(options: {
  resumeChanged: boolean;
  excludeTabId?: number;
}): Promise<void> {
  if (typeof chrome?.tabs?.query !== 'function' || typeof chrome?.tabs?.sendMessage !== 'function') {
    return;
  }
  let tabs: chrome.tabs.Tab[];
  try {
    tabs = await chrome.tabs.query({});
  } catch {
    return;
  }

  const message: ContentInboundMessage = {
    type: 'STATE_UPDATED',
    resumeChanged: options.resumeChanged,
  };

  await Promise.all(
    tabs.map(async (tab) => {
      const tabId = tab.id;
      if (!isValidTabId(tabId)) return;
      if (options.excludeTabId !== undefined && tabId === options.excludeTabId) return;
      if (!isHttpUrl(tab.url)) return;
      try {
        await chrome.tabs.sendMessage(tabId, message);
      } catch {
        // Ignore tabs without a content script listener
      }
    }),
  );
}

function assertSameOriginAsSender(jobUrl: string, sender: chrome.runtime.MessageSender): void {
  const senderOrigin = getSenderOrigin(sender);
  const jobParsed = parseHttpUrl(jobUrl);
  if (!senderOrigin || !jobParsed || jobParsed.origin !== senderOrigin) {
    throw new Error('Job URL origin does not match sender page origin.');
  }
}

export async function handleRuntimeMessage(
  rawRequest: unknown,
  sender: chrome.runtime.MessageSender,
): Promise<unknown> {
  if (!chrome?.runtime?.id || sender.id !== chrome.runtime.id) {
    throw new Error(UNAUTHORIZED_ERROR);
  }

  if (!isPlainObject(rawRequest) || typeof rawRequest.type !== 'string') {
    throw new Error('Invalid runtime message.');
  }

  const requestType = rawRequest.type as RuntimeRequest['type'];
  if (!ALLOWED_REQUEST_TYPES.has(requestType)) {
    throw new Error(`Unsupported message type: ${String(rawRequest.type)}`);
  }

  const isOptions = isOptionsPageSender(sender);
  const isPopup = isPopupPageSender(sender);
  const isTrusted = isOptions || isPopup;
  const isContent = !isTrusted && isTopFrameContentScript(sender);

  if (!isTrusted && !isContent) {
    throw new Error(UNAUTHORIZED_ERROR);
  }

  switch (requestType) {
    case 'GET_STATE': {
      const tabId = isContent
        ? sender.tab!.id!
        : await resolveTargetTabId(rawRequest.tabId, sender.tab?.id);

      const [resume, library, settings, tabState] = await Promise.all([
        loadResume(),
        loadResumeLibrary(),
        isContent ? loadPublicSettings() : loadSettings(),
        tabId !== null ? loadTabState(tabId) : Promise.resolve(null),
      ]);

      const payload: GetStatePayload = isContent
        ? {
            resume: redactResumeForContent(resume),
            resumes: library.resumes.map(redactSavedResumeForContent),
            activeResumeId: library.activeResumeId,
            settings,
            tabState,
          }
        : {
            resume,
            resumes: library.resumes,
            activeResumeId: library.activeResumeId,
            settings: isOptions ? settings : maskSettingsForPopup(settings),
            tabState,
          };
      return payload;
    }

    case 'SAVE_RESUME': {
      if (!isTrusted) {
        throw new Error(UNAUTHORIZED_ERROR);
      }
      const resume = validateResumeProfile(rawRequest.resume);
      await saveResume(resume);
      await clearAllTabAIAnalyses();
      await broadcastStateUpdated({ resumeChanged: true });
      return null;
    }

    case 'SAVE_RESUME_LIBRARY': {
      if (!isTrusted) {
        throw new Error(UNAUTHORIZED_ERROR);
      }
      if (!Array.isArray(rawRequest.resumes)) {
        throw new Error('Invalid resume library payload.');
      }
      const resumes: SavedResumeProfile[] = [];
      const seenIds = new Set<string>();
      for (let i = 0; i < rawRequest.resumes.length && resumes.length < MAX_RESUMES; i++) {
        const sanitized = validateSavedResumeProfile(rawRequest.resumes[i], i);
        if (!seenIds.has(sanitized.id)) {
          seenIds.add(sanitized.id);
          resumes.push(sanitized);
        }
      }
      const activeResumeId =
        rawRequest.activeResumeId === null || rawRequest.activeResumeId === undefined
          ? null
          : validateId(rawRequest.activeResumeId, 'active resume id');

      const saved = await saveResumeLibrary({ resumes, activeResumeId });
      await clearAllTabAIAnalyses();
      await broadcastStateUpdated({ resumeChanged: true });
      return saved.library;
    }

    case 'SELECT_RESUME': {
      const resumeId = validateId(rawRequest.resumeId, 'resume id');
      const library = await loadResumeLibrary();
      const target = library.resumes.find((item) => item.id === resumeId);
      if (!target) {
        throw new Error('Selected resume was not found.');
      }
      const { activeResume } = await saveResumeLibrary({
        resumes: library.resumes,
        activeResumeId: target.id,
      });
      await clearAllTabAIAnalyses();
      await broadcastStateUpdated({
        resumeChanged: true,
        excludeTabId: isContent ? sender.tab!.id! : undefined,
      });
      const payload: SelectResumePayload = {
        activeResumeId: target.id,
        resume: isContent ? redactResumeForContent(activeResume) : activeResume,
      };
      return payload;
    }

    case 'SAVE_SETTINGS': {
      if (!isTrusted) {
        throw new Error(UNAUTHORIZED_ERROR);
      }
      const settings = validateExtensionSettings(rawRequest.settings);
      await withSettingsLock(async () => {
        await saveSettings(settings);
      });
      await broadcastStateUpdated({ resumeChanged: false });
      return null;
    }

    case 'SAVE_HIGHLIGHT_SETTINGS': {
      if (!isTrusted) {
        throw new Error(UNAUTHORIZED_ERROR);
      }
      const highlight = validateHighlightSettings(rawRequest.highlight);
      const savedHighlight = await withSettingsLock(async () => saveHighlightSettings(highlight));
      await broadcastStateUpdated({ resumeChanged: false });
      return { highlight: savedHighlight };
    }

    case 'SELECT_AI_AGENT': {
      const agentId =
        rawRequest.agentId === null || rawRequest.agentId === undefined
          ? null
          : validateId(rawRequest.agentId, 'AI agent id');

      const updated = await withSettingsLock(async () => {
        const settings = await loadSettings();
        let nextSettings: ExtensionSettings;

        if (agentId === null) {
          nextSettings = {
            ...settings,
            activeAgentId: null,
            ai: {
              provider: 'none',
              model: settings.ai.model,
              apiKey: '',
            },
          };
        } else {
          const agent = settings.aiAgents.find((item) => item.id === agentId);
          if (!agent) {
            throw new Error('Selected AI agent was not found.');
          }
          nextSettings = {
            ...settings,
            activeAgentId: agent.id,
            ai: {
              provider: agent.provider,
              model: agent.model,
              apiKey: agent.apiKey,
            },
          };
        }

        await saveSettings(nextSettings);
        return nextSettings;
      });

      await broadcastStateUpdated({
        resumeChanged: false,
        excludeTabId: isContent ? sender.tab!.id! : undefined,
      });

      const responseAI: AISettings = isOptions
        ? {
            provider: updated.ai.provider,
            model: updated.ai.model,
            apiKey: updated.ai.apiKey,
          }
        : isPopup
          ? {
              provider: updated.ai.provider,
              model: updated.ai.model,
              apiKey: '',
              hasApiKey: updated.ai.apiKey.trim().length > 0,
            }
          : {
              provider: updated.ai.provider,
              model: updated.ai.model,
              apiKey: '',
            };

      const payload: SelectAIAgentPayload = {
        activeAgentId: updated.activeAgentId,
        ai: responseAI,
      };
      return payload;
    }

    case 'SAVE_THEME': {
      if (!isThemeMode(rawRequest.theme)) {
        throw new Error('Invalid theme mode.');
      }
      const theme = rawRequest.theme;
      const savedTheme = await withSettingsLock(async () => saveThemeSetting(theme));
      await broadcastStateUpdated({
        resumeChanged: false,
        excludeTabId: isContent ? sender.tab!.id! : undefined,
      });
      return { theme: savedTheme };
    }

    case 'JOB_DETECTED': {
      if (!isContent) {
        throw new Error(UNAUTHORIZED_ERROR);
      }
      const tabId = sender.tab!.id!;
      const job = validateJobContext(rawRequest.job);
      assertSameOriginAsSender(job.url, sender);
      const match = validateMatchResult(rawRequest.match);

      const nextState = await withTabLock(tabId, async () => {
        const [existing, resume] = await Promise.all([loadTabState(tabId), loadResume()]);
        const preserveAI =
          existing !== null &&
          existing.job.url === job.url &&
          existing.job.description === job.description &&
          existing.resumeUpdatedAt === resume.updatedAt &&
          existing.aiAnalysis !== undefined;

        const stateToSave: TabAnalysisState = {
          tabId,
          job,
          match,
          resumeUpdatedAt: resume.updatedAt,
          ...(preserveAI ? { aiAnalysis: existing.aiAnalysis } : {}),
        };

        await saveTabState(stateToSave);
        return stateToSave;
      });

      await updateTabBadge(tabId, match.score);
      return nextState;
    }

    case 'JOB_CLEARED': {
      if (!isContent) {
        throw new Error(UNAUTHORIZED_ERROR);
      }
      const tabId = sender.tab!.id!;
      await withTabLock(tabId, async () => {
        await clearTabState(tabId);
      });
      await clearTabBadge(tabId);
      return { cleared: true };
    }

    case 'REQUEST_PAGE_SCAN': {
      if (!isTrusted) {
        throw new Error(UNAUTHORIZED_ERROR);
      }
      const tabId = await resolveTargetTabId(rawRequest.tabId, sender.tab?.id);
      if (tabId === null) {
        throw new Error('No active tab found to scan.');
      }

      const tab = await chrome.tabs.get(tabId);
      if (!isHttpUrl(tab.url)) {
        throw new Error(
          'Cannot scan browser internal pages. Open a job posting website (http/https) and try again.',
        );
      }

      try {
        const result = await sendScanNow(tabId);
        return { ...result, injected: false } satisfies ScanPagePayload;
      } catch (err) {
        if (!isMissingReceiverError(err)) {
          throw err;
        }

        // Re-verify tab URL right before script injection to close TOCTOU window
        const freshTab = await chrome.tabs.get(tabId);
        if (!isHttpUrl(freshTab.url)) {
          throw new Error(
            'Cannot scan browser internal pages. Open a job posting website (http/https) and try again.',
          );
        }

        try {
          await chrome.scripting.executeScript({
            target: { tabId },
            files: ['content.js'],
          });
        } catch (injectErr) {
          const detail = injectErr instanceof Error ? injectErr.message : '';
          throw new Error(
            `Could not inject the page scanner on this tab.${detail ? ` ${detail}` : ''}`,
          );
        }

        const result = await sendScanNow(tabId);
        return { ...result, injected: true } satisfies ScanPagePayload;
      }
    }

    case 'TOGGLE_HIGHLIGHTS': {
      if (typeof rawRequest.enabled !== 'boolean') {
        throw new Error('Invalid highlight toggle value.');
      }
      const enabled = rawRequest.enabled;

      await withSettingsLock(async () => {
        const publicSettings = await loadPublicSettings();
        await saveHighlightSettings({
          ...publicSettings.highlight,
          enabled,
        });
      });

      const tabId = isContent
        ? sender.tab!.id!
        : await resolveTargetTabId(rawRequest.tabId, sender.tab?.id);

      // Avoid echoing back to the same content-script tab that initiated the toggle
      if (tabId !== null && sender.tab?.id !== tabId) {
        try {
          await chrome.tabs.sendMessage(tabId, {
            type: 'SET_HIGHLIGHTS',
            enabled,
          } satisfies ContentInboundMessage);
        } catch {
          // Ignore tabs without a content script
        }
      }

      await broadcastStateUpdated({
        resumeChanged: false,
        excludeTabId: isContent ? sender.tab!.id! : undefined,
      });
      return { enabled };
    }

    case 'RUN_AI_ANALYSIS': {
      const job = validateJobContext(rawRequest.job);
      const match = validateMatchResult(rawRequest.match);
      if (isContent) {
        assertSameOriginAsSender(job.url, sender);
      }

      const tabId = isContent
        ? sender.tab!.id!
        : await resolveTargetTabId(rawRequest.tabId, sender.tab?.id);

      if (tabId !== null) {
        if (inFlightAIAnalysisTabs.has(tabId)) {
          throw new Error('AI analysis is already running for this tab.');
        }
        const lastRun = lastAIAnalysisByTab.get(tabId);
        if (lastRun !== undefined && Date.now() - lastRun < AI_ANALYSIS_COOLDOWN_MS) {
          throw new Error('Please wait a moment before running AI analysis again.');
        }
        inFlightAIAnalysisTabs.add(tabId);
        lastAIAnalysisByTab.set(tabId, Date.now());
      }

      try {
        const [resume, settings] = await Promise.all([loadResume(), loadSettings()]);
        const resumeSnapshotUpdatedAt = resume.updatedAt;

        if (settings.ai.provider !== 'none' && !(await hasAIHostPermission(settings.ai.provider))) {
          throw new Error(
            'Host permission for the selected AI provider is not granted. Open the CVMatch Popup or Settings to approve access once.',
          );
        }

        const aiAnalysis = await runAIAnalysis(settings.ai, job, resume, match);

        if (tabId !== null) {
          await withTabLock(tabId, async () => {
            const currentTabState = await loadTabState(tabId);
            const stillMatches =
              currentTabState !== null &&
              currentTabState.job.url === job.url &&
              currentTabState.job.description === job.description &&
              currentTabState.resumeUpdatedAt === resumeSnapshotUpdatedAt;

            if (stillMatches) {
              await saveTabState({
                tabId,
                job,
                match,
                resumeUpdatedAt: resumeSnapshotUpdatedAt,
                aiAnalysis,
              });
            }
          });
        }

        const payload: RunAIAnalysisPayload = { aiAnalysis };
        return payload;
      } finally {
        if (tabId !== null) {
          inFlightAIAnalysisTabs.delete(tabId);
        }
      }
    }

    case 'TEST_AI_CONNECTION': {
      if (!isTrusted) {
        throw new Error(UNAUTHORIZED_ERROR);
      }
      const aiSettings = validateAISettings(rawRequest.settings);
      if (aiSettings.provider !== 'none' && !(await hasAIHostPermission(aiSettings.provider))) {
        throw new Error(
          'Host permission for the selected AI provider is not granted. Open the CVMatch Popup or Settings to approve access once.',
        );
      }
      return testAIConnection(aiSettings);
    }

    case 'OPEN_OPTIONS': {
      if (isContent) {
        const now = Date.now();
        if (now - lastContentOpenOptionsAt < OPEN_OPTIONS_COOLDOWN_MS) {
          throw new Error('Please wait a moment before opening Settings again.');
        }
        lastContentOpenOptionsAt = now;
      }
      await chrome.runtime.openOptionsPage();
      return { opened: true };
    }
  }
}

async function initializeBackgroundSecurity(): Promise<void> {
  try {
    const storageArea = chrome?.storage?.local as
      | (chrome.storage.StorageArea & {
          setAccessLevel?: (options: {
            accessLevel: 'TRUSTED_CONTEXTS' | 'TRUSTED_AND_UNTRUSTED_CONTEXTS';
          }) => Promise<void>;
        })
      | undefined;
    if (typeof storageArea?.setAccessLevel === 'function') {
      await storageArea.setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' }).catch(() => undefined);
    }
  } catch {
    // Ignore unsupported storage access level APIs
  }

  await migrateLegacySecretsIfNeeded().catch(() => undefined);

  try {
    if (typeof chrome?.tabs?.query === 'function') {
      const tabs = await chrome.tabs.query({});
      const openTabIds = tabs.map((tab) => tab.id).filter(isValidTabId);
      await reconcileOrphanedTabStates(openTabIds);
    }
  } catch {
    // Ignore tab reconciliation errors during startup
  }
}

if (typeof chrome !== 'undefined') {
  if (chrome.runtime?.onInstalled?.addListener) {
    chrome.runtime.onInstalled.addListener(() => {
      void initializeBackgroundSecurity();
    });
  }

  if (chrome.runtime?.onStartup?.addListener) {
    chrome.runtime.onStartup.addListener(() => {
      void initializeBackgroundSecurity();
    });
  }

  if (chrome.runtime?.onMessage?.addListener) {
    chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
      if (!chrome?.runtime?.id || sender.id !== chrome.runtime.id) {
        sendResponse({ ok: false, error: UNAUTHORIZED_ERROR } satisfies RuntimeResponse);
        return false;
      }

      if (!isPlainObject(message) || typeof message.type !== 'string') {
        return false;
      }

      handleRuntimeMessage(message, sender)
        .then((data) => {
          const response: RuntimeResponse = { ok: true, data };
          sendResponse(response);
        })
        .catch((err) => {
          const errorMessage =
            err instanceof Error ? err.message : 'Unexpected background worker error.';
          const response: RuntimeResponse = { ok: false, error: errorMessage };
          sendResponse(response);
        });

      return true;
    });
  }

  if (chrome.tabs?.onRemoved?.addListener) {
    chrome.tabs.onRemoved.addListener((tabId) => {
      lastAIAnalysisByTab.delete(tabId);
      void withTabLock(tabId, () => clearTabState(tabId));
    });
  }

  if (chrome.tabs?.onUpdated?.addListener) {
    chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
      if (changeInfo.status === 'loading') {
        void withTabLock(tabId, () => clearTabState(tabId));
        void clearTabBadge(tabId);
        return;
      }

      if (typeof changeInfo.url === 'string' && !isLinkedInJobsUrl(changeInfo.url)) {
        const nextUrl = changeInfo.url;
        void withTabLock(tabId, async () => {
          const existing = await loadTabState(tabId);
          if (existing && existing.job.url !== nextUrl) {
            await clearTabState(tabId);
            await clearTabBadge(tabId);
          }
        });
      }
    });
  }

  if (chrome.storage?.local) {
    void initializeBackgroundSecurity();
  }
}
