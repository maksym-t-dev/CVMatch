import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_SETTINGS,
  MAX_AI_AGENTS,
  MAX_API_KEY_LENGTH,
  MAX_RESUMES,
  MAX_RESUME_NAME_LENGTH,
  MAX_RESUME_RAW_TEXT_LENGTH,
  MAX_SKILLS_COUNT,
  MAX_SKILL_LENGTH,
  MAX_TAB_COMPANY_LENGTH,
  MAX_TAB_DESCRIPTION_LENGTH,
  MAX_TAB_TITLE_LENGTH,
  MAX_TAB_URL_LENGTH,
  STORAGE_KEYS,
  clearAllTabAIAnalyses,
  loadPublicSettings,
  loadResume,
  loadResumeLibrary,
  loadSettings,
  loadTabState,
  migrateLegacySecretsIfNeeded,
  reconcileOrphanedTabStates,
  saveHighlightSettings,
  saveResumeLibrary,
  saveSettings,
  saveTabState,
  saveThemeSetting,
} from './storage';
import type { TabAnalysisState } from './types';

function createMemoryStorage(): chrome.storage.StorageArea {
  const store: Record<string, unknown> = {};
  return {
    get: vi.fn(async (keys?: string | string[] | Record<string, unknown> | null) => {
      if (keys === null || keys === undefined) {
        return { ...store };
      }
      if (typeof keys === 'string') {
        return keys in store ? { [keys]: store[keys] } : {};
      }
      if (Array.isArray(keys)) {
        const out: Record<string, unknown> = {};
        for (const k of keys) {
          if (k in store) out[k] = store[k];
        }
        return out;
      }
      const out: Record<string, unknown> = {};
      for (const [k, def] of Object.entries(keys)) {
        out[k] = k in store ? store[k] : def;
      }
      return out;
    }),
    set: vi.fn(async (items: Record<string, unknown>) => {
      Object.assign(store, items);
    }),
    remove: vi.fn(async (keys: string | string[]) => {
      const list = Array.isArray(keys) ? keys : [keys];
      for (const k of list) {
        delete store[k];
      }
    }),
  } as unknown as chrome.storage.StorageArea;
}

