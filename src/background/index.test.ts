import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { GetStatePayload, SelectAIAgentPayload, SelectResumePayload } from '../shared/messages';
import {
  DEFAULT_SETTINGS,
  STORAGE_KEYS,
  loadTabState,
  saveResumeLibrary,
  saveSettings,
  saveTabState,
} from '../shared/storage';
import type { JobContext, MatchAnalysisResult, TabAnalysisState } from '../shared/types';

vi.mock('../services/ai-client', () => ({
  runAIAnalysis: vi.fn(),
  testAIConnection: vi.fn(async () => ({ ok: true as const, model: 'gemini-4-hydrogen' })),
}));

vi.mock('../shared/permissions', () => ({
  hasAIHostPermission: vi.fn(async () => true),
}));

import { runAIAnalysis } from '../services/ai-client';
import {
  handleRuntimeMessage,
  isOptionsPageSender,
  isPopupPageSender,
  isTopFrameContentScript,
  isTrustedExtensionPage,
} from './index';

const EXT_ID = 'test-id';

function createMemoryStorage() {
  const store: Record<string, unknown> = {};
  return {
    store,
    area: {
      get: vi.fn(async (keys?: string | string[] | Record<string, unknown> | null) => {
        if (keys === null || keys === undefined) return { ...store };
        if (typeof keys === 'string') return keys in store ? { [keys]: store[keys] } : {};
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
        for (const k of Array.isArray(keys) ? keys : [keys]) {
          delete store[k];
        }
      }),
      getKeys: vi.fn(async () => Object.keys(store)),
      setAccessLevel: vi.fn(async () => undefined),
    } as unknown as chrome.storage.StorageArea,
  };
}

function makeJob(url = 'https://www.linkedin.com/jobs/view/123'): JobContext {
  return {
    url,
    title: 'Senior Engineer',
    company: 'Acme Corp',
    description: 'TypeScript and React required',
    source: 'linkedin',
    extractedAt: 1000,
  };
}

function makeMatch(score = 80): MatchAnalysisResult {
  return {
    score,
    matchedSkills: [],
    missingSkills: [],
    totalJobSkills: 2,
    spans: [],
    analyzedAt: 1000,
  };
}

