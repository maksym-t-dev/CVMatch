import { analyzeJobMatch } from '../core/matcher';
import type {
  ContentInboundMessage,
  GetStatePayload,
  RuntimeResponse,
  RunAIAnalysisPayload,
  ScanFailureReason,
} from '../shared/messages';
import {
  DEFAULT_RESUME,
  DEFAULT_SETTINGS,
  getAllResumeSkills,
} from '../shared/storage';
import { resolveTheme } from '../shared/theme';
import type {
  AIAnalysisResult,
  ExtensionSettings,
  JobContext,
  MatchAnalysisResult,
  ResumeProfile,
  SavedResumeProfile,
  TabAnalysisState,
} from '../shared/types';
import { applyHighlights, clearHighlights } from './highlighter';
import {
  extractGenericJobFallback,
  extractLinkedInJob,
  isLinkedInJobPage,
  validateDetectedJobMatch,
  type ExtractedJobResult,
} from './linkedin-adapter';
import {
  hideOverlay,
  OVERLAY_HOST_ID,
  renderOverlay,
  type OverlayCallbacks,
} from './overlay';

interface ContentState {
  resume: ResumeProfile;
  resumes: SavedResumeProfile[];
  activeResumeId: string | null;
  settings: ExtensionSettings;
  job: JobContext | null;
  match: MatchAnalysisResult | null;
  container: HTMLElement | null;
  aiAnalysis: AIAnalysisResult | null;
  aiLoading: boolean;
  aiError: string | null;
  notice: string | null;
  lastJobSignature: string;
  lastUrl: string;
  isMutatingDom: boolean;
  manualScanActive: boolean;
  dismissedJobKey: string | null;
}

const DEBOUNCE_MS = 350;
const URL_POLL_MS = 600;
const REHIGHLIGHT_WINDOW_MS = 10_000;
const MAX_REHIGHLIGHTS_PER_WINDOW = 3;
const MAX_MUTATION_NODES_CHECK = 50;

const state: ContentState = {
  resume: { ...DEFAULT_RESUME },
  resumes: [],
  activeResumeId: null,
  settings: {
    theme: DEFAULT_SETTINGS.theme,
    ai: { ...DEFAULT_SETTINGS.ai },
    aiAgents: [],
    activeAgentId: null,
    highlight: { ...DEFAULT_SETTINGS.highlight },
  },
  job: null,
  match: null,
  container: null,
  aiAnalysis: null,
  aiLoading: false,
  aiError: null,
  notice: null,
  lastJobSignature: '',
  lastUrl: window.location.href,
  isMutatingDom: false,
  manualScanActive: false,
  dismissedJobKey: null,
};

let debounceTimer: number | null = null;
let urlPollIntervalId: number | null = null;
let domObserver: MutationObserver | null = null;
let analysisSeq = 0;
let rehighlightTracker: { sig: string; count: number; windowStart: number } = {
  sig: '',
  count: 0,
  windowStart: 0,
};

function fnv1aHash(value: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < value.length; i += 1) {
    hash ^= value.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16);
}

function buildJobSignature(job: JobContext): string {
  return `${job.url}|${job.title}|${job.company}|${job.description.length}|${fnv1aHash(job.description)}`;
}

function getJobDismissKey(job: JobContext): string {
  return `${job.url}|${job.title}`;
}

async function sendRuntimeMessage<T = unknown>(
  message: Record<string, unknown>,
): Promise<RuntimeResponse<T> | null> {
  try {
    return (await chrome.runtime.sendMessage(message)) as RuntimeResponse<T>;
  } catch {
    return null;
  }
}

function withDomMutationGuard(fn: () => void): void {
  state.isMutatingDom = true;
  try {
    fn();
  } finally {
    // Drain mutation records generated synchronously by our own DOM edits before unlocking
    domObserver?.takeRecords();
    state.isMutatingDom = false;
  }
}

