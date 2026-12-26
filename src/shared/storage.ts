import type {
  AIAnalysisResult,
  AIAgentProfile,
  AIProvider,
  ExtensionSettings,
  HighlightSettings,
  ResumeLibrary,
  ResumeProfile,
  SavedResumeProfile,
  SkillCategory,
  SkillMatchItem,
  TabAnalysisState,
  ThemeMode,
} from './types';

export const TAB_KEY_PREFIX = 'cvmatch_tab_';

export const STORAGE_KEYS = {
  RESUME: 'cvmatch_resume_v1',
  RESUME_LIBRARY: 'cvmatch_resumes_v1',
  SETTINGS: 'cvmatch_settings_v1',
  AI_SECRET: 'cvmatch_ai_secret_v1',
  AI_AGENT_SECRETS: 'cvmatch_ai_agent_secrets_v1',
  LEGACY_TAB_CACHE: 'cvmatch_tab_cache_v1',
} as const;

export const MAX_RESUMES = 25;
export const MAX_RESUME_NAME_LENGTH = 120;
export const MAX_RESUME_RAW_TEXT_LENGTH = 200_000;
export const MAX_SKILLS_COUNT = 300;
export const MAX_CUSTOM_SKILLS_COUNT = 200;
export const MAX_SKILL_LENGTH = 64;
export const MAX_AI_AGENTS = 20;
export const MAX_AGENT_NAME_LENGTH = 120;
export const MAX_MODEL_NAME_LENGTH = 128;
export const MAX_API_KEY_LENGTH = 512;
export const MAX_TAB_URL_LENGTH = 2_048;
export const MAX_TAB_TITLE_LENGTH = 300;
export const MAX_TAB_COMPANY_LENGTH = 200;
export const MAX_TAB_DESCRIPTION_LENGTH = 50_000;

const MAX_ID_LENGTH = 128;
const MAX_FILENAME_LENGTH = 255;
const MAX_CACHED_TABS = 20;
const MAX_SKILL_MATCH_ITEMS = 200;
const MAX_MATCHED_TERMS = 20;
const MAX_TOTAL_JOB_SKILLS = 10_000;
const MAX_AI_SUMMARY_LENGTH = 4_000;
const MAX_AI_LIST_ITEMS = 25;
const MAX_AI_LIST_ITEM_LENGTH = 500;

const CONTROL_BIDI_RE = /[\u0000-\u001F\u007F\u202A-\u202E\u2066-\u2069]/g;
const MULTILINE_CONTROL_BIDI_RE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F\u202A-\u202E\u2066-\u2069]/g;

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

export const DEFAULT_RESUME: ResumeProfile = {
  rawText: '',
  skills: [],
  customSkills: [],
  updatedAt: 0,
};

export const DEFAULT_SETTINGS: ExtensionSettings = {
  theme: 'system',
  ai: {
    provider: 'none',
    apiKey: '',
    model: 'gemini-4-hydrogen',
  },
  aiAgents: [],
  activeAgentId: null,
  highlight: {
    enabled: true,
    autoAnalyzeLinkedIn: true,
    showFloatingWidget: true,
  },
};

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

function sanitizeTheme(value: unknown): ThemeMode {
  return value === 'system' || value === 'dark' || value === 'light'
    ? value
    : DEFAULT_SETTINGS.theme;
}

function sanitizeHighlight(value: unknown): HighlightSettings {
  const record =
    value && typeof value === 'object' && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : {};
  return {
    enabled:
      typeof record.enabled === 'boolean' ? record.enabled : DEFAULT_SETTINGS.highlight.enabled,
    autoAnalyzeLinkedIn:
      typeof record.autoAnalyzeLinkedIn === 'boolean'
        ? record.autoAnalyzeLinkedIn
        : DEFAULT_SETTINGS.highlight.autoAnalyzeLinkedIn,
    showFloatingWidget:
      typeof record.showFloatingWidget === 'boolean'
        ? record.showFloatingWidget
        : DEFAULT_SETTINGS.highlight.showFloatingWidget,
  };
}

function sanitizeProvider(value: unknown): AIProvider {
  return value === 'gemini' || value === 'openai' ? value : 'none';
}

function getStorageArea(): chrome.storage.StorageArea {
  return chrome.storage.local;
}

export function getTabStorageKey(tabId: number): string {
  return `${TAB_KEY_PREFIX}${tabId}`;
}

