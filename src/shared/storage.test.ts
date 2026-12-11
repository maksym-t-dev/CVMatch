import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_SETTINGS,
  STORAGE_KEYS,
  clearAllTabAIAnalyses,
  loadPublicSettings,
  loadResume,
  loadResumeLibrary,
  loadSettings,
  loadTabState,
  saveResumeLibrary,
  saveSettings,
  saveTabState,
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
});