function syncHighlights(container: HTMLElement, match: MatchAnalysisResult): void {
  const hasResume = getAllResumeSkills(state.resume).length > 0;
  withDomMutationGuard(() => {
    if (state.settings.highlight.enabled && hasResume) {
      applyHighlights(container, match);
    } else {
      clearHighlights(container);
    }
  });
}

function getOverlayCallbacks(): OverlayCallbacks {
  return {
    onToggleHighlights: (enabled: boolean) => {
      void handleToggleHighlights(enabled);
    },
    onRunAIAnalysis: () => {
      void handleRunAIAnalysis();
    },
    onOpenSettings: () => {
      void handleOpenSettings();
    },
    onClose: () => {
      handleCloseOverlay();
    },
    onCycleTheme: () => {
      void handleCycleTheme();
    },
    onSelectAgent: (agentId: string) => {
      void handleSelectAgent(agentId);
    },
    onSelectResume: (resumeId: string) => {
      void handleSelectResume(resumeId);
    },
  };
}

async function handleSelectResume(resumeId: string): Promise<void> {
  const response = await sendRuntimeMessage({ type: 'SELECT_RESUME', resumeId });
  if (response && response.ok) {
    state.aiAnalysis = null;
    state.aiError = null;
    await analyzeCurrentPage({ force: state.manualScanActive, forceRecompute: true });
  }
}

async function handleSelectAgent(agentId: string): Promise<void> {
  const targetAgent = state.settings.aiAgents.find((agent) => agent.id === agentId);
  if (targetAgent) {
    state.settings = {
      ...state.settings,
      activeAgentId: targetAgent.id,
      ai: {
        provider: targetAgent.provider,
        model: targetAgent.model,
        apiKey: '',
      },
    };
    state.aiError = null;
    syncOverlay();
  }
  await sendRuntimeMessage({ type: 'SELECT_AI_AGENT', agentId });
}

async function handleCycleTheme(): Promise<void> {
  const currentResolved = resolveTheme(state.settings.theme);
  const nextTheme = currentResolved === 'dark' ? 'light' : 'dark';
  state.settings = {
    ...state.settings,
    theme: nextTheme,
  };
  syncOverlay();
  await sendRuntimeMessage({ type: 'SAVE_THEME', theme: nextTheme });
}

function handleCloseOverlay(): void {
  state.dismissedJobKey = state.job ? getJobDismissKey(state.job) : null;
  state.manualScanActive = false;
  withDomMutationGuard(() => {
    hideOverlay();
  });
}

function syncOverlay(forceShow = false): void {
  const isDismissed = Boolean(
    state.job && state.dismissedJobKey === getJobDismissKey(state.job),
  );
  const shouldShow =
    !isDismissed &&
    (forceShow || state.manualScanActive || state.settings.highlight.showFloatingWidget);

  withDomMutationGuard(() => {
    if (!shouldShow || !state.job || !state.match) {
      hideOverlay();
      return;
    }

    renderOverlay(
      {
        job: state.job,
        match: state.match,
        resume: state.resume,
        resumes: state.resumes,
        activeResumeId: state.activeResumeId,
        settings: state.settings,
        highlightsActive: state.settings.highlight.enabled,
        aiAnalysis: state.aiAnalysis,
        aiLoading: state.aiLoading,
        aiError: state.aiError,
        notice: state.notice,
      },
      getOverlayCallbacks(),
    );
  });
}

async function handleToggleHighlights(enabled: boolean): Promise<void> {
  state.settings = {
    ...state.settings,
    highlight: {
      ...state.settings.highlight,
      enabled,
    },
  };

  if (state.container && state.container.isConnected && state.match) {
    syncHighlights(state.container, state.match);
  } else if (!enabled) {
    withDomMutationGuard(() => clearHighlights());
  }

  syncOverlay();

  await sendRuntimeMessage({
    type: 'TOGGLE_HIGHLIGHTS',
    enabled,
  });
}