function sanitizeResumeProfile(raw: unknown): ResumeProfile {
  const record =
    raw && typeof raw === 'object' && !Array.isArray(raw)
      ? (raw as Record<string, unknown>)
      : {};
  const fileName = sanitizeMetadataString(record.fileName, MAX_FILENAME_LENGTH) || undefined;

  return {
    rawText: sanitizeMultilineString(record.rawText, MAX_RESUME_RAW_TEXT_LENGTH),
    ...(fileName !== undefined ? { fileName } : {}),
    skills: sanitizeStringList(record.skills, MAX_SKILLS_COUNT, MAX_SKILL_LENGTH),
    customSkills: sanitizeStringList(
      record.customSkills,
      MAX_CUSTOM_SKILLS_COUNT,
      MAX_SKILL_LENGTH,
    ),
    updatedAt: sanitizeTimestamp(record.updatedAt),
  };
}

export async function loadResume(): Promise<ResumeProfile> {
  const result = await getStorageArea().get(STORAGE_KEYS.RESUME);
  const stored = result[STORAGE_KEYS.RESUME];
  if (!stored || typeof stored !== 'object' || Array.isArray(stored)) {
    return { ...DEFAULT_RESUME };
  }
  return sanitizeResumeProfile(stored);
}

export function deriveDefaultResumeName(
  resume: Pick<ResumeProfile, 'fileName'>,
  fallbackIndex?: number,
): string {
  const safeFile = sanitizeMetadataString(resume.fileName, MAX_FILENAME_LENGTH);
  const fileBase = safeFile.replace(/\.pdf$/i, '').trim();
  if (fileBase) return fileBase.slice(0, MAX_RESUME_NAME_LENGTH);
  return fallbackIndex ? `Resume #${fallbackIndex}` : 'My Resume';
}

function sanitizeSavedResume(raw: unknown, index: number): SavedResumeProfile | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const record = raw as Record<string, unknown>;
  const id = sanitizeMetadataString(record.id, MAX_ID_LENGTH);
  if (!id) return null;

  const fileName = sanitizeMetadataString(record.fileName, MAX_FILENAME_LENGTH) || undefined;
  const rawName = sanitizeMetadataString(record.name, MAX_RESUME_NAME_LENGTH);

  return {
    id,
    name: rawName || deriveDefaultResumeName({ fileName }, index + 1),
    rawText: sanitizeMultilineString(record.rawText, MAX_RESUME_RAW_TEXT_LENGTH),
    ...(fileName !== undefined ? { fileName } : {}),
    skills: sanitizeStringList(record.skills, MAX_SKILLS_COUNT, MAX_SKILL_LENGTH),
    customSkills: sanitizeStringList(
      record.customSkills,
      MAX_CUSTOM_SKILLS_COUNT,
      MAX_SKILL_LENGTH,
    ),
    updatedAt: sanitizeTimestamp(record.updatedAt),
  };
}

export async function loadResumeLibrary(): Promise<ResumeLibrary> {
  const result = await getStorageArea().get([STORAGE_KEYS.RESUME_LIBRARY, STORAGE_KEYS.RESUME]);
  const storedLib = result[STORAGE_KEYS.RESUME_LIBRARY] as Partial<ResumeLibrary> | undefined;

  if (storedLib && typeof storedLib === 'object' && Array.isArray(storedLib.resumes)) {
    const resumes: SavedResumeProfile[] = [];
    const seenIds = new Set<string>();
    for (let i = 0; i < storedLib.resumes.length && resumes.length < MAX_RESUMES; i++) {
      const sanitized = sanitizeSavedResume(storedLib.resumes[i], i);
      if (sanitized && !seenIds.has(sanitized.id)) {
        seenIds.add(sanitized.id);
        resumes.push(sanitized);
      }
    }

    const rawActiveId = sanitizeMetadataString(storedLib.activeResumeId, MAX_ID_LENGTH);
    const activeResumeId =
      rawActiveId && seenIds.has(rawActiveId) ? rawActiveId : (resumes[0]?.id ?? null);

    return { resumes, activeResumeId };
  }

  // Legacy migration from single cvmatch_resume_v1
  const legacyRaw = result[STORAGE_KEYS.RESUME];
  const legacy = sanitizeResumeProfile(legacyRaw);

  if (
    legacy.rawText.trim().length > 0 ||
    legacy.skills.length > 0 ||
    legacy.customSkills.length > 0
  ) {
    const migrated: SavedResumeProfile = {
      id: 'cv-migrated-default',
      name: deriveDefaultResumeName(legacy),
      rawText: legacy.rawText,
      ...(legacy.fileName !== undefined ? { fileName: legacy.fileName } : {}),
      skills: legacy.skills,
      customSkills: legacy.customSkills,
      updatedAt: legacy.updatedAt,
    };
    return {
      resumes: [migrated],
      activeResumeId: migrated.id,
    };
  }

  return { resumes: [], activeResumeId: null };
}

