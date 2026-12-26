import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  Briefcase,
  CheckCircle2,
  ExternalLink,
  FileText,
  Loader2,
  Moon,
  RefreshCw,
  Settings,
  Sparkles,
  Sun,
  Upload,
  Zap,
} from 'lucide-react';
import { BrandLogo } from '../shared/BrandLogo.tsx';
import type {
  GetStatePayload,
  RunAIAnalysisPayload,
  RuntimeRequest,
  RuntimeResponse,
  ScanPagePayload,
  SelectAIAgentPayload,
  SelectResumePayload,
} from '../shared/messages.ts';
import { ensureAIHostPermission } from '../shared/permissions.ts';
import {
  DEFAULT_RESUME,
  DEFAULT_SETTINGS,
  STORAGE_KEYS,
  TAB_KEY_PREFIX,
  getAllResumeSkills,
} from '../shared/storage.ts';
import { applyDocumentTheme, resolveTheme, subscribeSystemTheme } from '../shared/theme.ts';
import type {
  ExtensionSettings,
  ResumeProfile,
  SavedResumeProfile,
  SkillMatchItem,
  TabAnalysisState,
} from '../shared/types.ts';

async function sendRuntimeMessage<T>(request: RuntimeRequest): Promise<T> {
  const response = (await chrome.runtime.sendMessage(request)) as RuntimeResponse<T> | undefined;
  if (!response) {
    throw new Error('No response from CVMatch background service.');
  }
  if (!response.ok) {
    throw new Error(response.error || 'Extension request failed.');
  }
  return response.data;
}

function getScoreTone(score: number): {
  text: string;
  bar: string;
  badge: string;
  label: string;
} {
  if (score >= 75) {
    return {
      text: 'text-emerald-600 dark:text-emerald-400',
      bar: 'bg-emerald-500',
      badge: 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300',
      label: 'Strong Match',
    };
  }
  if (score >= 45) {
    return {
      text: 'text-yellow-600 dark:text-yellow-400',
      bar: 'bg-yellow-500',
      badge: 'bg-yellow-500/15 text-yellow-700 dark:text-yellow-300',
      label: 'Partial Match',
    };
  }
  return {
    text: 'text-rose-600 dark:text-rose-400',
    bar: 'bg-rose-500',
    badge: 'bg-rose-500/15 text-rose-700 dark:text-rose-300',
    label: 'Low Match',
  };
}

function fnv1aHash(value: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < value.length; i += 1) {
    hash ^= value.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16);
}

function formatProviderName(provider: ExtensionSettings['ai']['provider']): string {
  if (provider === 'gemini') return 'Gemini';
  if (provider === 'openai') return 'OpenAI';
  return 'None';
}