async function handleRunAIAnalysis(): Promise<void> {
  if (!state.job || !state.match || state.aiLoading) return;

  const requestSig = state.lastJobSignature;
  state.aiLoading = true;
  state.aiError = null;
  state.notice = null;
  syncOverlay(true);

  const response = await sendRuntimeMessage<RunAIAnalysisPayload>({
    type: 'RUN_AI_ANALYSIS',
    job: state.job,
    match: state.match,
  });

  if (state.lastJobSignature !== requestSig) {
    return;
  }

  state.aiLoading = false;

  if (response && response.ok) {
    state.aiAnalysis = response.data.aiAnalysis;
    state.aiError = null;
  } else {
    state.aiError =
      response && !response.ok
        ? response.error
        : 'Unable to run AI analysis. Check your AI provider and API key in Settings.';
  }

  syncOverlay(true);
}

async function handleOpenSettings(): Promise<void> {
  const response = await sendRuntimeMessage({ type: 'OPEN_OPTIONS' });
  if (response && response.ok) {
    return;
  }

  state.notice =
    'Click the CVMatch extension icon in your browser toolbar to upload your CV or edit Settings.';
  syncOverlay(true);
}

interface AnalyzePageResult {
  found: boolean;
  reason?: ScanFailureReason;
}

function resetActiveJob(): Promise<RuntimeResponse | null> {
  analysisSeq += 1;
  state.job = null;
  state.match = null;
  state.container = null;
  state.aiAnalysis = null;
  state.aiError = null;
  state.aiLoading = false;
  state.notice = null;
  state.lastJobSignature = '';
  state.manualScanActive = false;
  state.dismissedJobKey = null;

  withDomMutationGuard(() => {
    clearHighlights();
    hideOverlay();
  });

  return sendRuntimeMessage({ type: 'JOB_CLEARED' });
}

async function analyzeCurrentPage(
  options: {
    force?: boolean;
    forceRecompute?: boolean;
  } = {},
): Promise<AnalyzePageResult> {
  const { force = false, forceRecompute = false } = options;
  const seq = ++analysisSeq;

  const stateResponse = await sendRuntimeMessage<GetStatePayload>({ type: 'GET_STATE' });

  if (seq !== analysisSeq) {
    return { found: false };
  }

  const resume =
    stateResponse && stateResponse.ok && stateResponse.data
      ? stateResponse.data.resume
      : state.resume;
  const library =
    stateResponse && stateResponse.ok && stateResponse.data
      ? {
          resumes: stateResponse.data.resumes,
          activeResumeId: stateResponse.data.activeResumeId,
        }
      : { resumes: state.resumes, activeResumeId: state.activeResumeId };
  const settings =
    stateResponse && stateResponse.ok && stateResponse.data
      ? stateResponse.data.settings
      : state.settings;

  state.resume = resume;
  state.resumes = library.resumes;
  state.activeResumeId = library.activeResumeId;
  state.settings = settings;

  const onLinkedInJobs = isLinkedInJobPage();

  if (!onLinkedInJobs && !force && !state.manualScanActive) {
    if (state.job) {
      await resetActiveJob();
    }
    return { found: false, reason: 'no-content' };
  }

  if (onLinkedInJobs && !force && !state.manualScanActive && !settings.highlight.autoAnalyzeLinkedIn) {
    withDomMutationGuard(() => {
      clearHighlights();
      hideOverlay();
    });
    return { found: false };
  }

  const extracted: ExtractedJobResult | null = onLinkedInJobs
    ? extractLinkedInJob()
    : extractGenericJobFallback();

  if (!extracted) {
    if (force) {
      await resetActiveJob();
    }
    return { found: false, reason: 'no-content' };
  }

  const nextDismissKey = getJobDismissKey(extracted.job);
  if (state.dismissedJobKey && state.dismissedJobKey !== nextDismissKey) {
    state.dismissedJobKey = null;
  }

  const nextSignature = buildJobSignature(extracted.job);
  const jobChanged = nextSignature !== state.lastJobSignature;

  // Avoid redundant recomputation unless job, resume, or settings changed
  if (!jobChanged && !forceRecompute && state.match) {
    const cachedValidation = validateDetectedJobMatch(extracted.job.source, state.match);
    if (!cachedValidation.valid) {
      await resetActiveJob();
      return { found: false, reason: cachedValidation.reason };
    }

    if (force) {
      state.manualScanActive = true;
      state.dismissedJobKey = null;
    }

    state.container = extracted.container;

    const hasResume = getAllResumeSkills(state.resume).length > 0;
    const hasSkills =
      state.match.matchedSkills.length > 0 || state.match.missingSkills.length > 0;
    const missingDomMarks =
      state.settings.highlight.enabled &&
      hasResume &&
      hasSkills &&
      extracted.container.querySelector('mark[data-cvmatch-mark="true"]') === null;

    if (missingDomMarks) {
      const now = Date.now();
      if (
        rehighlightTracker.sig !== state.lastJobSignature ||
        now - rehighlightTracker.windowStart > REHIGHLIGHT_WINDOW_MS
      ) {
        rehighlightTracker = { sig: state.lastJobSignature, count: 0, windowStart: now };
      }
      if (rehighlightTracker.count < MAX_REHIGHLIGHTS_PER_WINDOW) {
        rehighlightTracker.count += 1;
        syncHighlights(extracted.container, state.match);
      }
    }

    syncOverlay(force);
    return { found: true };
  }

  if (jobChanged) {
    state.aiAnalysis = null;
    state.aiError = null;
    state.aiLoading = false;
    state.notice = null;
  }

  const match = analyzeJobMatch(extracted.job.description, state.resume);
  const validation = validateDetectedJobMatch(extracted.job.source, match);
  if (!validation.valid) {
    await resetActiveJob();
    return { found: false, reason: validation.reason };
  }

  if (force) {
    state.manualScanActive = true;
    state.dismissedJobKey = null;
  }

  state.job = extracted.job;
  state.match = match;
  state.container = extracted.container;
  state.lastJobSignature = nextSignature;

  syncHighlights(extracted.container, match);
  syncOverlay(force);

  const response = await sendRuntimeMessage<TabAnalysisState>({
    type: 'JOB_DETECTED',
    job: extracted.job,
    match,
  });

  if (seq !== analysisSeq) {
    return { found: true };
  }

  if (response && response.ok && response.data) {
    const nextAi = response.data.aiAnalysis ?? null;
    if (nextAi !== state.aiAnalysis) {
      state.aiAnalysis = nextAi;
      syncOverlay(force);
    }
  }

  return { found: true };
}