export async function saveResumeLibrary(
  library: ResumeLibrary,
): Promise<{ library: ResumeLibrary; activeResume: ResumeProfile }> {
  const resumes: SavedResumeProfile[] = [];
  const seenIds = new Set<string>();
  const sourceResumes = Array.isArray(library?.resumes) ? library.resumes : [];

  for (let i = 0; i < sourceResumes.length && resumes.length < MAX_RESUMES; i++) {
    const sanitized = sanitizeSavedResume(sourceResumes[i], i);
    if (sanitized && !seenIds.has(sanitized.id)) {
      seenIds.add(sanitized.id);
      resumes.push(sanitized);
    }
  }

  const requestedActiveId = sanitizeMetadataString(library?.activeResumeId, MAX_ID_LENGTH);
  const active =
    (requestedActiveId ? resumes.find((item) => item.id === requestedActiveId) : undefined) ??
    resumes[0] ??
    null;

  const now = Date.now();
  const activeResume: ResumeProfile = active
    ? {
        rawText: active.rawText,
        ...(active.fileName !== undefined ? { fileName: active.fileName } : {}),
        skills: active.skills,
        customSkills: active.customSkills,
        updatedAt: now,
      }
    : {
        ...DEFAULT_RESUME,
        updatedAt: now,
      };

  const normalizedLibrary: ResumeLibrary = {
    resumes,
    activeResumeId: active ? active.id : null,
  };

  await getStorageArea().set({
    [STORAGE_KEYS.RESUME_LIBRARY]: normalizedLibrary,
    [STORAGE_KEYS.RESUME]: activeResume,
  });

  return { library: normalizedLibrary, activeResume };
}

export async function saveResume(resume: ResumeProfile): Promise<ResumeProfile> {
  const sanitized = sanitizeResumeProfile(resume);
  const updated: ResumeProfile = {
    rawText: sanitized.rawText,
    ...(sanitized.fileName !== undefined ? { fileName: sanitized.fileName } : {}),
    skills: sanitized.skills,
    customSkills: sanitized.customSkills,
    updatedAt: Date.now(),
  };

  const result = await getStorageArea().get(STORAGE_KEYS.RESUME_LIBRARY);
  const storedLib = result[STORAGE_KEYS.RESUME_LIBRARY] as Partial<ResumeLibrary> | undefined;

  if (
    storedLib &&
    typeof storedLib === 'object' &&
    Array.isArray(storedLib.resumes) &&
    typeof storedLib.activeResumeId === 'string'
  ) {
    const activeId = sanitizeMetadataString(storedLib.activeResumeId, MAX_ID_LENGTH);
    const nextResumes: SavedResumeProfile[] = [];
    const seenIds = new Set<string>();

    for (let i = 0; i < storedLib.resumes.length && nextResumes.length < MAX_RESUMES; i++) {
      const sanitizedItem = sanitizeSavedResume(storedLib.resumes[i], i);
      if (!sanitizedItem || seenIds.has(sanitizedItem.id)) continue;
      seenIds.add(sanitizedItem.id);

      if (activeId && sanitizedItem.id === activeId) {
        nextResumes.push({
          id: sanitizedItem.id,
          name: sanitizedItem.name,
          rawText: updated.rawText,
          ...(updated.fileName !== undefined ? { fileName: updated.fileName } : {}),
          skills: updated.skills,
          customSkills: updated.customSkills,
          updatedAt: updated.updatedAt,
        });
      } else {
        nextResumes.push(sanitizedItem);
      }
    }

    await getStorageArea().set({
      [STORAGE_KEYS.RESUME]: updated,
      [STORAGE_KEYS.RESUME_LIBRARY]: {
        resumes: nextResumes,
        activeResumeId: activeId && seenIds.has(activeId) ? activeId : (nextResumes[0]?.id ?? null),
      },
    });
    return updated;
  }

  await getStorageArea().set({
    [STORAGE_KEYS.RESUME]: updated,
  });
  return updated;
}

function sanitizeAgent(raw: unknown, apiKey: string): AIAgentProfile | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const record = raw as Record<string, unknown>;
  const id = sanitizeMetadataString(record.id, MAX_ID_LENGTH);
  const provider = record.provider;
  if (!id || (provider !== 'gemini' && provider !== 'openai')) {
    return null;
  }

  const defaultModel = provider === 'gemini' ? 'gemini-4-hydrogen' : 'gpt-6.2-sol';
  const model = sanitizeMetadataString(record.model, MAX_MODEL_NAME_LENGTH) || defaultModel;
  const rawName = sanitizeMetadataString(record.name, MAX_AGENT_NAME_LENGTH);
  const name = rawName || `${provider === 'gemini' ? 'Gemini' : 'OpenAI'} (${model})`.slice(0, MAX_AGENT_NAME_LENGTH);

  return {
    id,
    name,
    provider,
    model,
    apiKey: sanitizeMetadataString(apiKey, MAX_API_KEY_LENGTH),
    updatedAt: sanitizeTimestamp(record.updatedAt),
  };
}