describe('storage isolation and secret separation', () => {
  beforeEach(() => {
    const local = createMemoryStorage();
    vi.stubGlobal('chrome', {
      storage: { local },
    });
  });

  it('stores ai.apiKey separately from public settings and persists theme + current default model', async () => {
    expect(DEFAULT_SETTINGS.theme).toBe('system');
    expect((await loadPublicSettings()).theme).toBe('system');
    expect(DEFAULT_SETTINGS.ai.model).toBe('gemini-4-hydrogen');

    await saveSettings({
      ...DEFAULT_SETTINGS,
      theme: 'light',
      ai: { provider: 'gemini', apiKey: 'AIza-secret-123', model: 'gemini-4-hydrogen' },
    });

    const publicSettings = await loadPublicSettings();
    expect(publicSettings.theme).toBe('light');
    expect(publicSettings.ai.provider).toBe('gemini');
    expect(publicSettings.ai.apiKey).toBe('');

    const fullSettings = await loadSettings();
    expect(fullSettings.theme).toBe('light');
    expect(fullSettings.ai.apiKey).toBe('AIza-secret-123');

    const rawPublic = await chrome.storage.local.get(STORAGE_KEYS.SETTINGS);
    expect((rawPublic[STORAGE_KEYS.SETTINGS] as { ai: { apiKey: string } }).ai.apiKey).toBe('');
  });

  it('isolates concurrent tab saves, strips spans, and clears cached AI analyses', async () => {
    const makeState = (tabId: number): TabAnalysisState => ({
      tabId,
      job: {
        url: `https://www.linkedin.com/jobs/view/${tabId}`,
        title: `Role ${tabId}`,
        company: 'Acme',
        description: 'TypeScript',
        source: 'linkedin',
        extractedAt: tabId * 1000,
      },
      match: {
        score: 100,
        matchedSkills: [],
        missingSkills: [],
        totalJobSkills: 1,
        spans: [
          {
            term: 'TypeScript',
            skillName: 'TypeScript',
            category: 'frontend',
            status: 'matched',
            start: 0,
            end: 10,
          },
        ],
        analyzedAt: 1000,
      },
      aiAnalysis: {
        provider: 'gemini',
        model: 'gemini-2.5-flash',
        fitScore: 95,
        summary: 'Great fit',
        strengths: [],
        criticalGaps: [],
        niceToHaveGaps: [],
        resumeTips: [],
        analyzedAt: 1000,
      },
      resumeUpdatedAt: 500,
    });

    await Promise.all([saveTabState(makeState(1)), saveTabState(makeState(2))]);

    const t1 = await loadTabState(1);
    const t2 = await loadTabState(2);
    expect(t1?.job.title).toBe('Role 1');
    expect(t2?.job.title).toBe('Role 2');
    expect(t1?.match.spans).toEqual([]);

    await clearAllTabAIAnalyses();
    const t1After = await loadTabState(1);
    const t2After = await loadTabState(2);
    expect(t1After?.aiAnalysis).toBeUndefined();
    expect(t2After?.aiAnalysis).toBeUndefined();
    expect(t1After?.job.title).toBe('Role 1');
  });

  it('isolates per-agent API keys from public settings and migrates legacy single-provider settings', async () => {
    await saveSettings({
      ...DEFAULT_SETTINGS,
      activeAgentId: 'a2',
      aiAgents: [
        {
          id: 'a1',
          name: 'Work Gemini',
          provider: 'gemini',
          model: 'gemini-4-hydrogen',
          apiKey: 'AIza-work-1',
          updatedAt: 100,
        },
        {
          id: 'a2',
          name: 'Personal GPT-6',
          provider: 'openai',
          model: 'gpt-6.2-sol',
          apiKey: 'sk-personal-2',
          updatedAt: 200,
        },
      ],
    });

    const publicSettings = await loadPublicSettings();
    expect(publicSettings.activeAgentId).toBe('a2');
    expect(publicSettings.aiAgents).toHaveLength(2);
    expect(publicSettings.aiAgents[0].apiKey).toBe('');
    expect(publicSettings.aiAgents[1].apiKey).toBe('');
    expect(publicSettings.ai.apiKey).toBe('');

    const rawSecrets = await chrome.storage.local.get(STORAGE_KEYS.AI_AGENT_SECRETS);
    expect(rawSecrets[STORAGE_KEYS.AI_AGENT_SECRETS]).toEqual({
      a1: 'AIza-work-1',
      a2: 'sk-personal-2',
    });

    const fullSettings = await loadSettings();
    expect(fullSettings.aiAgents[0].apiKey).toBe('AIza-work-1');
    expect(fullSettings.aiAgents[1].apiKey).toBe('sk-personal-2');
    expect(fullSettings.ai).toEqual({
      provider: 'openai',
      model: 'gpt-6.2-sol',
      apiKey: 'sk-personal-2',
    });

    // Legacy migration when aiAgents key is absent
    await chrome.storage.local.set({
      [STORAGE_KEYS.SETTINGS]: {
        theme: 'dark',
        ai: { provider: 'gemini', model: 'gemini-4-neon', apiKey: '' },
        highlight: DEFAULT_SETTINGS.highlight,
      },
      [STORAGE_KEYS.AI_SECRET]: 'AIza-legacy-key',
    });
    const migrated = await loadSettings();
    expect(migrated.aiAgents).toHaveLength(1);
    expect(migrated.aiAgents[0].name).toBe('Gemini (Default)');
    expect(migrated.aiAgents[0].apiKey).toBe('AIza-legacy-key');
    expect(migrated.activeAgentId).toBe(migrated.aiAgents[0].id);
  });

  it('saves multiple CVs, switches active CV to STORAGE_KEYS.RESUME, and migrates legacy single CV', async () => {
    await saveResumeLibrary({
      activeResumeId: 'cv-fe',
      resumes: [
        {
          id: 'cv-fe',
          name: 'Frontend React CV',
          rawText: 'React TypeScript',
          fileName: 'frontend.pdf',
          skills: ['React', 'TypeScript'],
          customSkills: [],
          updatedAt: 100,
        },
        {
          id: 'cv-ai',
          name: 'GenAI Engineer CV',
          rawText: 'Python LLM RAG',
          skills: ['Python', 'LLM'],
          customSkills: ['RAG'],
          updatedAt: 200,
        },
      ],
    });

    const lib1 = await loadResumeLibrary();
    expect(lib1.resumes).toHaveLength(2);
    expect(lib1.activeResumeId).toBe('cv-fe');
    expect((await loadResume()).skills).toEqual(['React', 'TypeScript']);

    await saveResumeLibrary({ resumes: lib1.resumes, activeResumeId: 'cv-ai' });
    const activeAfterSwitch = await loadResume();
    expect(activeAfterSwitch.skills).toEqual(['Python', 'LLM']);
    expect(activeAfterSwitch.customSkills).toEqual(['RAG']);

    // Legacy single-CV migration when RESUME_LIBRARY is absent
    await chrome.storage.local.remove(STORAGE_KEYS.RESUME_LIBRARY);
    await chrome.storage.local.set({
      [STORAGE_KEYS.RESUME]: {
        rawText: 'Docker Go',
        fileName: 'Backend_CV.pdf',
        skills: ['Docker', 'Go'],
        customSkills: [],
        updatedAt: 300,
      },
    });
    const migratedLib = await loadResumeLibrary();
    expect(migratedLib.resumes).toHaveLength(1);
    expect(migratedLib.resumes[0].name).toBe('Backend_CV');
    expect(migratedLib.activeResumeId).toBe(migratedLib.resumes[0].id);
  });

  it('migrates legacy plaintext secrets out of cvmatch_settings_v1 without overwriting newer secrets', async () => {
    await chrome.storage.local.set({
      [STORAGE_KEYS.SETTINGS]: {
        theme: 'dark',
        ai: { provider: 'openai', model: 'gpt-6.2-sol', apiKey: 'sk-old-legacy' },
        aiAgents: [
          {
            id: 'a1',
            name: 'Existing Agent',
            provider: 'gemini',
            model: 'gemini-4-hydrogen',
            apiKey: 'AIza-old-a1',
            updatedAt: 1,
          },
          {
            id: 'a2',
            name: 'Legacy Only Agent',
            provider: 'openai',
            model: 'gpt-6.2-sol',
            apiKey: 'sk-legacy-a2',
            updatedAt: 2,
          },
        ],
        activeAgentId: 'a1',
        highlight: DEFAULT_SETTINGS.highlight,
      },
      [STORAGE_KEYS.AI_SECRET]: 'sk-newer-secret',
      [STORAGE_KEYS.AI_AGENT_SECRETS]: {
        a1: 'AIza-newer-a1',
      },
    });

    await migrateLegacySecretsIfNeeded();

    const raw = await chrome.storage.local.get([
      STORAGE_KEYS.SETTINGS,
      STORAGE_KEYS.AI_SECRET,
      STORAGE_KEYS.AI_AGENT_SECRETS,
    ]);
    const scrubbedSettings = raw[STORAGE_KEYS.SETTINGS] as {
      ai: { apiKey: string };
      aiAgents: Array<{ id: string; apiKey: string }>;
    };
    expect(scrubbedSettings.ai.apiKey).toBe('');
    expect(scrubbedSettings.aiAgents[0].apiKey).toBe('');
    expect(scrubbedSettings.aiAgents[1].apiKey).toBe('');
    expect(raw[STORAGE_KEYS.AI_SECRET]).toBe('sk-newer-secret');
    expect(raw[STORAGE_KEYS.AI_AGENT_SECRETS]).toEqual({
      a1: 'AIza-newer-a1',
      a2: 'sk-legacy-a2',
    });
  });

  it('saveThemeSetting and saveHighlightSettings never read or rewrite secret keys', async () => {
    await saveSettings({
      ...DEFAULT_SETTINGS,
      theme: 'light',
      activeAgentId: 'a1',
      aiAgents: [
        {
          id: 'a1',
          name: 'Gemini',
          provider: 'gemini',
          model: 'gemini-4-hydrogen',
          apiKey: 'AIza-untouched',
          updatedAt: 10,
        },
      ],
    });

    const getSpy = chrome.storage.local.get as ReturnType<typeof vi.fn>;
    const setSpy = chrome.storage.local.set as ReturnType<typeof vi.fn>;
    getSpy.mockClear();
    setSpy.mockClear();

    await saveThemeSetting('dark');
    await saveHighlightSettings({
      enabled: false,
      autoAnalyzeLinkedIn: true,
      showFloatingWidget: false,
    });

    for (const call of getSpy.mock.calls) {
      expect(call[0]).toBe(STORAGE_KEYS.SETTINGS);
    }
    for (const call of setSpy.mock.calls) {
      const keys = Object.keys(call[0] as Record<string, unknown>);
      expect(keys).toEqual([STORAGE_KEYS.SETTINGS]);
    }

    const loaded = await loadSettings();
    expect(loaded.theme).toBe('dark');
    expect(loaded.highlight).toEqual({
      enabled: false,
      autoAnalyzeLinkedIn: true,
      showFloatingWidget: false,
    });
    expect(loaded.ai.apiKey).toBe('AIza-untouched');
    expect(loaded.aiAgents[0].apiKey).toBe('AIza-untouched');
  });

  it('evicts oldest tab by storedAt before write even if extractedAt is spoofed far in the future', async () => {
    const store: Record<string, unknown> = {
      [STORAGE_KEYS.AI_SECRET]: 'secret-should-not-be-read',
    };
    const getMock = vi.fn(async (keys?: string | string[] | Record<string, unknown> | null) => {
      if (keys === null || keys === undefined) return { ...store };
      if (typeof keys === 'string') return keys in store ? { [keys]: store[keys] } : {};
      if (Array.isArray(keys)) {
        const out: Record<string, unknown> = {};
        for (const k of keys) {
          if (k in store) out[k] = store[k];
        }
        return out;
      }
      return {};
    });
    const setMock = vi.fn(async (items: Record<string, unknown>) => {
      Object.assign(store, items);
    });
    const removeMock = vi.fn(async (keys: string | string[]) => {
      for (const k of Array.isArray(keys) ? keys : [keys]) {
        delete store[k];
      }
    });
    const getKeysMock = vi.fn(async () => Object.keys(store));

    vi.stubGlobal('chrome', {
      storage: {
        local: {
          get: getMock,
          set: setMock,
          remove: removeMock,
          getKeys: getKeysMock,
        },
      },
    });

    vi.useFakeTimers();
    try {
      for (let tabId = 1; tabId <= 20; tabId++) {
        vi.setSystemTime(1_000 + tabId * 10);
        await saveTabState({
          tabId,
          job: {
            url: `https://example.com/jobs/${tabId}`,
            title: `Job ${tabId}`,
            company: 'Acme',
            description: 'TypeScript',
            source: 'generic',
            // Tab 1 spoofs extractedAt far in the future trying to pin itself
            extractedAt: tabId === 1 ? 999_999_999_999 : tabId * 100,
          },
          match: {
            score: 80,
            matchedSkills: [],
            missingSkills: [],
            totalJobSkills: 1,
            spans: [],
            analyzedAt: 1000,
          },
          storedAt: tabId === 1 ? 999_999_999_999 : undefined,
        });
      }

      // Overwriting storedAt ensures tab 1 actually got 1010, NOT 999_999_999_999
      expect((store['cvmatch_tab_1'] as TabAnalysisState).storedAt).toBe(1_010);

      getMock.mockClear();
      vi.setSystemTime(5_000);
      await saveTabState({
        tabId: 21,
        job: {
          url: 'https://example.com/jobs/21',
          title: 'Job 21',
          company: 'Acme',
          description: 'TypeScript',
          source: 'generic',
          extractedAt: 1,
        },
        match: {
          score: 75,
          matchedSkills: [],
          missingSkills: [],
          totalJobSkills: 1,
          spans: [],
          analyzedAt: 5000,
        },
      });

      // Tab 1 (oldest storedAt) must be evicted; tab 21 must exist; total cached tabs === 20
      expect('cvmatch_tab_1' in store).toBe(false);
      expect('cvmatch_tab_2' in store).toBe(true);
      expect('cvmatch_tab_21' in store).toBe(true);

      // Verify getKeys prevented reading AI_SECRET
      for (const call of getMock.mock.calls) {
        const arg = call[0];
        expect(arg).not.toBeNull();
        if (Array.isArray(arg)) {
          expect(arg).not.toContain(STORAGE_KEYS.AI_SECRET);
        }
      }

      await reconcileOrphanedTabStates([2, 21]);
      expect('cvmatch_tab_2' in store).toBe(true);
      expect('cvmatch_tab_21' in store).toBe(true);
      expect('cvmatch_tab_3' in store).toBe(false);
      expect(store[STORAGE_KEYS.AI_SECRET]).toBe('secret-should-not-be-read');
    } finally {
      vi.useRealTimers();
    }
  });

  it('clamps bounds and strips control/BiDi characters while preserving newlines in text fields', async () => {
    const oversizedResumes = Array.from({ length: MAX_RESUMES + 5 }, (_, i) => ({
      id: `cv-${i}`,
      name: `Name\u202E\u0000${'A'.repeat(MAX_RESUME_NAME_LENGTH + 20)}`,
      rawText: `Line 1\nLine 2\r\n\tIndented\u0000\u202E${'x'.repeat(MAX_RESUME_RAW_TEXT_LENGTH + 50)}`,
      fileName: `cv\u0000\u202E.pdf`,
      skills: Array.from({ length: MAX_SKILLS_COUNT + 10 }, () => 'S'.repeat(MAX_SKILL_LENGTH + 10)),
      customSkills: [],
      updatedAt: 123,
    }));

    const { library, activeResume } = await saveResumeLibrary({
      resumes: oversizedResumes,
      activeResumeId: 'cv-0',
    });

    expect(library.resumes).toHaveLength(MAX_RESUMES);
    expect(library.resumes[0].name.length).toBeLessThanOrEqual(MAX_RESUME_NAME_LENGTH);
    expect(library.resumes[0].name).not.toContain('\u202E');
    expect(library.resumes[0].name).not.toContain('\u0000');
    expect(library.resumes[0].fileName).toBe('cv.pdf');
    expect(activeResume.rawText.startsWith('Line 1\nLine 2\r\n\tIndented')).toBe(true);
    expect(activeResume.rawText).not.toContain('\u0000');
    expect(activeResume.rawText).not.toContain('\u202E');
    expect(activeResume.rawText.length).toBeLessThanOrEqual(MAX_RESUME_RAW_TEXT_LENGTH);
    expect(activeResume.skills).toHaveLength(MAX_SKILLS_COUNT);
    expect(activeResume.skills[0].length).toBe(MAX_SKILL_LENGTH);

    await saveSettings({
      ...DEFAULT_SETTINGS,
      activeAgentId: 'agent-0',
      aiAgents: Array.from({ length: MAX_AI_AGENTS + 5 }, (_, i) => ({
        id: `agent-${i}`,
        name: `Agent ${i}`,
        provider: 'openai' as const,
        model: 'gpt-6.2-sol',
        apiKey: 'k'.repeat(MAX_API_KEY_LENGTH + 50),
        updatedAt: i,
      })),
    });

    const loadedSettings = await loadSettings();
    expect(loadedSettings.aiAgents).toHaveLength(MAX_AI_AGENTS);
    expect(loadedSettings.aiAgents[0].apiKey).toHaveLength(MAX_API_KEY_LENGTH);

    await saveTabState({
      tabId: 99,
      job: {
        url: `https://example.com/${'u'.repeat(MAX_TAB_URL_LENGTH + 20)}`,
        title: `Title\u202E${'t'.repeat(MAX_TAB_TITLE_LENGTH + 20)}`,
        company: `Co\u0000${'c'.repeat(MAX_TAB_COMPANY_LENGTH + 20)}`,
        description: `Desc line 1\nDesc line 2\u0000${'d'.repeat(MAX_TAB_DESCRIPTION_LENGTH + 20)}`,
        source: 'generic',
        extractedAt: 100,
      },
      match: {
        score: Number.NaN,
        matchedSkills: [],
        missingSkills: [],
        totalJobSkills: 1,
        spans: [],
        analyzedAt: 100,
      },
    });

    const tab = await loadTabState(99);
    expect(tab?.job.url.length).toBeLessThanOrEqual(MAX_TAB_URL_LENGTH);
    expect(tab?.job.title.length).toBeLessThanOrEqual(MAX_TAB_TITLE_LENGTH);
    expect(tab?.job.title).not.toContain('\u202E');
    expect(tab?.job.company.length).toBeLessThanOrEqual(MAX_TAB_COMPANY_LENGTH);
    expect(tab?.job.company).not.toContain('\u0000');
    expect(tab?.job.description.startsWith('Desc line 1\nDesc line 2')).toBe(true);
    expect(tab?.job.description).not.toContain('\u0000');
    expect(tab?.job.description.length).toBeLessThanOrEqual(MAX_TAB_DESCRIPTION_LENGTH);
    expect(tab?.match.score).toBe(0);
  });
});