export default function App() {
  const [resume, setResume] = useState<ResumeProfile>(DEFAULT_RESUME);
  const [resumes, setResumes] = useState<SavedResumeProfile[]>([]);
  const [activeResumeId, setActiveResumeId] = useState<string | null>(null);
  const [settings, setSettings] = useState<ExtensionSettings>(DEFAULT_SETTINGS);
  const [tabState, setTabState] = useState<TabAnalysisState | null>(null);

  const [loading, setLoading] = useState(true);
  const [scanning, setScanning] = useState(false);
  const [togglingHighlights, setTogglingHighlights] = useState(false);
  const [runningAI, setRunningAI] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [scanNotice, setScanNotice] = useState<string | null>(null);
  const [aiError, setAiError] = useState<string | null>(null);
  const [switchingAgent, setSwitchingAgent] = useState(false);
  const [switchingResume, setSwitchingResume] = useState(false);
  const [resolvedTheme, setResolvedTheme] = useState<'dark' | 'light'>(() =>
    resolveTheme(DEFAULT_SETTINGS.theme),
  );
  const prevJobSigRef = useRef<string>('');

  const fetchState = useCallback(async () => {
    try {
      const payload = await sendRuntimeMessage<GetStatePayload>({ type: 'GET_STATE' });
      const nextSig = payload.tabState
        ? `${payload.tabState.job.url}|${payload.tabState.job.description.length}|${fnv1aHash(payload.tabState.job.description)}`
        : '';
      if (nextSig !== prevJobSigRef.current) {
        prevJobSigRef.current = nextSig;
        setAiError(null);
      }
      setResume(payload.resume);
      setResumes(payload.resumes);
      setActiveResumeId(payload.activeResumeId);
      setSettings(payload.settings);
      setTabState(payload.tabState);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load extension state.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void fetchState();

    const handleStorageChange = (
      changes: Record<string, chrome.storage.StorageChange>,
      areaName: string,
    ) => {
      if (areaName !== 'local') return;
      const relevant = Object.keys(changes).some(
        (key) =>
          key === STORAGE_KEYS.RESUME ||
          key === STORAGE_KEYS.RESUME_LIBRARY ||
          key === STORAGE_KEYS.SETTINGS ||
          key.startsWith(TAB_KEY_PREFIX),
      );
      if (relevant) {
        void fetchState();
      }
    };

    chrome.storage.onChanged.addListener(handleStorageChange);
    return () => {
      chrome.storage.onChanged.removeListener(handleStorageChange);
    };
  }, [fetchState]);

  useEffect(() => {
    setResolvedTheme(applyDocumentTheme(settings.theme));
    if (settings.theme !== 'system') return;
    return subscribeSystemTheme(() => {
      setResolvedTheme(applyDocumentTheme('system'));
    });
  }, [settings.theme]);

  const activeSavedResume = useMemo(
    () => resumes.find((item) => item.id === activeResumeId) ?? null,
    [resumes, activeResumeId],
  );
  const activeAgent = useMemo(
    () => settings.aiAgents.find((agent) => agent.id === settings.activeAgentId) ?? null,
    [settings.aiAgents, settings.activeAgentId],
  );
  const allResumeSkills = useMemo(() => getAllResumeSkills(resume), [resume]);
  const hasResumeSkills = allResumeSkills.length > 0;
  const hasAIConfigured =
    settings.ai.provider !== 'none' &&
    (settings.ai.hasApiKey === true || settings.ai.apiKey.trim().length > 0);
  const displayModel =
    settings.ai.model.trim() ||
    (settings.ai.provider === 'gemini' ? 'gemini-4-hydrogen' : 'gpt-6.2-sol');

  const { requiredMissing, preferredMissing } = useMemo(() => {
    const missing = tabState?.match.missingSkills ?? [];
    const required: SkillMatchItem[] = [];
    const preferred: SkillMatchItem[] = [];
    for (const item of missing) {
      if (item.isPreferredOnly) {
        preferred.push(item);
      } else {
        required.push(item);
      }
    }
    return { requiredMissing: required, preferredMissing: preferred };
  }, [tabState]);

  const handleOpenOptions = () => {
    void chrome.runtime.openOptionsPage();
  };

  const handleOpenLinkedInJobs = () => {
    void chrome.tabs.create({ url: 'https://www.linkedin.com/jobs/' });
  };

  const handleQuickToggleTheme = async () => {
    const nextTheme = resolvedTheme === 'dark' ? 'light' : 'dark';
    setSettings((prev) => ({ ...prev, theme: nextTheme }));
    try {
      await sendRuntimeMessage({ type: 'SAVE_THEME', theme: nextTheme });
    } catch {
      // Theme still reflects locally
    }
  };

  const handleScanPage = async () => {
    setScanning(true);
    setScanNotice(null);
    setError(null);
    try {
      const scanResult = await sendRuntimeMessage<ScanPagePayload>({
        type: 'REQUEST_PAGE_SCAN',
        tabId: tabState?.tabId,
      });
      await fetchState();
      if (!scanResult?.found) {
        setScanNotice(
          scanResult?.reason === 'no-skills'
            ? 'No technical job skills detected on this page. Open a job posting with technical requirements and try again.'
            : 'No job description detected on this page. Open a job posting and try again.',
        );
      }
    } catch (err) {
      setScanNotice(
        err instanceof Error
          ? err.message
          : 'Could not scan this page. Make sure you are on an active job posting tab.',
      );
    } finally {
      setScanning(false);
    }
  };

  const handleToggleHighlights = async () => {
    if (!tabState || togglingHighlights) return;
    const nextEnabled = !settings.highlight.enabled;
    setTogglingHighlights(true);
    setSettings((prev) => ({
      ...prev,
      highlight: { ...prev.highlight, enabled: nextEnabled },
    }));
    try {
      await sendRuntimeMessage({
        type: 'TOGGLE_HIGHLIGHTS',
        enabled: nextEnabled,
        tabId: tabState.tabId,
      });
    } catch (err) {
      setSettings((prev) => ({
        ...prev,
        highlight: { ...prev.highlight, enabled: !nextEnabled },
      }));
      setError(err instanceof Error ? err.message : 'Failed to toggle page highlights.');
    } finally {
      setTogglingHighlights(false);
    }
  };

  const handleSelectResume = async (resumeId: string) => {
    if (switchingResume || resumeId === activeResumeId) return;
    setSwitchingResume(true);
    setAiError(null);
    setError(null);
    try {
      const payload = await sendRuntimeMessage<SelectResumePayload>({
        type: 'SELECT_RESUME',
        resumeId,
      });
      setActiveResumeId(payload.activeResumeId);
      setResume(payload.resume);
      await fetchState();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to switch active resume.');
    } finally {
      setSwitchingResume(false);
    }
  };

  const handleSelectAgent = async (agentId: string | null) => {
    if (switchingAgent) return;
    setSwitchingAgent(true);
    setAiError(null);
    try {
      const payload = await sendRuntimeMessage<SelectAIAgentPayload>({
        type: 'SELECT_AI_AGENT',
        agentId,
      });
      setSettings((prev) => ({
        ...prev,
        activeAgentId: payload.activeAgentId,
        ai: payload.ai,
      }));
    } catch (err) {
      setAiError(err instanceof Error ? err.message : 'Failed to switch AI agent.');
    } finally {
      setSwitchingAgent(false);
    }
  };

  const handleRunAIAnalysis = async () => {
    if (!tabState || runningAI) return;
    const activeJobUrl = tabState.job.url;
    const activeJobDesc = tabState.job.description;
    setRunningAI(true);
    setAiError(null);
    try {
      const hasPermission = await ensureAIHostPermission(settings.ai.provider);
      if (!hasPermission) {
        throw new Error(
          'Permission to connect to the AI provider was denied. Allow host access when prompted.',
        );
      }
      const payload = await sendRuntimeMessage<RunAIAnalysisPayload>({
        type: 'RUN_AI_ANALYSIS',
        job: tabState.job,
        match: tabState.match,
        tabId: tabState.tabId,
      });
      setTabState((prev) => {
        if (!prev || prev.job.url !== activeJobUrl || prev.job.description !== activeJobDesc) {
          return prev;
        }
        return {
          ...prev,
          aiAnalysis: payload.aiAnalysis,
        };
      });
    } catch (err) {
      setAiError(
        err instanceof Error ? err.message : 'AI analysis failed. Check your API key in Options.',
      );
    } finally {
      setRunningAI(false);
    }
  };

  return (
    <div className="flex max-h-[580px] w-[380px] flex-col overflow-hidden bg-slate-100 text-slate-900 dark:bg-slate-950 dark:text-slate-100">
      {/* Header */}
      <header className="flex shrink-0 items-center justify-between bg-white/95 px-4 py-3 backdrop-blur dark:bg-slate-900/90">
        <div className="flex items-center gap-2.5">
          <BrandLogo size={32} className="shrink-0" />
          <div>
            <h1 className="text-sm font-semibold tracking-tight text-slate-900 dark:text-slate-100">
              CVMatch
            </h1>
            <p className="text-[11px] text-slate-500 dark:text-slate-400">
              Real-Time Skill Gap Radar
            </p>
          </div>
        </div>

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => void handleScanPage()}
            disabled={scanning || loading}
            title="Scan current page"
            className="inline-flex items-center gap-1.5 rounded-lg bg-slate-100 px-2.5 py-1.5 text-xs font-medium text-slate-700 transition hover:bg-slate-200/70 disabled:cursor-not-allowed disabled:opacity-50 dark:bg-slate-800/80 dark:text-slate-200 dark:hover:bg-slate-800"
          >
            <RefreshCw
              className={`h-3.5 w-3.5 ${scanning ? 'animate-spin text-slate-500 dark:text-slate-400' : ''}`}
            />
            <span>{scanning ? 'Scanning' : 'Scan Page'}</span>
          </button>

          <button
            type="button"
            onClick={() => void handleQuickToggleTheme()}
            title={resolvedTheme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
            aria-label={resolvedTheme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
            className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-slate-500 transition hover:bg-slate-100 hover:text-slate-900 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-white"
          >
            {resolvedTheme === 'dark' ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
          </button>

          <button
            type="button"
            onClick={handleOpenOptions}
            title="Open Options"
            aria-label="Open Options"
            className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-slate-500 transition hover:bg-slate-100 hover:text-slate-900 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-white"
          >
            <Settings className="h-4 w-4" />
          </button>
        </div>
      </header>

      {/* Main Content */}
      <main className="flex-1 space-y-3 overflow-y-auto p-4">
        {error && (
          <div className="flex items-start gap-2 rounded-xl bg-rose-500/10 p-3 text-xs text-rose-700 dark:text-rose-200">
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-500 dark:text-rose-400" />
            <div className="min-w-0 flex-1 break-words [overflow-wrap:anywhere]">
              <p>{error}</p>
            </div>
          </div>
        )}

        {scanNotice && (
          <div className="flex items-start gap-2 rounded-xl bg-amber-500/10 p-3 text-xs text-amber-800 dark:text-amber-200">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-500 dark:text-amber-400" />
            <p>{scanNotice}</p>
          </div>
        )}

        {!loading && resumes.length > 1 && (
          <div className="rounded-xl bg-white px-3 py-2.5 dark:bg-slate-900/90">
            <div className="mb-1.5 flex items-center justify-between">
              <span className="text-[10px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                Active Resume (CV)
              </span>
              {switchingResume && (
                <Loader2 className="h-3 w-3 animate-spin text-slate-500 dark:text-slate-400" />
              )}
            </div>
            <div className="flex flex-wrap gap-1.5">
              {resumes.map((cv) => {
                const isSelected = cv.id === activeResumeId;
                return (
                  <button
                    key={cv.id}
                    type="button"
                    disabled={switchingResume}
                    onClick={() => void handleSelectResume(cv.id)}
                    title={`${cv.name} (${getAllResumeSkills(cv).length} skills)`}
                    className={`max-w-[160px] truncate rounded-lg px-2 py-1 text-[11px] font-medium transition disabled:opacity-60 ${
                      isSelected
                        ? 'bg-slate-100 text-slate-900 ring-1 ring-orange-500 dark:bg-slate-800/80 dark:text-slate-100 dark:ring-orange-400'
                        : 'bg-slate-100 text-slate-600 hover:bg-slate-200/70 hover:text-slate-900 dark:bg-slate-800/80 dark:text-slate-300 dark:hover:bg-slate-800'
                    }`}
                  >
                    {cv.name}
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {loading ? (
          <div className="flex flex-col items-center justify-center gap-2.5 py-14 text-slate-500 dark:text-slate-400">
            <Loader2 className="h-6 w-6 animate-spin text-slate-500 dark:text-slate-400" />
            <p className="text-xs">Loading CVMatch state...</p>
          </div>
        ) : !hasResumeSkills ? (
          /* Onboarding Card */
          <div className="space-y-3">
            <div className="rounded-2xl bg-white p-5 dark:bg-slate-900/90">
              <div className="mb-3 flex h-10 w-10 items-center justify-center rounded-xl bg-slate-100 dark:bg-slate-800">
                <Upload className="h-5 w-5 text-slate-700 dark:text-slate-200" />
              </div>
              <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                Add your CV to get started
              </h2>
              <p className="mt-1.5 text-xs leading-relaxed text-slate-600 dark:text-slate-400">
                Upload your PDF resume or paste your CV text in Options. CVMatch runs 100% locally in
                your browser to compare job descriptions against your skills in real time.
              </p>

              <button
                type="button"
                onClick={handleOpenOptions}
                className="mt-4 inline-flex w-full items-center justify-center gap-2 rounded-xl bg-orange-600 px-4 py-2.5 text-xs font-semibold text-white transition hover:bg-orange-500 dark:bg-orange-500 dark:hover:bg-orange-400"
              >
                <FileText className="h-4 w-4" />
                <span>Upload PDF or Paste CV in Options</span>
              </button>
            </div>

            {tabState && (
              <div className="rounded-xl bg-white p-3 text-xs text-slate-700 dark:bg-slate-900/60 dark:text-slate-300">
                <p className="font-medium text-slate-900 dark:text-slate-200">
                  Job detected on this tab
                </p>
                <p className="mt-0.5 truncate text-slate-500 dark:text-slate-400">
                  {tabState.job.title}
                  {tabState.job.company ? ` • ${tabState.job.company}` : ''}
                </p>
                <p className="mt-1 text-[11px] text-slate-600 dark:text-slate-400">
                  {tabState.match.totalJobSkills} technical skills ready to match once your CV is
                  saved.
                </p>
              </div>
            )}
          </div>
        ) : tabState ? (
          /* Active Job Analysis View */
          <div className="space-y-3">
            {/* Score + Job Header Card */}
            {(() => {
              const score = Math.round(tabState.match.score);
              const tone = getScoreTone(score);
              return (
                <section className="rounded-2xl bg-white p-3.5 dark:bg-slate-900/90">
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5">
                        <span className="inline-flex items-center rounded-md bg-slate-100 px-1.5 py-0.5 text-[10px] font-medium uppercase tracking-wider text-slate-700 dark:bg-slate-800 dark:text-slate-300">
                          {tabState.job.source === 'linkedin' ? 'LinkedIn' : 'Job Page'}
                        </span>
                        <span
                          className={`inline-flex items-center rounded-md px-1.5 py-0.5 text-[10px] font-medium ${tone.badge}`}
                        >
                          {tone.label}
                        </span>
                      </div>
                      <h2
                        className="mt-1.5 truncate text-sm font-semibold text-slate-900 dark:text-slate-100"
                        title={tabState.job.title}
                      >
                        {tabState.job.title || 'Untitled Position'}
                      </h2>
                      {tabState.job.company && (
                        <p
                          className="truncate text-xs text-slate-500 dark:text-slate-400"
                          title={tabState.job.company}
                        >
                          {tabState.job.company}
                        </p>
                      )}
                    </div>

                    <div className="shrink-0 text-right">
                      <div className={`text-2xl font-bold tabular-nums leading-none ${tone.text}`}>
                        {score}%
                      </div>
                      <p className="mt-1 text-[10px] text-slate-500 dark:text-slate-400">CV Match</p>
                    </div>
                  </div>

                  {/* Progress Bar */}
                  <div className="mt-3 h-2 w-full overflow-hidden rounded-full bg-slate-200 dark:bg-slate-800">
                    <div
                      className={`h-full rounded-full transition-all duration-300 ${tone.bar}`}
                      style={{ width: `${Math.max(0, Math.min(100, score))}%` }}
                    />
                  </div>

                  {/* Stats + Highlight Toggle */}
                  <div className="mt-3 flex items-center justify-between pt-2.5">
                    <div className="flex items-center gap-2 text-[11px] text-slate-500 dark:text-slate-400">
                      <span className="font-medium text-emerald-600 dark:text-emerald-400">
                        {tabState.match.matchedSkills.length} matched
                      </span>
                      <span>•</span>
                      <span className="font-medium text-rose-600 dark:text-rose-400">
                        {tabState.match.missingSkills.length} missing
                      </span>
                    </div>

                    <button
                      type="button"
                      role="switch"
                      aria-checked={settings.highlight.enabled}
                      onClick={() => void handleToggleHighlights()}
                      disabled={togglingHighlights}
                      className="inline-flex items-center gap-2 text-[11px] font-medium text-slate-700 hover:text-slate-950 disabled:opacity-60 dark:text-slate-300 dark:hover:text-white"
                    >
                      <span>Page Highlights</span>
                      <span
                        className={`relative inline-flex h-4 w-7 items-center rounded-full transition-colors ${
                          settings.highlight.enabled
                            ? 'bg-orange-600 dark:bg-orange-500'
                            : 'bg-slate-300 dark:bg-slate-700'
                        }`}
                      >
                        <span
                          className={`inline-block h-3 w-3 transform rounded-full bg-white transition-transform ${
                            settings.highlight.enabled ? 'translate-x-3.5' : 'translate-x-0.5'
                          }`}
                        />
                      </span>
                    </button>
                  </div>
                </section>
              );
            })()}

            {/* Missing Skills Section */}
            <section className="rounded-2xl bg-white p-3.5 dark:bg-slate-900/75">
              <div className="mb-2.5 flex items-center justify-between">
                <div className="flex items-center gap-1.5">
                  <AlertTriangle className="h-3.5 w-3.5 text-rose-500 dark:text-rose-400" />
                  <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-800 dark:text-slate-200">
                    Missing Skills
                  </h3>
                </div>
                <span className="rounded-full bg-rose-500/15 px-2 py-0.5 text-[11px] font-semibold text-rose-700 dark:text-rose-300">
                  {tabState.match.missingSkills.length}
                </span>
              </div>

              {tabState.match.missingSkills.length === 0 ? (
                <p className="text-xs text-emerald-600 dark:text-emerald-400">
                  Great news — no missing technical skills detected in this posting!
                </p>
              ) : (
                <div className="space-y-2.5">
                  {requiredMissing.length > 0 && (
                    <div>
                      {preferredMissing.length > 0 && (
                        <p className="mb-1.5 text-[10px] font-semibold uppercase tracking-wider text-rose-600/80 dark:text-rose-300/80">
                          Core / Required ({requiredMissing.length})
                        </p>
                      )}
                      <div className="flex flex-wrap gap-1.5">
                        {requiredMissing.map((skill) => (
                          <span
                            key={skill.id}
                            title={`Found as: ${skill.matchedTerms.join(', ')} (${skill.occurrences}x)`}
                            className="inline-flex items-center gap-1 rounded-lg bg-rose-500/10 px-2 py-1 text-xs font-medium text-rose-700 dark:bg-rose-500/15 dark:text-rose-200"
                          >
                            <span>{skill.name}</span>
                            {skill.occurrences > 1 && (
                              <span className="text-[10px] text-rose-600/80 dark:text-rose-300/80">
                                ×{skill.occurrences}
                              </span>
                            )}
                          </span>
                        ))}
                      </div>
                    </div>
                  )}

                  {preferredMissing.length > 0 && (
                    <div>
                      <p className="mb-1.5 text-[10px] font-semibold uppercase tracking-wider text-amber-600/80 dark:text-amber-300/80">
                        Preferred / Bonus ({preferredMissing.length})
                      </p>
                      <div className="flex flex-wrap gap-1.5">
                        {preferredMissing.map((skill) => (
                          <span
                            key={skill.id}
                            title={`Preferred / bonus • Found as: ${skill.matchedTerms.join(', ')}`}
                            className="inline-flex items-center gap-1 rounded-lg bg-amber-500/10 px-2 py-1 text-xs font-medium text-amber-800 dark:bg-amber-500/15 dark:text-amber-200"
                          >
                            <span>{skill.name}</span>
                            <span className="rounded bg-amber-500/20 px-1 text-[9px] uppercase text-amber-700 dark:text-amber-300">
                              Bonus
                            </span>
                          </span>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              )}
            </section>

            {/* Matched Skills Section */}
            <section className="rounded-2xl bg-white p-3.5 dark:bg-slate-900/75">
              <div className="mb-2.5 flex items-center justify-between">
                <div className="flex items-center gap-1.5">
                  <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" />
                  <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-800 dark:text-slate-200">
                    Matched Skills
                  </h3>
                </div>
                <span className="rounded-full bg-emerald-500/15 px-2 py-0.5 text-[11px] font-semibold text-emerald-700 dark:text-emerald-300">
                  {tabState.match.matchedSkills.length}
                </span>
              </div>

              {tabState.match.matchedSkills.length === 0 ? (
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  No overlapping skills detected yet.
                </p>
              ) : (
                <div className="flex flex-wrap gap-1.5">
                  {tabState.match.matchedSkills.map((skill) => (
                    <span
                      key={skill.id}
                      title={`Matched as: ${skill.matchedTerms.join(', ')} (${skill.occurrences}x)`}
                      className="inline-flex items-center gap-1 rounded-lg bg-emerald-500/10 px-2 py-1 text-xs font-medium text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-200"
                    >
                      <span>{skill.name}</span>
                      {skill.occurrences > 1 && (
                        <span className="text-[10px] text-emerald-600/80 dark:text-emerald-300/80">
                          ×{skill.occurrences}
                        </span>
                      )}
                    </span>
                  ))}
                </div>
              )}
            </section>

            {/* AI Deep Analysis Section */}
            <section className="rounded-2xl bg-white p-3.5 dark:bg-slate-900/75">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5">
                  <Sparkles className="h-3.5 w-3.5 text-slate-500 dark:text-slate-400" />
                  <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-800 dark:text-slate-200">
                    AI Deep Analysis
                  </h3>
                </div>
                {hasAIConfigured && (
                  <span className="max-w-[165px] truncate rounded-md bg-slate-100 px-1.5 py-0.5 text-[10px] text-slate-600 dark:bg-slate-800 dark:text-slate-400">
                    {activeAgent ? activeAgent.name : formatProviderName(settings.ai.provider)} •{' '}
                    {displayModel}
                  </span>
                )}
              </div>

              {settings.aiAgents.length > 0 && (
                <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
                  {settings.aiAgents.map((agent) => {
                    const isSelected = settings.activeAgentId === agent.id;
                    return (
                      <button
                        key={agent.id}
                        type="button"
                        disabled={switchingAgent || runningAI}
                        onClick={() => void handleSelectAgent(agent.id)}
                        title={`${agent.provider === 'gemini' ? 'Gemini' : 'OpenAI'} • ${agent.model}`}
                        className={`inline-flex max-w-[155px] items-center gap-1 truncate rounded-lg px-2 py-1 text-[11px] font-medium transition disabled:opacity-60 ${
                          isSelected
                            ? 'bg-slate-100 text-slate-900 ring-1 ring-orange-500 dark:bg-slate-800/80 dark:text-slate-100 dark:ring-orange-400'
                            : 'bg-slate-100 text-slate-600 hover:bg-slate-200/70 hover:text-slate-900 dark:bg-slate-800/80 dark:text-slate-300 dark:hover:bg-slate-800'
                        }`}
                      >
                        <span className="truncate">{agent.name}</span>
                      </button>
                    );
                  })}
                  <button
                    type="button"
                    disabled={switchingAgent || runningAI}
                    onClick={() => void handleSelectAgent(null)}
                    className={`rounded-lg px-2 py-1 text-[11px] font-medium transition disabled:opacity-60 ${
                      settings.activeAgentId === null && !hasAIConfigured
                        ? 'bg-slate-100 text-slate-900 ring-1 ring-orange-500 dark:bg-slate-800/80 dark:text-slate-100 dark:ring-orange-400'
                        : 'bg-slate-100 text-slate-500 hover:bg-slate-200/70 dark:bg-slate-800/80 dark:text-slate-400 dark:hover:bg-slate-800'
                    }`}
                  >
                    Off
                  </button>
                </div>
              )}

              {!hasAIConfigured ? (
                <div className="mt-2.5 flex items-center justify-between gap-3 rounded-xl bg-slate-50 p-2.5 dark:bg-slate-800/60">
                  <p className="text-[11px] leading-snug text-slate-600 dark:text-slate-400">
                    {settings.aiAgents.length > 0
                      ? 'Select one of your saved AI agents above or configure a new one in Options.'
                      : 'Optionally add your own Gemini or OpenAI API key for nuanced gap insights & tailored CV tips.'}
                  </p>
                  <button
                    type="button"
                    onClick={handleOpenOptions}
                    className="shrink-0 rounded-lg bg-white px-2.5 py-1.5 text-[11px] font-medium text-slate-700 transition hover:bg-slate-100 dark:bg-slate-900/70 dark:text-slate-200 dark:hover:bg-slate-700"
                  >
                    {settings.aiAgents.length > 0 ? 'Manage' : 'Configure'}
                  </button>
                </div>
              ) : (
                <div className="mt-2.5 space-y-3">
                  <button
                    type="button"
                    onClick={() => void handleRunAIAnalysis()}
                    disabled={runningAI}
                    className="inline-flex w-full items-center justify-center gap-2 rounded-xl bg-orange-600 px-3 py-2 text-xs font-semibold text-white transition hover:bg-orange-500 disabled:cursor-not-allowed disabled:opacity-60 dark:bg-orange-500 dark:hover:bg-orange-400"
                  >
                    {runningAI ? (
                      <>
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        <span>Running AI Deep Analysis...</span>
                      </>
                    ) : (
                      <>
                        <Zap className="h-3.5 w-3.5" />
                        <span>
                          {tabState.aiAnalysis ? 'Re-run AI Deep Analysis' : 'Run AI Deep Analysis'}
                        </span>
                      </>
                    )}
                  </button>

                  {aiError && (
                    <div className="break-words rounded-xl bg-rose-500/10 p-2.5 text-[11px] leading-relaxed text-rose-700 [overflow-wrap:anywhere] dark:text-rose-200">
                      {aiError}
                    </div>
                  )}

                  {tabState.aiAnalysis && (
                    <div className="space-y-2.5 rounded-xl bg-slate-50 p-3 dark:bg-slate-800/60">
                      <div className="flex items-center justify-between pb-1">
                        <span className="text-[11px] font-medium text-slate-700 dark:text-slate-300">
                          AI Fit Assessment
                        </span>
                        <span
                          className={`rounded-md px-2 py-0.5 text-xs font-bold tabular-nums ${
                            getScoreTone(tabState.aiAnalysis.fitScore).badge
                          }`}
                        >
                          {Math.round(tabState.aiAnalysis.fitScore)}% Fit
                        </span>
                      </div>

                      <p className="text-xs leading-relaxed text-slate-700 dark:text-slate-300">
                        {tabState.aiAnalysis.summary}
                      </p>

                      {tabState.aiAnalysis.strengths.length > 0 && (
                        <div>
                          <h4 className="mb-1 text-[10px] font-semibold uppercase tracking-wider text-emerald-600 dark:text-emerald-400">
                            Strengths
                          </h4>
                          <ul className="space-y-1 text-[11px] text-slate-700 dark:text-slate-300">
                            {tabState.aiAnalysis.strengths.map((item, idx) => (
                              <li key={idx} className="flex items-start gap-1.5">
                                <span className="mt-1 h-1.5 w-1.5 shrink-0 rounded-full bg-emerald-500 dark:bg-emerald-400" />
                                <span>{item}</span>
                              </li>
                            ))}
                          </ul>
                        </div>
                      )}

                      {tabState.aiAnalysis.criticalGaps.length > 0 && (
                        <div>
                          <h4 className="mb-1 text-[10px] font-semibold uppercase tracking-wider text-rose-600 dark:text-rose-400">
                            Critical Gaps
                          </h4>
                          <ul className="space-y-1 text-[11px] text-slate-700 dark:text-slate-300">
                            {tabState.aiAnalysis.criticalGaps.map((item, idx) => (
                              <li key={idx} className="flex items-start gap-1.5">
                                <span className="mt-1 h-1.5 w-1.5 shrink-0 rounded-full bg-rose-500 dark:bg-rose-400" />
                                <span>{item}</span>
                              </li>
                            ))}
                          </ul>
                        </div>
                      )}

                      {tabState.aiAnalysis.niceToHaveGaps.length > 0 && (
                        <div>
                          <h4 className="mb-1 text-[10px] font-semibold uppercase tracking-wider text-amber-600 dark:text-amber-400">
                            Nice-to-Have Gaps
                          </h4>
                          <ul className="space-y-1 text-[11px] text-slate-700 dark:text-slate-300">
                            {tabState.aiAnalysis.niceToHaveGaps.map((item, idx) => (
                              <li key={idx} className="flex items-start gap-1.5">
                                <span className="mt-1 h-1.5 w-1.5 shrink-0 rounded-full bg-amber-500 dark:bg-amber-400" />
                                <span>{item}</span>
                              </li>
                            ))}
                          </ul>
                        </div>
                      )}

                      {tabState.aiAnalysis.resumeTips.length > 0 && (
                        <div>
                          <h4 className="mb-1 text-[10px] font-semibold uppercase tracking-wider text-slate-600 dark:text-slate-400">
                            Resume Tailoring Tips
                          </h4>
                          <ul className="space-y-1 text-[11px] text-slate-700 dark:text-slate-300">
                            {tabState.aiAnalysis.resumeTips.map((item, idx) => (
                              <li key={idx} className="flex items-start gap-1.5">
                                <span className="mt-1 h-1.5 w-1.5 shrink-0 rounded-full bg-slate-400 dark:bg-slate-500" />
                                <span>{item}</span>
                              </li>
                            ))}
                          </ul>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              )}
            </section>
          </div>
        ) : (
          /* No Job Detected on Current Tab */
          <div className="space-y-3">
            <div className="rounded-2xl bg-white p-4 dark:bg-slate-900/90">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-slate-100 dark:bg-slate-800">
                    <FileText className="h-4 w-4 text-slate-700 dark:text-slate-200" />
                  </div>
                  <div>
                    <p className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                      {activeSavedResume ? activeSavedResume.name : 'Your CV Profile Ready'}
                    </p>
                    <p className="text-[11px] text-slate-500 dark:text-slate-400">
                      {allResumeSkills.length} skill{allResumeSkills.length === 1 ? '' : 's'} active
                      {resume.fileName ? ` • ${resume.fileName}` : ''}
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={handleOpenOptions}
                  className="rounded-lg bg-slate-100 px-2.5 py-1 text-[11px] font-medium text-slate-700 transition hover:bg-slate-200/70 hover:text-slate-950 dark:bg-slate-800 dark:text-slate-300 dark:hover:bg-slate-700 dark:hover:text-white"
                >
                  Edit CV
                </button>
              </div>
            </div>

            <div className="rounded-2xl bg-white p-4 text-center dark:bg-slate-900/75">
              <div className="mx-auto mb-2.5 flex h-10 w-10 items-center justify-center rounded-xl bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                <Briefcase className="h-5 w-5" />
              </div>
              <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                Ready to analyze this page
              </h2>
              <p className="mt-1 text-xs leading-relaxed text-slate-600 dark:text-slate-400">
                LinkedIn Jobs are scanned automatically. On Djinni, Indeed, Glassdoor, Greenhouse, or
                company career pages, click <strong>Scan This Page</strong> below.
              </p>

              <div className="mt-4 flex flex-col gap-2">
                <button
                  type="button"
                  onClick={() => void handleScanPage()}
                  disabled={scanning}
                  className="inline-flex w-full items-center justify-center gap-2 rounded-xl bg-orange-600 px-4 py-2 text-xs font-semibold text-white transition hover:bg-orange-500 disabled:opacity-60 dark:bg-orange-500 dark:hover:bg-orange-400"
                >
                  <RefreshCw className={`h-3.5 w-3.5 ${scanning ? 'animate-spin' : ''}`} />
                  <span>{scanning ? 'Scanning This Page...' : 'Scan This Page'}</span>
                </button>

                <button
                  type="button"
                  onClick={handleOpenLinkedInJobs}
                  className="inline-flex w-full items-center justify-center gap-1.5 rounded-xl bg-slate-100 px-4 py-2 text-xs font-medium text-slate-700 transition hover:bg-slate-200/70 dark:bg-slate-800/80 dark:text-slate-200 dark:hover:bg-slate-800"
                >
                  <span>Open LinkedIn Jobs</span>
                  <ExternalLink className="h-3.5 w-3.5 text-slate-500 dark:text-slate-400" />
                </button>
              </div>
            </div>
          </div>
        )}
      </main>
    </div>
  );
}