function readAgentSecretsMap(raw: unknown): Record<string, string> {
  const agentSecrets: Record<string, string> = Object.create(null) as Record<string, string>;
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    for (const [id, val] of Object.entries(raw as Record<string, unknown>)) {
      const safeId = sanitizeMetadataString(id, MAX_ID_LENGTH);
      if (safeId && typeof val === 'string') {
        agentSecrets[safeId] = sanitizeMetadataString(val, MAX_API_KEY_LENGTH);
      }
    }
  }
  return agentSecrets;
}

function mergeSettings(
  stored: Partial<ExtensionSettings> | undefined,
  apiKey: string,
  agentSecrets: Record<string, string>,
  options: { migrateLegacyAgent?: boolean } = {},
): ExtensionSettings {
  const rawAi =
    stored?.ai && typeof stored.ai === 'object' && !Array.isArray(stored.ai)
      ? stored.ai
      : undefined;
  const ai = {
    provider: sanitizeProvider(rawAi?.provider),
    model: sanitizeMetadataString(rawAi?.model, MAX_MODEL_NAME_LENGTH) || DEFAULT_SETTINGS.ai.model,
    apiKey: sanitizeMetadataString(apiKey, MAX_API_KEY_LENGTH),
  };

  const rawAgents = Array.isArray(stored?.aiAgents) ? stored.aiAgents : [];
  const aiAgents: AIAgentProfile[] = [];
  const seenIds = new Set<string>();

  for (const rawAgent of rawAgents) {
    if (aiAgents.length >= MAX_AI_AGENTS) break;
    const rawId =
      rawAgent &&
      typeof rawAgent === 'object' &&
      !Array.isArray(rawAgent) &&
      typeof (rawAgent as { id?: unknown }).id === 'string'
        ? sanitizeMetadataString((rawAgent as { id: string }).id, MAX_ID_LENGTH)
        : '';
    if (!rawId || seenIds.has(rawId)) continue;
    const hasStoredSecret =
      Object.hasOwn(agentSecrets, rawId) && typeof agentSecrets[rawId] === 'string';
    const secretKey = hasStoredSecret
      ? agentSecrets[rawId]
      : typeof (rawAgent as { apiKey?: unknown }).apiKey === 'string' && options.migrateLegacyAgent
        ? sanitizeMetadataString((rawAgent as { apiKey: string }).apiKey, MAX_API_KEY_LENGTH)
        : '';
    const sanitized = sanitizeAgent(rawAgent, secretKey);
    if (sanitized) {
      seenIds.add(sanitized.id);
      aiAgents.push(sanitized);
    }
  }

  const rawActiveAgentId = sanitizeMetadataString(stored?.activeAgentId, MAX_ID_LENGTH);
  let activeAgentId =
    rawActiveAgentId && seenIds.has(rawActiveAgentId) ? rawActiveAgentId : null;

  // Transparently migrate legacy single-provider configuration into a saved agent
  if (
    options.migrateLegacyAgent &&
    !Array.isArray(stored?.aiAgents) &&
    aiAgents.length === 0 &&
    (ai.provider === 'gemini' || ai.provider === 'openai') &&
    ai.apiKey.trim().length > 0
  ) {
    const migratedId = 'agent-migrated-default';
    aiAgents.push({
      id: migratedId,
      name: ai.provider === 'gemini' ? 'Gemini (Default)' : 'OpenAI (Default)',
      provider: ai.provider,
      model: ai.model,
      apiKey: ai.apiKey,
      updatedAt: Date.now(),
    });
    activeAgentId = migratedId;
  }

  const activeAgent = activeAgentId
    ? aiAgents.find((agent) => agent.id === activeAgentId) ?? null
    : null;

  const syncedAI = activeAgent
    ? {
        provider: activeAgent.provider,
        model: activeAgent.model,
        apiKey: options.migrateLegacyAgent ? activeAgent.apiKey : '',
      }
    : ai;

  return {
    theme: sanitizeTheme(stored?.theme),
    ai: syncedAI,
    aiAgents,
    activeAgentId,
    highlight: sanitizeHighlight(stored?.highlight),
  };
}

/**
 * Loads settings with all AI API keys masked (`""`) for untrusted page content scripts.
 */
export async function loadPublicSettings(): Promise<ExtensionSettings> {
  const result = await getStorageArea().get(STORAGE_KEYS.SETTINGS);
  const stored = result[STORAGE_KEYS.SETTINGS] as Partial<ExtensionSettings> | undefined;
  return mergeSettings(stored, '', Object.create(null) as Record<string, string>, {
    migrateLegacyAgent: false,
  });
}

