import type {
  AIAgentProfile,
  ExtensionSettings,
  ResumeLibrary,
  ResumeProfile,
  SavedResumeProfile,
  TabAnalysisState,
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

const MAX_CACHED_TABS = 20;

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

function getStorageArea(): chrome.storage.StorageArea {
  return chrome.storage.local;
}

export function getTabStorageKey(tabId: number): string {
  return `${TAB_KEY_PREFIX}${tabId}`;
}

export async function loadResume(): Promise<ResumeProfile> {
  const result = await getStorageArea().get(STORAGE_KEYS.RESUME);
  const stored = result[STORAGE_KEYS.RESUME] as Partial<ResumeProfile> | undefined;
  if (!stored) return { ...DEFAULT_RESUME };
  return {
    rawText: stored.rawText ?? '',
    fileName: stored.fileName,
    skills: Array.isArray(stored.skills) ? stored.skills : [],
    customSkills: Array.isArray(stored.customSkills) ? stored.customSkills : [],
    updatedAt: stored.updatedAt ?? 0,
  };
}

export function deriveDefaultResumeName(
  resume: Pick<ResumeProfile, 'fileName'>,
  fallbackIndex?: number,
): string {
  const fileBase = resume.fileName?.replace(/\.pdf$/i, '').trim();
  if (fileBase) return fileBase;
  return fallbackIndex ? `Resume #${fallbackIndex}` : 'My Resume';
}

function sanitizeSavedResume(raw: unknown, index: number): SavedResumeProfile | null {
  if (!raw || typeof raw !== 'object') return null;
  const record = raw as Record<string, unknown>;
  const id = typeof record.id === 'string' ? record.id.trim() : '';
  if (!id) return null;

  const fileName =
    typeof record.fileName === 'string' && record.fileName.trim()
      ? record.fileName.trim()
      : undefined;
  const rawName = typeof record.name === 'string' ? record.name.trim() : '';

  return {
    id,
    name: rawName || deriveDefaultResumeName({ fileName }, index + 1),
    rawText: typeof record.rawText === 'string' ? record.rawText : '',
    fileName,
    skills: Array.isArray(record.skills)
      ? record.skills.filter((s): s is string => typeof s === 'string')
      : [],
    customSkills: Array.isArray(record.customSkills)
      ? record.customSkills.filter((s): s is string => typeof s === 'string')
      : [],
    updatedAt: typeof record.updatedAt === 'number' ? record.updatedAt : 0,
  };
}

export async function loadResumeLibrary(): Promise<ResumeLibrary> {
  const result = await getStorageArea().get([STORAGE_KEYS.RESUME_LIBRARY, STORAGE_KEYS.RESUME]);
  const storedLib = result[STORAGE_KEYS.RESUME_LIBRARY] as Partial<ResumeLibrary> | undefined;

  if (storedLib && typeof storedLib === 'object' && Array.isArray(storedLib.resumes)) {
    const resumes: SavedResumeProfile[] = [];
    const seenIds = new Set<string>();
    for (let i = 0; i < storedLib.resumes.length; i++) {
      const sanitized = sanitizeSavedResume(storedLib.resumes[i], i);
      if (sanitized && !seenIds.has(sanitized.id)) {
        seenIds.add(sanitized.id);
        resumes.push(sanitized);
      }
    }

    const activeResumeId =
      typeof storedLib.activeResumeId === 'string' && seenIds.has(storedLib.activeResumeId)
        ? storedLib.activeResumeId
        : (resumes[0]?.id ?? null);

    return { resumes, activeResumeId };
  }

  // Legacy migration from single cvmatch_resume_v1
  const legacyRaw = result[STORAGE_KEYS.RESUME] as Partial<ResumeProfile> | undefined;
  const legacy: ResumeProfile = {
    rawText: legacyRaw?.rawText ?? '',
    fileName: legacyRaw?.fileName,
    skills: Array.isArray(legacyRaw?.skills) ? legacyRaw.skills : [],
    customSkills: Array.isArray(legacyRaw?.customSkills) ? legacyRaw.customSkills : [],
    updatedAt: legacyRaw?.updatedAt ?? 0,
  };

  if (
    legacy.rawText.trim().length > 0 ||
    legacy.skills.length > 0 ||
    legacy.customSkills.length > 0
  ) {
    const migrated: SavedResumeProfile = {
      id: 'cv-migrated-default',
      name: deriveDefaultResumeName(legacy),
      ...legacy,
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

  for (let i = 0; i < library.resumes.length; i++) {
    const sanitized = sanitizeSavedResume(library.resumes[i], i);
    if (sanitized && !seenIds.has(sanitized.id)) {
      seenIds.add(sanitized.id);
      resumes.push(sanitized);
    }
  }

  const active =
    (library.activeResumeId
      ? resumes.find((item) => item.id === library.activeResumeId)
      : undefined) ??
    resumes[0] ??
    null;

  const now = Date.now();
  const activeResume: ResumeProfile = active
    ? {
        rawText: active.rawText,
        fileName: active.fileName,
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
  const updated: ResumeProfile = {
    ...resume,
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
    const nextResumes = storedLib.resumes.map((item) =>
      item && typeof item === 'object' && item.id === storedLib.activeResumeId
        ? { ...item, ...updated }
        : item,
    );
    await getStorageArea().set({
      [STORAGE_KEYS.RESUME]: updated,
      [STORAGE_KEYS.RESUME_LIBRARY]: {
        resumes: nextResumes,
        activeResumeId: storedLib.activeResumeId,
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
  if (!raw || typeof raw !== 'object') return null;
  const record = raw as Record<string, unknown>;
  const id = typeof record.id === 'string' ? record.id.trim() : '';
  const provider = record.provider;
  if (!id || (provider !== 'gemini' && provider !== 'openai')) {
    return null;
  }

  const defaultModel = provider === 'gemini' ? 'gemini-4-hydrogen' : 'gpt-6.2-sol';
  const model =
    typeof record.model === 'string' && record.model.trim() ? record.model.trim() : defaultModel;
  const rawName = typeof record.name === 'string' ? record.name.trim() : '';
  const name = rawName || `${provider === 'gemini' ? 'Gemini' : 'OpenAI'} (${model})`;

  return {
    id,
    name,
    provider,
    model,
    apiKey,
    updatedAt: typeof record.updatedAt === 'number' ? record.updatedAt : 0,
  };
}

function mergeSettings(
  stored: Partial<ExtensionSettings> | undefined,
  apiKey: string,
  agentSecrets: Record<string, string>,
  options: { migrateLegacyAgent?: boolean } = {},
): ExtensionSettings {
  const ai = {
    ...DEFAULT_SETTINGS.ai,
    ...(stored?.ai ?? {}),
    apiKey,
  };

  const rawAgents = Array.isArray(stored?.aiAgents) ? stored.aiAgents : [];
  const aiAgents: AIAgentProfile[] = [];
  const seenIds = new Set<string>();

  for (const rawAgent of rawAgents) {
    const rawId =
      rawAgent && typeof rawAgent === 'object' && typeof (rawAgent as { id?: unknown }).id === 'string'
        ? (rawAgent as { id: string }).id.trim()
        : '';
    if (!rawId || seenIds.has(rawId)) continue;
    const secretKey =
      typeof agentSecrets[rawId] === 'string'
        ? agentSecrets[rawId]
        : typeof (rawAgent as { apiKey?: unknown }).apiKey === 'string' && options.migrateLegacyAgent
          ? ((rawAgent as { apiKey: string }).apiKey ?? '')
          : '';
    const sanitized = sanitizeAgent(rawAgent, secretKey);
    if (sanitized) {
      seenIds.add(sanitized.id);
      aiAgents.push(sanitized);
    }
  }

  let activeAgentId =
    typeof stored?.activeAgentId === 'string' && seenIds.has(stored.activeAgentId)
      ? stored.activeAgentId
      : null;

  // Transparently migrate legacy single-provider configuration into a saved agent
  if (
    options.migrateLegacyAgent &&
    !Array.isArray(stored?.aiAgents) &&
    aiAgents.length === 0 &&
    (ai.provider === 'gemini' || ai.provider === 'openai') &&
    apiKey.trim().length > 0
  ) {
    const migratedId = 'agent-migrated-default';
    aiAgents.push({
      id: migratedId,
      name: ai.provider === 'gemini' ? 'Gemini (Default)' : 'OpenAI (Default)',
      provider: ai.provider,
      model: ai.model,
      apiKey,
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

  const theme =
    stored?.theme === 'system' || stored?.theme === 'dark' || stored?.theme === 'light'
      ? stored.theme
      : DEFAULT_SETTINGS.theme;

  return {
    theme,
    ai: syncedAI,
    aiAgents,
    activeAgentId,
    highlight: {
      ...DEFAULT_SETTINGS.highlight,
      ...(stored?.highlight ?? {}),
    },
  };
}

/**
 * Loads settings with all AI API keys masked (`""`) for untrusted page content scripts.
 */
export async function loadPublicSettings(): Promise<ExtensionSettings> {
  const result = await getStorageArea().get(STORAGE_KEYS.SETTINGS);
  const stored = result[STORAGE_KEYS.SETTINGS] as Partial<ExtensionSettings> | undefined;
  return mergeSettings(stored, '', {}, { migrateLegacyAgent: false });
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

  const agentSecrets: Record<string, string> = {};
  if (agentSecretsRaw && typeof agentSecretsRaw === 'object' && !Array.isArray(agentSecretsRaw)) {
    for (const [id, val] of Object.entries(agentSecretsRaw as Record<string, unknown>)) {
      if (typeof val === 'string') {
        agentSecrets[id] = val;
      }
    }
  }

  return mergeSettings(stored, apiKey, agentSecrets, { migrateLegacyAgent: true });
}

/**
 * Persists extension settings while storing `ai.apiKey` and per-agent API keys in separate storage keys
 * so content scripts reading `cvmatch_settings_v1` do not pull secrets into page renderers.
 */
export async function saveSettings(settings: ExtensionSettings): Promise<void> {
  const activeAgent = settings.activeAgentId
    ? settings.aiAgents.find((agent) => agent.id === settings.activeAgentId) ?? null
    : null;

  const syncedAI = activeAgent
    ? {
        provider: activeAgent.provider,
        model: activeAgent.model,
        apiKey: activeAgent.apiKey,
      }
    : settings.ai;

  const agentSecrets: Record<string, string> = {};
  const publicAgents: AIAgentProfile[] = settings.aiAgents.map((agent) => {
    agentSecrets[agent.id] = agent.apiKey ?? '';
    return {
      ...agent,
      apiKey: '',
    };
  });

  const publicSettings: ExtensionSettings = {
    theme: settings.theme,
    ai: {
      ...syncedAI,
      apiKey: '',
    },
    aiAgents: publicAgents,
    activeAgentId: activeAgent ? activeAgent.id : settings.activeAgentId,
    highlight: {
      ...settings.highlight,
    },
  };

  await getStorageArea().set({
    [STORAGE_KEYS.SETTINGS]: publicSettings,
    [STORAGE_KEYS.AI_SECRET]: syncedAI.apiKey ?? '',
    [STORAGE_KEYS.AI_AGENT_SECRETS]: agentSecrets,
  });
}

export async function loadTabState(tabId: number): Promise<TabAnalysisState | null> {
  const key = getTabStorageKey(tabId);
  const result = await getStorageArea().get(key);
  const state = result[key] as TabAnalysisState | undefined;
  return state ?? null;
}

async function pruneOldTabStates(): Promise<void> {
  const all = await getStorageArea().get(null);
  const tabEntries: Array<[string, TabAnalysisState]> = [];

  for (const [key, value] of Object.entries(all)) {
    if (key.startsWith(TAB_KEY_PREFIX) && value && typeof value === 'object') {
      tabEntries.push([key, value as TabAnalysisState]);
    }
  }

  if (tabEntries.length <= MAX_CACHED_TABS) {
    return;
  }

  tabEntries.sort((a, b) => (a[1].job?.extractedAt ?? 0) - (b[1].job?.extractedAt ?? 0));
  const keysToRemove = tabEntries.slice(0, tabEntries.length - MAX_CACHED_TABS).map(([key]) => key);
  if (keysToRemove.length > 0) {
    await getStorageArea().remove(keysToRemove);
  }
}

export async function saveTabState(state: TabAnalysisState): Promise<void> {
  const key = getTabStorageKey(state.tabId);
  // Omit raw highlight spans from storage persistence to keep per-tab cache compact
  const compactState: TabAnalysisState = {
    ...state,
    match: {
      ...state.match,
      spans: [],
    },
  };

  await getStorageArea().set({ [key]: compactState });
  await pruneOldTabStates();
}

export async function clearTabState(tabId: number): Promise<void> {
  await getStorageArea().remove(getTabStorageKey(tabId));
}

export async function clearAllTabAIAnalyses(): Promise<void> {
  const all = await getStorageArea().get(null);
  const updates: Record<string, TabAnalysisState> = {};

  for (const [key, value] of Object.entries(all)) {
    if (!key.startsWith(TAB_KEY_PREFIX) || !value || typeof value !== 'object') {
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