function scheduleAnalysis(delayMs = DEBOUNCE_MS): void {
  if (debounceTimer !== null) {
    window.clearTimeout(debounceTimer);
  }
  debounceTimer = window.setTimeout(() => {
    debounceTimer = null;
    void analyzeCurrentPage();
  }, delayMs);
}

function isExtensionNode(node: Node): boolean {
  if (node.nodeType === Node.ELEMENT_NODE) {
    const el = node as Element;
    return (
      el.id === OVERLAY_HOST_ID ||
      el.hasAttribute('data-cvmatch-mark') ||
      Boolean(el.closest(`#${OVERLAY_HOST_ID}, mark[data-cvmatch-mark]`))
    );
  }
  if (node.nodeType === Node.TEXT_NODE) {
    const parent = node.parentElement;
    return Boolean(parent?.closest(`#${OVERLAY_HOST_ID}, mark[data-cvmatch-mark]`));
  }
  return false;
}

function isExtensionMutation(records: MutationRecord[]): boolean {
  for (const record of records) {
    const target = record.target;
    const el = target.nodeType === Node.ELEMENT_NODE ? (target as Element) : target.parentElement;
    if (el && (el.id === OVERLAY_HOST_ID || el.closest(`#${OVERLAY_HOST_ID}, mark[data-cvmatch-mark]`))) {
      continue;
    }

    const added = record.addedNodes;
    const removed = record.removedNodes;
    const totalTouched = added.length + removed.length;
    if (totalTouched === 0 || totalTouched > MAX_MUTATION_NODES_CHECK) {
      return false;
    }

    let allExtension = true;
    for (let i = 0; i < added.length; i += 1) {
      if (!isExtensionNode(added[i])) {
        allExtension = false;
        break;
      }
    }
    if (allExtension) {
      for (let i = 0; i < removed.length; i += 1) {
        if (!isExtensionNode(removed[i])) {
          allExtension = false;
          break;
        }
      }
    }

    if (allExtension) {
      continue;
    }

    return false;
  }
  return true;
}