/**
 * Loads full extension settings including locally stored BYOK AI keys (for background/options/popup).
 */
export async function loadSettings(): Promise<ExtensionSettings> {
  const result = await getStorageArea().get([
    STORAGE_KEYS.SETTINGS,
    STORAGE_KEYS.AI_SECRET,
    STORAGE_KEYS.AI_AGENT_SECRETS,
  ]);
  const stored = result[STORAGE_KEYS.SETTINGS] as Partial<ExtensionSettings> | undefined;
  const secretRaw = result[STORAGE_KEYS.AI_SECRET];
  const agentSecretsRaw = result[STORAGE_KEYS.AI_AGENT_SECRETS];

  const apiKey =
    typeof secretRaw === 'string'
      ? secretRaw
      : typeof stored?.ai?.apiKey === 'string'
        ? stored.ai.apiKey
        : '';

  const agentSecrets = readAgentSecretsMap(agentSecretsRaw);

  return mergeSettings(stored, apiKey, agentSecrets, { migrateLegacyAgent: true });
}

/**
 * One-time migration that moves any legacy plaintext API keys found inside `cvmatch_settings_v1`
 * into the separated secret keys without overwriting newer non-empty secrets, then scrubs the
 * plaintext copies from `cvmatch_settings_v1`.
 */
export async function migrateLegacySecretsIfNeeded(): Promise<void> {
  const result = await getStorageArea().get([
    STORAGE_KEYS.SETTINGS,
    STORAGE_KEYS.AI_SECRET,
    STORAGE_KEYS.AI_AGENT_SECRETS,
  ]);
  const stored = result[STORAGE_KEYS.SETTINGS];
  if (!stored || typeof stored !== 'object' || Array.isArray(stored)) {
    return;
  }

  const settingsRecord = stored as Record<string, unknown>;
  const rawAi =
    settingsRecord.ai && typeof settingsRecord.ai === 'object' && !Array.isArray(settingsRecord.ai)
      ? (settingsRecord.ai as Record<string, unknown>)
      : null;
  const rawLegacyAiKey = rawAi && typeof rawAi.apiKey === 'string' ? rawAi.apiKey : '';
  const cleanedLegacyAiKey = sanitizeMetadataString(rawLegacyAiKey, MAX_API_KEY_LENGTH);

  const rawAgents = Array.isArray(settingsRecord.aiAgents) ? settingsRecord.aiAgents : [];
  const legacyAgentKeys: Record<string, string> = Object.create(null) as Record<string, string>;
  let hasRawLegacyAgentKey = false;

  const scrubbedAgents = rawAgents.map((entry) => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      return entry;
    }
    const agentRecord = entry as Record<string, unknown>;
    const rawKey = typeof agentRecord.apiKey === 'string' ? agentRecord.apiKey : '';
    if (rawKey.length > 0) {
      hasRawLegacyAgentKey = true;
      const agentId = sanitizeMetadataString(agentRecord.id, MAX_ID_LENGTH);
      const cleanedKey = sanitizeMetadataString(rawKey, MAX_API_KEY_LENGTH);
      if (agentId && cleanedKey.length > 0) {
        legacyAgentKeys[agentId] = cleanedKey;
      }
      return { ...agentRecord, apiKey: '' };
    }
    return agentRecord;
  });

  if (rawLegacyAiKey.length === 0 && !hasRawLegacyAgentKey) {
    return;
  }

  const updates: Record<string, unknown> = {};

  if (cleanedLegacyAiKey.length > 0) {
    const existingSecret =
      typeof result[STORAGE_KEYS.AI_SECRET] === 'string'
        ? sanitizeMetadataString(result[STORAGE_KEYS.AI_SECRET], MAX_API_KEY_LENGTH)
        : '';
    if (!existingSecret) {
      updates[STORAGE_KEYS.AI_SECRET] = cleanedLegacyAiKey;
    }
  }

  const legacyAgentEntries = Object.entries(legacyAgentKeys);
  if (legacyAgentEntries.length > 0) {
    const mergedAgentSecrets = readAgentSecretsMap(result[STORAGE_KEYS.AI_AGENT_SECRETS]);
    let secretsChanged = false;
    for (const [id, legacyVal] of legacyAgentEntries) {
      const existingVal = Object.hasOwn(mergedAgentSecrets, id) ? mergedAgentSecrets[id] : '';
      if (!existingVal) {
        mergedAgentSecrets[id] = legacyVal;
        secretsChanged = true;
      }
    }
    if (secretsChanged) {
      updates[STORAGE_KEYS.AI_AGENT_SECRETS] = mergedAgentSecrets;
    }
  }

  updates[STORAGE_KEYS.SETTINGS] = {
    ...settingsRecord,
    ...(rawAi ? { ai: { ...rawAi, apiKey: '' } } : {}),
    ...(Array.isArray(settingsRecord.aiAgents) ? { aiAgents: scrubbedAgents } : {}),
  };

  await getStorageArea().set(updates);
}

