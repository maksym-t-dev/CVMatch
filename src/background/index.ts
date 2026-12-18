import { runAIAnalysis, testAIConnection } from '../services/ai-client';
import { hasAIHostPermission } from '../shared/permissions';
import type {
  GetStatePayload,
  RunAIAnalysisPayload,
  RuntimeRequest,
  RuntimeResponse,
  ScanFailureReason,
  ScanPagePayload,
  SelectAIAgentPayload,
  SelectResumePayload,
} from '../shared/messages';
import {
  clearAllTabAIAnalyses,
  clearTabState,
  loadPublicSettings,
  loadResume,
  loadResumeLibrary,
  loadSettings,
  loadTabState,
  saveResume,
  saveResumeLibrary,
  saveSettings,
  saveTabState,
} from '../shared/storage';
import type { TabAnalysisState } from '../shared/types';

function getBadgeColor(score: number): string {
  if (score >= 75) return '#10b981';
  if (score >= 45) return '#f59e0b';
  return '#ef4444';
}

async function updateTabBadge(tabId: number, score: number): Promise<void> {
  try {
    await chrome.action.setBadgeText({ tabId, text: `${score}%` });
    await chrome.action.setBadgeBackgroundColor({ tabId, color: getBadgeColor(score) });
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
  explicitTabId?: number,
  senderTabId?: number,
): Promise<number | null> {
  if (typeof explicitTabId === 'number') {
    return explicitTabId;
  }
  if (typeof senderTabId === 'number') {
    return senderTabId;
  }

  const activeTabs = await chrome.tabs.query({ active: true, currentWindow: true });
  const activeId = activeTabs[0]?.id;
  return typeof activeId === 'number' ? activeId : null;
}

function isHttpUrl(url?: string): boolean {
  return typeof url === 'string' && /^https?:\/\//i.test(url);
}

function isLinkedInJobsUrl(url?: string): boolean {
  if (!url) return false;
  try {
    const parsed = new URL(url);
    const host = parsed.hostname.toLowerCase();
    if (host !== 'linkedin.com' && !host.endsWith('.linkedin.com')) {
      return false;
    }
    return parsed.pathname.toLowerCase().startsWith('/jobs') || parsed.searchParams.has('currentJobId');
  } catch {
    return false;
  }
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

async function handleRuntimeMessage(
  request: RuntimeRequest,
  sender: chrome.runtime.MessageSender,
): Promise<unknown> {
  switch (request.type) {
    case 'GET_STATE': {
      const tabId = await resolveTargetTabId(request.tabId, sender.tab?.id);
      const isContentCaller = typeof sender.tab?.id === 'number';
      const [resume, library, settings, tabState] = await Promise.all([
        loadResume(),
        loadResumeLibrary(),
        isContentCaller ? loadPublicSettings() : loadSettings(),
        tabId !== null ? loadTabState(tabId) : Promise.resolve(null),
      ]);
      const payload: GetStatePayload = {
        resume,
        resumes: library.resumes,
        activeResumeId: library.activeResumeId,
        settings,
        tabState,
      };
      return payload;
    }

    case 'SAVE_RESUME': {
      await saveResume(request.resume);
      await clearAllTabAIAnalyses();
      return null;
    }

    case 'SAVE_RESUME_LIBRARY': {
      const saved = await saveResumeLibrary({
        resumes: request.resumes,
        activeResumeId: request.activeResumeId,
      });
      await clearAllTabAIAnalyses();
      return saved.library;
    }

    case 'SELECT_RESUME': {
      const library = await loadResumeLibrary();
      const target = library.resumes.find((item) => item.id === request.resumeId);
      if (!target) {
        throw new Error('Selected resume was not found.');
      }
      const { activeResume } = await saveResumeLibrary({
        resumes: library.resumes,
        activeResumeId: target.id,
      });
      await clearAllTabAIAnalyses();
      const payload: SelectResumePayload = {
        activeResumeId: target.id,
        resume: activeResume,
      };
      return payload;
    }

    case 'SAVE_SETTINGS': {
      await saveSettings(request.settings);
      return null;
    }

    case 'SELECT_AI_AGENT': {
      const settings = await loadSettings();
      let updated = settings;

      if (request.agentId === null) {
        updated = {
          ...settings,
          activeAgentId: null,
          ai: {
            ...settings.ai,
            provider: 'none',
            apiKey: '',
          },
        };
      } else {
        const agent = settings.aiAgents.find((item) => item.id === request.agentId);
        if (!agent) {
          throw new Error('Selected AI agent was not found.');
        }
        updated = {
          ...settings,
          activeAgentId: agent.id,
          ai: {
            provider: agent.provider,
            model: agent.model,
            apiKey: agent.apiKey,
          },
        };
      }

      await saveSettings(updated);
      const isContentCaller = typeof sender.tab?.id === 'number';
      const payload: SelectAIAgentPayload = {
        activeAgentId: updated.activeAgentId,
        ai: isContentCaller ? { ...updated.ai, apiKey: '' } : updated.ai,
      };
      return payload;
    }

    case 'SAVE_THEME': {
      const settings = await loadSettings();
      await saveSettings({ ...settings, theme: request.theme });
      return { theme: request.theme };
    }

    case 'JOB_DETECTED': {
      const tabId = sender.tab?.id;
      if (typeof tabId !== 'number') {
        throw new Error('Cannot determine sender tab for JOB_DETECTED.');
      }

      const [existing, resume] = await Promise.all([loadTabState(tabId), loadResume()]);
      const preserveAI =
        existing !== null &&
        existing.job.url === request.job.url &&
        existing.job.description === request.job.description &&
        existing.resumeUpdatedAt === resume.updatedAt &&
        existing.aiAnalysis !== undefined;

      const nextState: TabAnalysisState = {
        tabId,
        job: request.job,
        match: request.match,
        resumeUpdatedAt: resume.updatedAt,
        ...(preserveAI ? { aiAnalysis: existing.aiAnalysis } : {}),
      };

      await saveTabState(nextState);
      await updateTabBadge(tabId, request.match.score);
      return nextState;
    }

    case 'JOB_CLEARED': {
      const tabId = sender.tab?.id;
      if (typeof tabId === 'number') {
        await clearTabState(tabId);
        await clearTabBadge(tabId);
      }
      return { cleared: true };
    }

    case 'REQUEST_PAGE_SCAN': {
      const tabId = await resolveTargetTabId(request.tabId, sender.tab?.id);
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
      } catch {
        // Content script is not injected yet (e.g., non-LinkedIn career site or pre-install tab)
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
      const settings = await loadSettings();
      const updatedSettings = {
        ...settings,
        highlight: {
          ...settings.highlight,
          enabled: request.enabled,
        },
      };
      await saveSettings(updatedSettings);

      const tabId = await resolveTargetTabId(request.tabId, sender.tab?.id);
      // Avoid echoing back to the same content-script tab that initiated the toggle
      if (tabId !== null && sender.tab?.id !== tabId) {
        try {
          await chrome.tabs.sendMessage(tabId, {
            type: 'SET_HIGHLIGHTS',
            enabled: request.enabled,
          });
        } catch {
          // Ignore tabs without a content script
        }
      }
      return { enabled: request.enabled };
    }

    case 'RUN_AI_ANALYSIS': {
      const [resume, settings] = await Promise.all([loadResume(), loadSettings()]);
      if (settings.ai.provider !== 'none' && !(await hasAIHostPermission(settings.ai.provider))) {
        throw new Error(
          'Host permission for the selected AI provider is not granted. Open the CVMatch Popup or Settings to approve access once.',
        );
      }
      const aiAnalysis = await runAIAnalysis(settings.ai, request.job, resume, request.match);

      const tabId = await resolveTargetTabId(request.tabId, sender.tab?.id);
      if (tabId !== null) {
        const currentTabState = await loadTabState(tabId);
        const stillMatchesJob =
          currentTabState === null ||
          (currentTabState.job.url === request.job.url &&
            currentTabState.job.description === request.job.description);

        if (stillMatchesJob) {
          await saveTabState({
            tabId,
            job: request.job,
            match: request.match,
            resumeUpdatedAt: resume.updatedAt,
            aiAnalysis,
          });
        }
      }

      const payload: RunAIAnalysisPayload = { aiAnalysis };
      return payload;
    }

    case 'TEST_AI_CONNECTION': {
      if (
        request.settings.provider !== 'none' &&
        !(await hasAIHostPermission(request.settings.provider))
      ) {
        throw new Error(
          'Host permission for the selected AI provider is not granted. Open the CVMatch Popup or Settings to approve access once.',
        );
      }
      return testAIConnection(request.settings);
    }

    case 'OPEN_OPTIONS': {
      await chrome.runtime.openOptionsPage();
      return { opened: true };
    }

    default: {
      const exhaustiveCheck: never = request;
      throw new Error(
        `Unsupported message type: ${String((exhaustiveCheck as { type?: unknown }).type)}`,
      );
    }
  }
}

function isRuntimeRequest(message: unknown): message is RuntimeRequest {
  return (
    typeof message === 'object' &&
    message !== null &&
    'type' in message &&
    typeof (message as { type: unknown }).type === 'string'
  );
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!isRuntimeRequest(message)) {
    return false;
  }

  handleRuntimeMessage(message, sender)
    .then((data) => {
      const response: RuntimeResponse = { ok: true, data };
      sendResponse(response);
    })
    .catch((err) => {
      const errorMessage = err instanceof Error ? err.message : 'Unexpected background worker error.';
      const response: RuntimeResponse = { ok: false, error: errorMessage };
      sendResponse(response);
    });

  return true;
});

chrome.tabs.onRemoved.addListener((tabId) => {
  void clearTabState(tabId);
});

chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
  if (changeInfo.status === 'loading') {
    void clearTabState(tabId);
    void clearTabBadge(tabId);
    return;
  }

  if (typeof changeInfo.url === 'string' && !isLinkedInJobsUrl(changeInfo.url)) {
    const nextUrl = changeInfo.url;
    void loadTabState(tabId).then((existing) => {
      if (existing && existing.job.url !== nextUrl) {
        void clearTabState(tabId);
        void clearTabBadge(tabId);
      }
    });
  }
});