function setupLinkedInObservers(): void {
  domObserver = new MutationObserver((records) => {
    if (state.isMutatingDom) return;
    if (!isLinkedInJobPage()) return;
    if (isExtensionMutation(records)) return;
    scheduleAnalysis(DEBOUNCE_MS);
  });

  const target = document.body ?? document.documentElement;
  if (target) {
    domObserver.observe(target, {
      childList: true,
      subtree: true,
      characterData: true,
    });
  }

  const handleUrlChange = () => {
    const currentUrl = window.location.href;
    if (currentUrl === state.lastUrl) return;
    state.lastUrl = currentUrl;
    state.manualScanActive = false;

    if (!isLinkedInJobPage(currentUrl)) {
      resetActiveJob();
      return;
    }

    scheduleAnalysis(150);
  };

  window.addEventListener('popstate', handleUrlChange);
  urlPollIntervalId = window.setInterval(handleUrlChange, URL_POLL_MS);
  window.addEventListener('pagehide', () => {
    if (urlPollIntervalId !== null) {
      window.clearInterval(urlPollIntervalId);
      urlPollIntervalId = null;
    }
  });
}

function setupMessageListeners(): void {
  chrome.runtime.onMessage.addListener(
    (
      message: ContentInboundMessage,
      sender: chrome.runtime.MessageSender,
      sendResponse: (response: RuntimeResponse) => void,
    ) => {
      if (sender.id !== chrome.runtime.id || sender.tab) {
        return false;
      }
      if (!message || typeof message !== 'object' || !('type' in message)) {
        return false;
      }

      switch (message.type) {
        case 'SCAN_NOW': {
          void analyzeCurrentPage({ force: true, forceRecompute: true })
            .then((result) => {
              sendResponse({
                ok: true,
                data: {
                  found: result.found,
                  ...(result.reason ? { reason: result.reason } : {}),
                  job: state.job,
                  match: state.match,
                },
              });
            })
            .catch((error: unknown) => {
              sendResponse({
                ok: false,
                error: error instanceof Error ? error.message : 'Scan failed',
              });
            });
          return true;
        }

        case 'SET_HIGHLIGHTS': {
          if (typeof message.enabled !== 'boolean') {
            sendResponse({ ok: false, error: 'Invalid enabled flag.' });
            return false;
          }
          state.settings = {
            ...state.settings,
            highlight: {
              ...state.settings.highlight,
              enabled: message.enabled,
            },
          };
          if (state.container && state.container.isConnected && state.match) {
            syncHighlights(state.container, state.match);
          } else if (!message.enabled) {
            withDomMutationGuard(() => clearHighlights());
          }
          syncOverlay();
          sendResponse({ ok: true, data: { enabled: message.enabled } });
          return false;
        }

        case 'STATE_UPDATED': {
          if (message.resumeChanged) {
            state.aiAnalysis = null;
            state.aiError = null;
          }
          if (state.job || state.manualScanActive || isLinkedInJobPage()) {
            void analyzeCurrentPage({
              force: state.manualScanActive,
              forceRecompute: true,
            });
          }
          sendResponse({ ok: true, data: null });
          return false;
        }

        default:
          return false;
      }
    },
  );
}

function init(): void {
  const win = window as Window & { __CVMATCH_INITIALIZED__?: boolean };
  if (win.__CVMATCH_INITIALIZED__) return;
  win.__CVMATCH_INITIALIZED__ = true;

  setupMessageListeners();

  const hostname = window.location.hostname.toLowerCase();
  if (hostname === 'linkedin.com' || hostname.endsWith('.linkedin.com')) {
    setupLinkedInObservers();
    if (isLinkedInJobPage()) {
      void analyzeCurrentPage();
    }
  }
}

init();