/**
 * Persists extension settings while storing `ai.apiKey` and per-agent API keys in separate storage keys
 * so content scripts reading `cvmatch_settings_v1` do not pull secrets into page renderers.
 */
export async function saveSettings(settings: ExtensionSettings): Promise<void> {
  const rawAgents = Array.isArray(settings?.aiAgents) ? settings.aiAgents : [];
  const agentSecrets: Record<string, string> = Object.create(null) as Record<string, string>;
  const publicAgents: AIAgentProfile[] = [];
  const seenIds = new Set<string>();

  for (const rawAgent of rawAgents) {
    if (publicAgents.length >= MAX_AI_AGENTS) break;
    const rawKey =
      rawAgent && typeof rawAgent === 'object' && typeof rawAgent.apiKey === 'string'
        ? rawAgent.apiKey
        : '';
    const sanitized = sanitizeAgent(rawAgent, rawKey);
    if (!sanitized || seenIds.has(sanitized.id)) continue;
    seenIds.add(sanitized.id);
    agentSecrets[sanitized.id] = sanitized.apiKey;
    publicAgents.push({
      id: sanitized.id,
      name: sanitized.name,
      provider: sanitized.provider,
      model: sanitized.model,
      apiKey: '',
      updatedAt: sanitized.updatedAt,
    });
  }

  const requestedActiveId = sanitizeMetadataString(settings?.activeAgentId, MAX_ID_LENGTH);
  const activeAgentId =
    requestedActiveId && seenIds.has(requestedActiveId) ? requestedActiveId : null;
  const activeAgent = activeAgentId
    ? publicAgents.find((agent) => agent.id === activeAgentId) ?? null
    : null;

  const rawAi =
    settings?.ai && typeof settings.ai === 'object' && !Array.isArray(settings.ai)
      ? settings.ai
      : DEFAULT_SETTINGS.ai;
  const syncedAI = activeAgent
    ? {
        provider: activeAgent.provider,
        model: activeAgent.model,
        apiKey: Object.hasOwn(agentSecrets, activeAgent.id) ? agentSecrets[activeAgent.id] : '',
      }
    : {
        provider: sanitizeProvider(rawAi.provider),
        model: sanitizeMetadataString(rawAi.model, MAX_MODEL_NAME_LENGTH) || DEFAULT_SETTINGS.ai.model,
        apiKey: sanitizeMetadataString(rawAi.apiKey, MAX_API_KEY_LENGTH),
      };

  const publicSettings: ExtensionSettings = {
    theme: sanitizeTheme(settings?.theme),
    ai: {
      provider: syncedAI.provider,
      model: syncedAI.model,
      apiKey: '',
    },
    aiAgents: publicAgents,
    activeAgentId,
    highlight: sanitizeHighlight(settings?.highlight),
  };

  await getStorageArea().set({
    [STORAGE_KEYS.SETTINGS]: publicSettings,
    [STORAGE_KEYS.AI_SECRET]: syncedAI.apiKey,
    [STORAGE_KEYS.AI_AGENT_SECRETS]: agentSecrets,
  });
}

/**
 * Updates only the theme inside public settings without reading or rewriting secret keys.
 */
export async function saveThemeSetting(theme: ThemeMode): Promise<ThemeMode> {
  const nextTheme = sanitizeTheme(theme);
  const result = await getStorageArea().get(STORAGE_KEYS.SETTINGS);
  const stored = result[STORAGE_KEYS.SETTINGS] as Partial<ExtensionSettings> | undefined;
  const currentPublic = mergeSettings(stored, '', Object.create(null) as Record<string, string>, {
    migrateLegacyAgent: false,
  });
  await getStorageArea().set({
    [STORAGE_KEYS.SETTINGS]: {
      ...currentPublic,
      theme: nextTheme,
    },
  });
  return nextTheme;
}

/**
 * Updates only highlight preferences inside public settings without reading or rewriting secret keys.
 */