describe('background runtime security and message handling', () => {
  let sendMessageMock: ReturnType<typeof vi.fn>;
  let queryTabsMock: ReturnType<typeof vi.fn>;
  let getTabMock: ReturnType<typeof vi.fn>;
  let setBadgeTextMock: ReturnType<typeof vi.fn>;
  let setBadgeBgMock: ReturnType<typeof vi.fn>;
  let setBadgeTextColorMock: ReturnType<typeof vi.fn>;
  let executeScriptMock: ReturnType<typeof vi.fn>;
  let openOptionsPageMock: ReturnType<typeof vi.fn>;

  beforeEach(async () => {
    vi.clearAllMocks();
    const mem = createMemoryStorage();
    sendMessageMock = vi.fn(async () => ({ ok: true, data: { found: true } }));
    queryTabsMock = vi.fn(async () => [
      { id: 10, url: 'https://www.linkedin.com/jobs/view/123' },
      { id: 20, url: 'https://jobs.example.com/role/9' },
      { id: 30, url: 'chrome://extensions' },
    ]);
    getTabMock = vi.fn(async (id: number) => ({
      id,
      url: 'https://www.linkedin.com/jobs/view/123',
    }));
    setBadgeTextMock = vi.fn(async () => undefined);
    setBadgeBgMock = vi.fn(async () => undefined);
    setBadgeTextColorMock = vi.fn(async () => undefined);
    executeScriptMock = vi.fn(async () => undefined);
    openOptionsPageMock = vi.fn(async () => undefined);

    vi.stubGlobal('chrome', {
      runtime: {
        id: EXT_ID,
        getURL: (path: string) => `chrome-extension://${EXT_ID}/${path.replace(/^\/+/, '')}`,
        openOptionsPage: openOptionsPageMock,
      },
      storage: { local: mem.area },
      tabs: {
        query: queryTabsMock,
        get: getTabMock,
        sendMessage: sendMessageMock,
      },
      action: {
        setBadgeText: setBadgeTextMock,
        setBadgeBackgroundColor: setBadgeBgMock,
        setBadgeTextColor: setBadgeTextColorMock,
      },
      scripting: {
        executeScript: executeScriptMock,
      },
    });

    await saveSettings({
      ...DEFAULT_SETTINGS,
      theme: 'dark',
      activeAgentId: 'agent-1',
      aiAgents: [
        {
          id: 'agent-1',
          name: 'Work Gemini',
          provider: 'gemini',
          model: 'gemini-4-hydrogen',
          apiKey: 'AIza-top-secret-key',
          updatedAt: 100,
        },
        {
          id: 'agent-2',
          name: 'Personal OpenAI',
          provider: 'openai',
          model: 'gpt-6.2-sol',
          apiKey: 'sk-personal-secret',
          updatedAt: 200,
        },
      ],
    });

    await saveResumeLibrary({
      activeResumeId: 'cv-1',
      resumes: [
        {
          id: 'cv-1',
          name: 'Main CV',
          rawText: 'Sensitive private resume text with contact info',
          fileName: 'Jane_Doe_CV.pdf',
          skills: ['TypeScript', 'React'],
          customSkills: ['GraphQL'],
          updatedAt: 500,
        },
      ],
    });
  });

  const optionsInTabSender: chrome.runtime.MessageSender = {
    id: EXT_ID,
    url: `chrome-extension://${EXT_ID}/options.html`,
    tab: {
      id: 99,
      index: 0,
      pinned: false,
      highlighted: false,
      windowId: 1,
      active: true,
      incognito: false,
      selected: false,
      discarded: false,
      autoDiscardable: true,
      frozen: false,
      groupId: -1,
    },
  };

  const popupSender: chrome.runtime.MessageSender = {
    id: EXT_ID,
    url: `chrome-extension://${EXT_ID}/popup.html`,
  };

  const contentSender: chrome.runtime.MessageSender = {
    id: EXT_ID,
    url: 'https://www.linkedin.com/jobs/view/123',
    frameId: 0,
    tab: {
      id: 10,
      url: 'https://www.linkedin.com/jobs/view/123',
      index: 0,
      pinned: false,
      highlighted: false,
      windowId: 1,
      active: true,
      incognito: false,
      selected: false,
      discarded: false,
      autoDiscardable: true,
      frozen: false,
      groupId: -1,
    },
  };

  it('classifies options (even in a tab), popup, top-frame content, and rejects subframes', () => {
    expect(isOptionsPageSender(optionsInTabSender)).toBe(true);
    expect(isTrustedExtensionPage(optionsInTabSender)).toBe(true);
    expect(isTopFrameContentScript(optionsInTabSender)).toBe(false);

    expect(isPopupPageSender(popupSender)).toBe(true);
    expect(isTrustedExtensionPage(popupSender)).toBe(true);

    expect(isTopFrameContentScript(contentSender)).toBe(true);
    expect(isTrustedExtensionPage(contentSender)).toBe(false);

    expect(isTopFrameContentScript({ ...contentSender, frameId: 2 })).toBe(false);
    expect(isTopFrameContentScript({ ...contentSender, id: 'evil-ext' })).toBe(false);
  });

  it('rejects messages from external extension IDs', async () => {
    const externalSender: chrome.runtime.MessageSender = {
      id: 'other-extension-id',
      url: `chrome-extension://other-extension-id/popup.html`,
    };
    await expect(handleRuntimeMessage({ type: 'GET_STATE' }, externalSender)).rejects.toThrow(
      /Unauthorized/,
    );
  });

  it('blocks content scripts from privileged trusted-UI-only actions', async () => {
    await expect(
      handleRuntimeMessage(
        { type: 'SAVE_SETTINGS', settings: DEFAULT_SETTINGS },
        contentSender,
      ),
    ).rejects.toThrow(/Unauthorized/);

    await expect(
      handleRuntimeMessage(
        { type: 'SAVE_HIGHLIGHT_SETTINGS', highlight: DEFAULT_SETTINGS.highlight },
        contentSender,
      ),
    ).rejects.toThrow(/Unauthorized/);

    await expect(
      handleRuntimeMessage(
        { type: 'SAVE_RESUME_LIBRARY', resumes: [], activeResumeId: null },
        contentSender,
      ),
    ).rejects.toThrow(/Unauthorized/);

    await expect(
      handleRuntimeMessage(
        {
          type: 'TEST_AI_CONNECTION',
          settings: { provider: 'gemini', model: 'gemini-4-hydrogen', apiKey: 'test' },
        },
        contentSender,
      ),
    ).rejects.toThrow(/Unauthorized/);

    await expect(
      handleRuntimeMessage({ type: 'REQUEST_PAGE_SCAN', tabId: 10 }, contentSender),
    ).rejects.toThrow(/Unauthorized/);
  });

  it('returns full API keys to tab-hosted options.html in GET_STATE and SELECT_AI_AGENT', async () => {
    const state = (await handleRuntimeMessage(
      { type: 'GET_STATE', tabId: 10 },
      optionsInTabSender,
    )) as GetStatePayload;

    expect(state.settings.ai.apiKey).toBe('AIza-top-secret-key');
    expect(state.settings.aiAgents[0].apiKey).toBe('AIza-top-secret-key');
    expect(state.settings.aiAgents[1].apiKey).toBe('sk-personal-secret');
    expect(state.resume.rawText).toContain('Sensitive private resume text');
    expect(state.resume.fileName).toBe('Jane_Doe_CV.pdf');

    const selected = (await handleRuntimeMessage(
      { type: 'SELECT_AI_AGENT', agentId: 'agent-2' },
      optionsInTabSender,
    )) as SelectAIAgentPayload;
    expect(selected.activeAgentId).toBe('agent-2');
    expect(selected.ai.apiKey).toBe('sk-personal-secret');
  });

  it('masks API keys for popup.html while preserving hasApiKey: true', async () => {
    const state = (await handleRuntimeMessage({ type: 'GET_STATE' }, popupSender)) as GetStatePayload;

    expect(state.settings.ai.apiKey).toBe('');
    expect(state.settings.ai.hasApiKey).toBe(true);
    expect(state.settings.aiAgents.every((a) => a.apiKey === '')).toBe(true);
    // Popup keeps full resume for display/editing
    expect(state.resume.rawText).toContain('Sensitive private resume text');

    const selected = (await handleRuntimeMessage(
      { type: 'SELECT_AI_AGENT', agentId: 'agent-2' },
      popupSender,
    )) as SelectAIAgentPayload;
    expect(selected.ai.apiKey).toBe('');
    expect(selected.ai.hasApiKey).toBe(true);
  });

  it('minimizes GET_STATE and SELECT_RESUME for content scripts and pins tabId to sender.tab.id', async () => {
    await saveTabState({
      tabId: 10,
      job: makeJob('https://www.linkedin.com/jobs/view/123'),
      match: makeMatch(88),
    });
    await saveTabState({
      tabId: 20,
      job: makeJob('https://jobs.example.com/role/9'),
      match: makeMatch(42),
    });

    // Content script attempts to read tabId 20 — must be ignored and pinned to tab 10
    const state = (await handleRuntimeMessage(
      { type: 'GET_STATE', tabId: 20 },
      contentSender,
    )) as GetStatePayload;

    expect(state.tabState?.tabId).toBe(10);
    expect(state.tabState?.match.score).toBe(88);
    expect(state.resume.rawText).toBe('');
    expect(state.resume.fileName).toBeUndefined();
    expect(state.resumes[0].rawText).toBe('');
    expect(state.resumes[0].fileName).toBeUndefined();
    expect(state.settings.ai.apiKey).toBe('');
    expect(state.settings.aiAgents.every((a) => a.apiKey === '')).toBe(true);

    const selectedResume = (await handleRuntimeMessage(
      { type: 'SELECT_RESUME', resumeId: 'cv-1' },
      contentSender,
    )) as SelectResumePayload;
    expect(selectedResume.resume.rawText).toBe('');
    expect(selectedResume.resume.fileName).toBeUndefined();
  });

  it('clamps NaN and out-of-range JOB_DETECTED scores and rejects cross-origin job URLs', async () => {
    const nanState = (await handleRuntimeMessage(
      { type: 'JOB_DETECTED', job: makeJob(), match: makeMatch(Number.NaN) },
      contentSender,
    )) as TabAnalysisState;
    expect(nanState.match.score).toBe(0);
    expect(setBadgeTextMock).toHaveBeenLastCalledWith({ tabId: 10, text: '0%' });

    const highState = (await handleRuntimeMessage(
      { type: 'JOB_DETECTED', job: makeJob(), match: makeMatch(250) },
      contentSender,
    )) as TabAnalysisState;
    expect(highState.match.score).toBe(100);
    expect(setBadgeTextMock).toHaveBeenLastCalledWith({ tabId: 10, text: '100%' });

    await expect(
      handleRuntimeMessage(
        {
          type: 'JOB_DETECTED',
          job: makeJob('https://evil.example.com/jobs/123'),
          match: makeMatch(90),
        },
        contentSender,
      ),
    ).rejects.toThrow(/origin/i);
  });

  it('broadcasts STATE_UPDATED to HTTP/HTTPS tabs on state mutations', async () => {
    await handleRuntimeMessage(
      {
        type: 'SAVE_THEME',
        theme: 'light',
      },
      popupSender,
    );

    expect(sendMessageMock).toHaveBeenCalledWith(10, {
      type: 'STATE_UPDATED',
      resumeChanged: false,
    });
    expect(sendMessageMock).toHaveBeenCalledWith(20, {
      type: 'STATE_UPDATED',
      resumeChanged: false,
    });
    // chrome:// tab must not be messaged
    expect(sendMessageMock).not.toHaveBeenCalledWith(30, expect.anything());

    sendMessageMock.mockClear();
    await handleRuntimeMessage(
      {
        type: 'SAVE_RESUME',
        resume: {
          rawText: 'Updated CV',
          skills: ['TypeScript'],
          customSkills: [],
          updatedAt: 0,
        },
      },
      optionsInTabSender,
    );

    expect(sendMessageMock).toHaveBeenCalledWith(10, {
      type: 'STATE_UPDATED',
      resumeChanged: true,
    });

    // Verify secret keys were untouched by SAVE_THEME
    const rawSecrets = await chrome.storage.local.get(STORAGE_KEYS.AI_SECRET);
    expect(rawSecrets[STORAGE_KEYS.AI_SECRET]).toBe('AIza-top-secret-key');
  });

  it('does not resurrect cleared tab state when RUN_AI_ANALYSIS completes', async () => {
    const job = makeJob();
    await handleRuntimeMessage({ type: 'JOB_DETECTED', job, match: makeMatch(75) }, contentSender);

    vi.mocked(runAIAnalysis).mockImplementationOnce(async () => {
      // Simulate tab cleared mid-flight
      await handleRuntimeMessage({ type: 'JOB_CLEARED' }, contentSender);
      return {
        provider: 'gemini',
        model: 'gemini-4-hydrogen',
        fitScore: 90,
        summary: 'Great match',
        strengths: ['TypeScript'],
        criticalGaps: [],
        niceToHaveGaps: [],
        resumeTips: [],
        analyzedAt: Date.now(),
      };
    });

    await handleRuntimeMessage(
      { type: 'RUN_AI_ANALYSIS', job, match: makeMatch(75) },
      contentSender,
    );

    expect(await loadTabState(10)).toBeNull();
  });

  it('only injects content.js for missing-receiver errors in REQUEST_PAGE_SCAN', async () => {
    sendMessageMock.mockRejectedValueOnce(new Error('Some unexpected runtime failure'));
    await expect(
      handleRuntimeMessage({ type: 'REQUEST_PAGE_SCAN', tabId: 10 }, popupSender),
    ).rejects.toThrow('Some unexpected runtime failure');
    expect(executeScriptMock).not.toHaveBeenCalled();

    sendMessageMock
      .mockRejectedValueOnce(new Error('Could not establish connection. Receiving end does not exist.'))
      .mockResolvedValueOnce({ ok: true, data: { found: true } });

    const res = await handleRuntimeMessage({ type: 'REQUEST_PAGE_SCAN', tabId: 10 }, popupSender);
    expect(res).toEqual({ found: true, injected: true });
    expect(executeScriptMock).toHaveBeenCalledWith({ target: { tabId: 10 }, files: ['content.js'] });
  });
});