export async function saveHighlightSettings(
  highlight: HighlightSettings,
): Promise<HighlightSettings> {
  const nextHighlight = sanitizeHighlight(highlight);
  const result = await getStorageArea().get(STORAGE_KEYS.SETTINGS);
  const stored = result[STORAGE_KEYS.SETTINGS] as Partial<ExtensionSettings> | undefined;
  const currentPublic = mergeSettings(stored, '', Object.create(null) as Record<string, string>, {
    migrateLegacyAgent: false,
  });
  await getStorageArea().set({
    [STORAGE_KEYS.SETTINGS]: {
      ...currentPublic,
      highlight: nextHighlight,
    },
  });
  return nextHighlight;
}

function sanitizeSkillMatchItem(raw: unknown): SkillMatchItem | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const record = raw as Record<string, unknown>;
  const id = sanitizeMetadataString(record.id, MAX_ID_LENGTH);
  const name = sanitizeMetadataString(record.name, MAX_SKILL_LENGTH);
  if (!id || !name) return null;

  const rawCategory = record.category;
  const category: SkillCategory =
    typeof rawCategory === 'string' && VALID_SKILL_CATEGORIES.has(rawCategory as SkillCategory)
      ? (rawCategory as SkillCategory)
      : 'tools';

  return {
    id,
    name,
    category,
    matchedTerms: sanitizeStringList(record.matchedTerms, MAX_MATCHED_TERMS, MAX_SKILL_LENGTH),
    occurrences: sanitizeNonNegativeInt(record.occurrences, 10_000),
    isPreferredOnly: Boolean(record.isPreferredOnly),
  };
}

function sanitizeSkillMatchList(raw: unknown): SkillMatchItem[] {
  if (!Array.isArray(raw)) return [];
  const items: SkillMatchItem[] = [];
  for (const entry of raw) {
    if (items.length >= MAX_SKILL_MATCH_ITEMS) break;
    const sanitized = sanitizeSkillMatchItem(entry);
    if (sanitized) items.push(sanitized);
  }
  return items;
}

function sanitizeAIAnalysis(raw: unknown): AIAnalysisResult | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const record = raw as Record<string, unknown>;
  const provider = record.provider;
  if (provider !== 'gemini' && provider !== 'openai') return undefined;

  return {
    provider,
    model: sanitizeMetadataString(record.model, MAX_MODEL_NAME_LENGTH),
    fitScore: clampScore(record.fitScore),
    summary: sanitizeMultilineString(record.summary, MAX_AI_SUMMARY_LENGTH),
    strengths: sanitizeStringList(record.strengths, MAX_AI_LIST_ITEMS, MAX_AI_LIST_ITEM_LENGTH),
    criticalGaps: sanitizeStringList(
      record.criticalGaps,
      MAX_AI_LIST_ITEMS,
      MAX_AI_LIST_ITEM_LENGTH,
    ),
    niceToHaveGaps: sanitizeStringList(
      record.niceToHaveGaps,
      MAX_AI_LIST_ITEMS,
      MAX_AI_LIST_ITEM_LENGTH,
    ),
    resumeTips: sanitizeStringList(record.resumeTips, MAX_AI_LIST_ITEMS, MAX_AI_LIST_ITEM_LENGTH),
    analyzedAt: sanitizeTimestamp(record.analyzedAt),
  };
}

async function getTabStorageKeys(): Promise<string[]> {
  const area = getStorageArea() as chrome.storage.StorageArea & {
    getKeys?: () => Promise<string[]>;
  };
  if (typeof area.getKeys === 'function') {
    const keys = await area.getKeys();
    return keys.filter((key) => key.startsWith(TAB_KEY_PREFIX));
  }
  const all = await area.get(null);
  return Object.keys(all).filter((key) => key.startsWith(TAB_KEY_PREFIX));
}

export async function loadTabState(tabId: number): Promise<TabAnalysisState | null> {
  const key = getTabStorageKey(tabId);
  const result = await getStorageArea().get(key);
  const state = result[key] as TabAnalysisState | undefined;
  return state ?? null;
}

function getTabEvictionTimestamp(entry: TabAnalysisState): number {
  if (typeof entry.storedAt === 'number' && Number.isFinite(entry.storedAt)) {
    return entry.storedAt;
  }
  if (typeof entry.job?.extractedAt === 'number' && Number.isFinite(entry.job.extractedAt)) {
    return entry.job.extractedAt;
  }
  return 0;
}

async function pruneOldTabStates(maxKeep = MAX_CACHED_TABS): Promise<void> {
  const tabKeys = await getTabStorageKeys();
  if (tabKeys.length <= maxKeep) {
    return;
  }

  const allTabs = await getStorageArea().get(tabKeys);
  const tabEntries: Array<[string, TabAnalysisState]> = [];

  for (const key of tabKeys) {
    const value = allTabs[key];
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      tabEntries.push([key, value as TabAnalysisState]);
    }
  }

  if (tabEntries.length <= maxKeep) {
    return;
  }

  tabEntries.sort((a, b) => getTabEvictionTimestamp(a[1]) - getTabEvictionTimestamp(b[1]));
  const keysToRemove = tabEntries.slice(0, tabEntries.length - maxKeep).map(([key]) => key);
  if (keysToRemove.length > 0) {
    await getStorageArea().remove(keysToRemove);
  }
}

export async function saveTabState(state: TabAnalysisState): Promise<void> {
  const key = getTabStorageKey(state.tabId);
  const sanitizedAI = sanitizeAIAnalysis(state.aiAnalysis);
  const resumeUpdatedAt =
    typeof state.resumeUpdatedAt === 'number' &&
    Number.isFinite(state.resumeUpdatedAt) &&
    state.resumeUpdatedAt >= 0
      ? state.resumeUpdatedAt
      : undefined;

  // Omit raw highlight spans from storage persistence to keep per-tab cache compact
  // Always overwrite storedAt with background wall-clock time to defeat spoofed extractedAt
  const compactState: TabAnalysisState = {
    tabId: state.tabId,
    job: {
      url: sanitizeMetadataString(state.job?.url, MAX_TAB_URL_LENGTH),
      title: sanitizeMetadataString(state.job?.title, MAX_TAB_TITLE_LENGTH),
      company: sanitizeMetadataString(state.job?.company, MAX_TAB_COMPANY_LENGTH),
      description: sanitizeMultilineString(state.job?.description, MAX_TAB_DESCRIPTION_LENGTH),
      source: state.job?.source === 'linkedin' ? 'linkedin' : 'generic',
      extractedAt: sanitizeTimestamp(state.job?.extractedAt),
    },
    match: {
      score: clampScore(state.match?.score),
      matchedSkills: sanitizeSkillMatchList(state.match?.matchedSkills),
      missingSkills: sanitizeSkillMatchList(state.match?.missingSkills),
      totalJobSkills: sanitizeNonNegativeInt(state.match?.totalJobSkills, MAX_TOTAL_JOB_SKILLS),
      spans: [],
      analyzedAt: sanitizeTimestamp(state.match?.analyzedAt),
    },
    ...(sanitizedAI !== undefined ? { aiAnalysis: sanitizedAI } : {}),
    ...(resumeUpdatedAt !== undefined ? { resumeUpdatedAt } : {}),
    storedAt: Date.now(),
  };

  const tabKeys = await getTabStorageKeys();
  const isNewKey = !tabKeys.includes(key);
  if (isNewKey && tabKeys.length >= MAX_CACHED_TABS) {
    await pruneOldTabStates(MAX_CACHED_TABS - 1);
  }

  await getStorageArea().set({ [key]: compactState });
}

export async function clearTabState(tabId: number): Promise<void> {
  await getStorageArea().remove(getTabStorageKey(tabId));
}

export async function reconcileOrphanedTabStates(openTabIds: Iterable<number>): Promise<void> {
  const validIds = new Set<number>();
  for (const id of openTabIds) {
    if (typeof id === 'number' && Number.isInteger(id) && id >= 0) {
      validIds.add(id);
    }
  }

  const tabKeys = await getTabStorageKeys();
  const orphanKeys: string[] = [];
  for (const key of tabKeys) {
    const suffix = key.slice(TAB_KEY_PREFIX.length);
    if (!/^\d+$/.test(suffix)) {
      orphanKeys.push(key);
      continue;
    }
    const tabId = Number(suffix);
    if (!Number.isSafeInteger(tabId) || !validIds.has(tabId)) {
      orphanKeys.push(key);
    }
  }

  if (orphanKeys.length > 0) {
    await getStorageArea().remove(orphanKeys);
  }
}

export async function clearAllTabAIAnalyses(): Promise<void> {
  const tabKeys = await getTabStorageKeys();
  if (tabKeys.length === 0) {
    return;
  }

  const allTabs = await getStorageArea().get(tabKeys);
  const updates: Record<string, TabAnalysisState> = {};

  for (const key of tabKeys) {
    const value = allTabs[key];
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      continue;
    }
    const tabState = value as TabAnalysisState;
    if (tabState.aiAnalysis !== undefined) {
      const { aiAnalysis: _removed, ...rest } = tabState;
      updates[key] = rest;
    }
  }

  if (Object.keys(updates).length > 0) {
    await getStorageArea().set(updates);
  }
}

export function getAllResumeSkills(resume: ResumeProfile): string[] {
  const seen = new Set<string>();
  const combined: string[] = [];
  for (const skill of [...resume.skills, ...resume.customSkills]) {
    const trimmed = skill.trim();
    if (!trimmed) continue;
    const key = trimmed.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      combined.push(trimmed);
    }
  }
  return combined;
}
