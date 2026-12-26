import {
  type ChangeEvent,
  type DragEvent,
  type KeyboardEvent,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  AlertCircle,
  Check,
  CheckCircle2,
  Cpu,
  Eye,
  EyeOff,
  FileText,
  Loader2,
  Monitor,
  Moon,
  Pencil,
  Plus,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  Sliders,
  Sparkles,
  Sun,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { BrandLogo } from '../shared/BrandLogo.tsx';
import { extractSkillsFromText } from '../core/matcher.ts';
import { normalizeSkillName } from '../core/skills-taxonomy.ts';
import { extractTextFromPdf } from '../services/pdf-parser.ts';
import type {
  GetStatePayload,
  RuntimeRequest,
  RuntimeResponse,
  SelectAIAgentPayload,
  SelectResumePayload,
  TestAIConnectionPayload,
} from '../shared/messages.ts';
import { ensureAIHostPermission } from '../shared/permissions.ts';
import {
  DEFAULT_RESUME,
  DEFAULT_SETTINGS,
  STORAGE_KEYS,
  deriveDefaultResumeName,
  getAllResumeSkills,
} from '../shared/storage.ts';
import { applyDocumentTheme, subscribeSystemTheme } from '../shared/theme.ts';
import type {
  AIAgentProfile,
  AIProvider,
  ExtensionSettings,
  ResumeLibrary,
  SavedResumeProfile,
  ThemeMode,
} from '../shared/types.ts';
import {
  areHighlightSettingsEqual,
  cloneAgentDraft,
  cloneHighlightSettings,
  cloneResumeDraft,
  createResumeDraftFromProfile,
  isAgentDraftDirty,
  isResumeDraftDirty,
  type AgentDraft,
  type HighlightSettings,
  type ResumeDraft,
} from './dirty-state.ts';

type OptionsTab = 'resume' | 'highlighting' | 'ai';

const MODEL_PRESETS: Record<Exclude<AIProvider, 'none'>, string[]> = {
  gemini: [
    'gemini-4-hydrogen',
    'gemini-4-neon',
    'gemini-4-argon',
    'gemini-4-carbon',
    'gemini-3.5-flash-lite',
  ],
  openai: ['gpt-6.2-sol', 'gpt-6.2-astra', 'gpt-6-luna', 'gpt-6.1-terra'],
};

const DEFAULT_MODEL_FOR_PROVIDER: Record<AIProvider, string> = {
  none: 'gemini-4-hydrogen',
  gemini: 'gemini-4-hydrogen',
  openai: 'gpt-6.2-sol',
};

function createEmptyAgentDraft(provider: Exclude<AIProvider, 'none'> = 'gemini'): AgentDraft {
  return {
    id: null,
    name: '',
    provider,
    model: DEFAULT_MODEL_FOR_PROVIDER[provider],
    apiKey: '',
  };
}

function createAgentId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `agent-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
}

const MAX_RESUME_FILE_NAME_CHARS = 160;
const MAX_RESUME_RAW_TEXT_CHARS = 200_000;
const MAX_CUSTOM_SKILLS = 200;
const MAX_CUSTOM_SKILL_CHARS = 64;
const MAX_PROFILE_NAME_CHARS = 120;
const UNSAFE_FILE_NAME_CHARS_RE = /[\u0000-\u001F\u007F\u202A-\u202E\u2066-\u2069]/g;

function sanitizeFileName(rawName: string): string {
  const cleaned = rawName.replace(UNSAFE_FILE_NAME_CHARS_RE, '').trim();
  return cleaned.slice(0, MAX_RESUME_FILE_NAME_CHARS) || 'resume.pdf';
}

function maskApiKey(apiKey: string): string {
  const trimmed = apiKey.trim();
  if (!trimmed) return 'No API key';
  if (trimmed.length <= 12) return '••••••••';
  return `••••••••${trimmed.slice(-4)}`;
}

function createEmptyResumeDraft(): ResumeDraft {
  return {
    id: null,
    name: '',
    rawText: '',
    fileName: undefined,
    skills: [],
    customSkills: [],
  };
}

function createResumeId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `cv-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
}

const THEME_OPTIONS: ReadonlyArray<{
  id: ThemeMode;
  label: string;
  description: string;
  Icon: typeof Moon;
}> = [
  { id: 'dark', label: 'Dark', description: 'Deep slate dark mode', Icon: Moon },
  { id: 'light', label: 'Light', description: 'Crisp high-contrast light mode', Icon: Sun },
  { id: 'system', label: 'System', description: 'Follow browser / OS theme', Icon: Monitor },
];

async function sendRuntimeMessage<T = unknown>(request: RuntimeRequest): Promise<T> {
  const response = (await chrome.runtime.sendMessage(request)) as RuntimeResponse<T> | undefined;
  if (!response) {
    throw new Error('No response from CVMatch background service.');
  }
  if (!response.ok) {
    throw new Error(response.error || 'Extension request failed.');
  }
  return response.data;
}

interface ToggleRowProps {
  title: string;
  description: string;
  checked: boolean;
  onToggle: () => void;
}

function ToggleRow({ title, description, checked, onToggle }: ToggleRowProps) {
  return (
    <div className="flex items-start justify-between gap-4 rounded-xl bg-slate-50 p-4 dark:bg-slate-800/60">
      <div>
        <p className="text-sm font-medium text-slate-900 dark:text-slate-100">{title}</p>
        <p className="mt-1 text-xs leading-relaxed text-slate-600 dark:text-slate-400">
          {description}
        </p>
      </div>
      <button
        type="button"
        role="switch"
        aria-label={title}
        aria-checked={checked}
        onClick={onToggle}
        className={`relative mt-0.5 inline-flex h-6 w-11 shrink-0 cursor-pointer items-center rounded-full transition-colors ${
          checked ? 'bg-orange-600 dark:bg-orange-500' : 'bg-slate-300 dark:bg-slate-700'
        }`}
      >
        <span
          className={`inline-block h-4 w-4 transform rounded-full bg-white transition-transform ${
            checked ? 'translate-x-6' : 'translate-x-1'
          }`}
        />
      </button>
    </div>
  );
}

export default function App() {
  const [activeTab, setActiveTab] = useState<OptionsTab>('resume');

  const [resumes, setResumes] = useState<SavedResumeProfile[]>([]);
  const [activeResumeId, setActiveResumeId] = useState<string | null>(null);
  const [settings, setSettings] = useState<ExtensionSettings>(DEFAULT_SETTINGS);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  // Resume library & editor state
  const [resumeEditorMode, setResumeEditorMode] = useState<'closed' | 'create' | 'edit'>('closed');
  const [resumeDraft, setResumeDraft] = useState<ResumeDraft>(() => createEmptyResumeDraft());
  const [resumeBaselineDraft, setResumeBaselineDraft] = useState<ResumeDraft>(() =>
    createEmptyResumeDraft(),
  );
  const [confirmDeleteResumeId, setConfirmDeleteResumeId] = useState<string | null>(null);
  const [switchingResumeId, setSwitchingResumeId] = useState<string | null>(null);
  const [isDragging, setIsDragging] = useState(false);
  const [parsingPdf, setParsingPdf] = useState(false);
  const [pdfError, setPdfError] = useState<string | null>(null);
  const [extractNotice, setExtractNotice] = useState<string | null>(null);
  const [customSkillInput, setCustomSkillInput] = useState('');
  const [savingResume, setSavingResume] = useState(false);
  const [resumeSaveError, setResumeSaveError] = useState<string | null>(null);
  const [confirmClearResume, setConfirmClearResume] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const resumeEditorRef = useRef<HTMLElement | null>(null);

  // Settings tabs state
  const [savingSettings, setSavingSettings] = useState(false);
  const [savedHighlightSettings, setSavedHighlightSettings] = useState<HighlightSettings>(() =>
    cloneHighlightSettings(DEFAULT_SETTINGS.highlight),
  );
  const [settingsError, setSettingsError] = useState<string | null>(null);

  // Floating save confirmation toast (auto-dismisses after 3s)
  const [savedToast, setSavedToast] = useState<string | null>(null);
  const toastTimerRef = useRef<number | null>(null);

  // AI agents & editor state
  const [editorMode, setEditorMode] = useState<'closed' | 'create' | 'edit'>('closed');
  const [agentDraft, setAgentDraft] = useState<AgentDraft>(() => createEmptyAgentDraft('gemini'));
  const [agentBaselineDraft, setAgentBaselineDraft] = useState<AgentDraft>(() =>
    createEmptyAgentDraft('gemini'),
  );
  const [agentFormError, setAgentFormError] = useState<string | null>(null);
  const [savingAgent, setSavingAgent] = useState(false);
  const [confirmDeleteAgentId, setConfirmDeleteAgentId] = useState<string | null>(null);
  const [switchingAgentId, setSwitchingAgentId] = useState<string | null>(null);
  const [showApiKey, setShowApiKey] = useState(false);
  const [testingAI, setTestingAI] = useState(false);
  const [testResult, setTestResult] = useState<{ ok: boolean; message: string } | null>(null);
  const agentEditorRef = useRef<HTMLElement | null>(null);

  // Sticky header scroll behavior (top bar stays fixed, nav collapses on scroll down)
  const [showHeaderNav, setShowHeaderNav] = useState(true);
  const showHeaderNavRef = useRef(true);
  const headerNavRef = useRef<HTMLDivElement | null>(null);
  const lastScrollYRef = useRef(0);
  const navToggleLockUntilRef = useRef(0);

  const updateHeaderNavVisible = useCallback((visible: boolean) => {
    if (showHeaderNavRef.current === visible) return;
    if (
      !visible &&
      headerNavRef.current &&
      document.activeElement instanceof HTMLElement &&
      headerNavRef.current.contains(document.activeElement)
    ) {
      document.activeElement.blur();
    }
    showHeaderNavRef.current = visible;
    setShowHeaderNav(visible);
  }, []);

  useEffect(() => {
    lastScrollYRef.current = Math.max(0, window.scrollY);
    const handleScroll = () => {
      const currentY = Math.max(0, window.scrollY);
      if (currentY <= 32) {
        updateHeaderNavVisible(true);
        lastScrollYRef.current = currentY;
        return;
      }
      if (performance.now() < navToggleLockUntilRef.current) {
        lastScrollYRef.current = currentY;
        return;
      }
      const delta = currentY - lastScrollYRef.current;
      if (delta > 12 && currentY > 72 && showHeaderNavRef.current) {
        navToggleLockUntilRef.current = performance.now() + 240;
        updateHeaderNavVisible(false);
        lastScrollYRef.current = currentY;
      } else if (delta < -8 && !showHeaderNavRef.current) {
        navToggleLockUntilRef.current = performance.now() + 240;
        updateHeaderNavVisible(true);
        lastScrollYRef.current = currentY;
      } else if (
        (showHeaderNavRef.current && currentY < lastScrollYRef.current) ||
        (!showHeaderNavRef.current && currentY > lastScrollYRef.current)
      ) {
        lastScrollYRef.current = currentY;
      }
    };

    window.addEventListener('scroll', handleScroll, { passive: true });
    return () => window.removeEventListener('scroll', handleScroll);
  }, [updateHeaderNavVisible]);

  useEffect(() => {
    updateHeaderNavVisible(true);
    setConfirmDeleteResumeId(null);
    setConfirmDeleteAgentId(null);
    setConfirmClearResume(false);
  }, [activeTab, updateHeaderNavVisible]);

  const showSavedToast = useCallback((message: string) => {
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
    }
    setSavedToast(message);
    toastTimerRef.current = window.setTimeout(() => {
      setSavedToast(null);
      toastTimerRef.current = null;
    }, 3000);
  }, []);

  useEffect(() => {
    return () => {
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current);
      }
    };
  }, []);

  const resumeDirty = useMemo(
    () => isResumeDraftDirty(resumeDraft, resumeBaselineDraft),
    [resumeDraft, resumeBaselineDraft],
  );
  const settingsDirty = useMemo(
    () => !areHighlightSettingsEqual(settings.highlight, savedHighlightSettings),
    [settings.highlight, savedHighlightSettings],
  );
  const agentFormDirty = useMemo(
    () => isAgentDraftDirty(agentDraft, agentBaselineDraft),
    [agentDraft, agentBaselineDraft],
  );

  const loadInitialState = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const payload = await sendRuntimeMessage<GetStatePayload>({ type: 'GET_STATE' });
      setResumes(payload.resumes);
      setActiveResumeId(payload.activeResumeId);
      setSettings(payload.settings);
      setSavedHighlightSettings(cloneHighlightSettings(payload.settings.highlight));
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : 'Failed to load saved settings.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadInitialState();
  }, [loadInitialState]);

  useEffect(() => {
    applyDocumentTheme(settings.theme);
    if (settings.theme !== 'system') return;
    return subscribeSystemTheme(() => {
      applyDocumentTheme('system');
    });
  }, [settings.theme]);

  useEffect(() => {
    const handleStorageChange = (
      changes: Record<string, chrome.storage.StorageChange>,
      areaName: string,
    ) => {
      if (areaName !== 'local') return;
      if (
        !settingsDirty &&
        !agentFormDirty &&
        (STORAGE_KEYS.SETTINGS in changes ||
          STORAGE_KEYS.AI_SECRET in changes ||
          STORAGE_KEYS.AI_AGENT_SECRETS in changes)
      ) {
        void sendRuntimeMessage<GetStatePayload>({ type: 'GET_STATE' })
          .then((payload) => {
            setSettings(payload.settings);
            setSavedHighlightSettings(cloneHighlightSettings(payload.settings.highlight));
          })
          .catch(() => undefined);
      }

      if (
        !resumeDirty &&
        (STORAGE_KEYS.RESUME in changes || STORAGE_KEYS.RESUME_LIBRARY in changes)
      ) {
        void sendRuntimeMessage<GetStatePayload>({ type: 'GET_STATE' })
          .then((payload) => {
            setResumes(payload.resumes);
            setActiveResumeId(payload.activeResumeId);
          })
          .catch(() => undefined);
      }
    };

    chrome.storage.onChanged.addListener(handleStorageChange);
    return () => {
      chrome.storage.onChanged.removeListener(handleStorageChange);
    };
  }, [settingsDirty, agentFormDirty, resumeDirty]);

  useEffect(() => {
    if (!resumeDirty && !settingsDirty && !agentFormDirty) return;
    const handleBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', handleBeforeUnload);
    return () => {
      window.removeEventListener('beforeunload', handleBeforeUnload);
    };
  }, [resumeDirty, settingsDirty, agentFormDirty]);

  const draftSkillsCount = useMemo(
    () => getAllResumeSkills({ ...DEFAULT_RESUME, ...resumeDraft }).length,
    [resumeDraft],
  );
  const showResumeEditor = resumeEditorMode !== 'closed' || resumes.length === 0;

  const handleOpenCreateResume = () => {
    const emptyDraft = createEmptyResumeDraft();
    setResumeDraft(emptyDraft);
    setResumeBaselineDraft(cloneResumeDraft(emptyDraft));
    setResumeEditorMode('create');
    setResumeSaveError(null);
    setPdfError(null);
    setExtractNotice(null);
    setCustomSkillInput('');
    setConfirmClearResume(false);
    setConfirmDeleteResumeId(null);
    window.requestAnimationFrame(() => {
      resumeEditorRef.current?.scrollIntoView?.({ behavior: 'smooth', block: 'start' });
    });
  };

  const handleStartEditResume = (cv: SavedResumeProfile) => {
    const draft = createResumeDraftFromProfile(cv);
    setResumeDraft(draft);
    setResumeBaselineDraft(cloneResumeDraft(draft));
    setResumeEditorMode('edit');
    setResumeSaveError(null);
    setPdfError(null);
    setExtractNotice(null);
    setCustomSkillInput('');
    setConfirmClearResume(false);
    setConfirmDeleteResumeId(null);
    window.requestAnimationFrame(() => {
      resumeEditorRef.current?.scrollIntoView?.({ behavior: 'smooth', block: 'start' });
    });
  };

  const handleCancelResumeEditor = () => {
    const emptyDraft = createEmptyResumeDraft();
    setResumeEditorMode('closed');
    setResumeDraft(emptyDraft);
    setResumeBaselineDraft(cloneResumeDraft(emptyDraft));
    setResumeSaveError(null);
    setPdfError(null);
    setExtractNotice(null);
    setCustomSkillInput('');
    setConfirmClearResume(false);
  };

  const handleResetResumeDraft = () => {
    setResumeDraft(cloneResumeDraft(resumeBaselineDraft));
    setResumeSaveError(null);
    setPdfError(null);
    setExtractNotice(null);
    setCustomSkillInput('');
    setConfirmClearResume(false);
  };

  const handleSelectActiveResume = async (resumeId: string) => {
    if (switchingResumeId) return;
    setSwitchingResumeId(resumeId);
    setResumeSaveError(null);
    try {
      const payload = await sendRuntimeMessage<SelectResumePayload>({
        type: 'SELECT_RESUME',
        resumeId,
      });
      setActiveResumeId(payload.activeResumeId);
      const selected = resumes.find((item) => item.id === resumeId);
      showSavedToast(selected ? `Switched to "${selected.name}"` : 'Switched active resume');
    } catch (err) {
      setResumeSaveError(err instanceof Error ? err.message : 'Failed to switch resume.');
    } finally {
      setSwitchingResumeId(null);
    }
  };

  const handleDeleteResume = async (cv: SavedResumeProfile) => {
    if (confirmDeleteResumeId !== cv.id) {
      setConfirmDeleteResumeId(cv.id);
      return;
    }

    const remaining = resumes.filter((item) => item.id !== cv.id);
    const nextActiveId =
      activeResumeId === cv.id ? (remaining[0]?.id ?? null) : activeResumeId;

    try {
      const savedLib = await sendRuntimeMessage<ResumeLibrary>({
        type: 'SAVE_RESUME_LIBRARY',
        resumes: remaining,
        activeResumeId: nextActiveId,
      });
      setResumes(savedLib.resumes);
      setActiveResumeId(savedLib.activeResumeId);
      setConfirmDeleteResumeId(null);
      if (resumeDraft.id === cv.id) {
        handleCancelResumeEditor();
      }
      showSavedToast(`Deleted "${cv.name}"`);
    } catch (err) {
      setResumeSaveError(err instanceof Error ? err.message : 'Failed to delete resume.');
    }
  };

  const handleThemeChange = async (theme: ThemeMode) => {
    setSettings((prev) => ({ ...prev, theme }));
    try {
      await sendRuntimeMessage({ type: 'SAVE_THEME', theme });
    } catch {
      // Keep local selection active
    }
  };

  const handlePdfFile = async (file: File) => {
    const isPdf =
      file.type === 'application/pdf' || file.name.toLowerCase().endsWith('.pdf');
    if (!isPdf) {
      setPdfError('Please select a valid .pdf file.');
      return;
    }

    setParsingPdf(true);
    setPdfError(null);
    setExtractNotice(null);

    try {
      const safeFileName = sanitizeFileName(file.name);
      const text = await extractTextFromPdf(file);
      const trimmed = text.trim().slice(0, MAX_RESUME_RAW_TEXT_CHARS);
      if (!trimmed) {
        throw new Error(
          'No selectable text was found in this PDF. Try pasting your resume text below instead.',
        );
      }
      const extracted = extractSkillsFromText(trimmed);
      setResumeDraft((prev) => ({
        ...prev,
        name: prev.name.trim()
          ? prev.name.slice(0, MAX_PROFILE_NAME_CHARS)
          : deriveDefaultResumeName({ fileName: safeFileName }).slice(0, MAX_PROFILE_NAME_CHARS),
        rawText: trimmed,
        fileName: safeFileName,
        skills: extracted,
      }));
      setResumeSaveError(null);
      setExtractNotice(
        `Parsed "${safeFileName}" and extracted ${extracted.length} skill${
          extracted.length === 1 ? '' : 's'
        }. Click "Save Resume" in the floating bar below to apply.`,
      );
    } catch (err) {
      setPdfError(
        err instanceof Error ? err.message : 'Failed to extract text from PDF.',
      );
    } finally {
      setParsingPdf(false);
    }
  };

  const handleFileInputChange = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (file) {
      void handlePdfFile(file);
    }
    event.target.value = '';
  };

  const handleDragOver = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    event.stopPropagation();
    if (!isDragging) setIsDragging(true);
  };

  const handleDragLeave = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    event.stopPropagation();
    setIsDragging(false);
  };

  const handleDrop = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    event.stopPropagation();
    setIsDragging(false);
    const file = event.dataTransfer.files?.[0];
    if (file) {
      void handlePdfFile(file);
    }
  };

  const handleRawTextChange = (value: string) => {
    setResumeDraft((prev) => ({
      ...prev,
      rawText: value.slice(0, MAX_RESUME_RAW_TEXT_CHARS),
    }));
    setResumeSaveError(null);
  };

  const handleReextractSkills = () => {
    setPdfError(null);
    const extracted = extractSkillsFromText(resumeDraft.rawText);
    setResumeDraft((prev) => ({
      ...prev,
      skills: extracted,
    }));
    setResumeSaveError(null);
    setExtractNotice(
      `Extracted ${extracted.length} recognized skill${
        extracted.length === 1 ? '' : 's'
      } from your resume text.`,
    );
  };

  const handleAddCustomSkill = () => {
    const rawEntries = customSkillInput
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);

    if (rawEntries.length === 0) return;

    let addedCount = 0;

    setResumeDraft((prev) => {
      const existingLower = new Set(
        [...prev.skills, ...prev.customSkills].map((s) => s.toLowerCase()),
      );
      const nextSkills = [...prev.skills];
      const nextCustom = [...prev.customSkills];

      for (const entry of rawEntries) {
        const clipped = entry.slice(0, MAX_CUSTOM_SKILL_CHARS).trim();
        if (!clipped) continue;
        const canonical = normalizeSkillName(clipped);
        const resolvedName = (canonical ? canonical.name : clipped).slice(0, MAX_CUSTOM_SKILL_CHARS);
        const lower = resolvedName.toLowerCase();

        if (existingLower.has(lower)) {
          continue;
        }
        if (!canonical && nextCustom.length >= MAX_CUSTOM_SKILLS) {
          continue;
        }
        existingLower.add(lower);
        addedCount += 1;

        if (canonical) {
          nextSkills.push(resolvedName);
        } else {
          nextCustom.push(resolvedName);
        }
      }

      if (addedCount === 0) return prev;
      return {
        ...prev,
        skills: nextSkills,
        customSkills: nextCustom,
      };
    });

    setCustomSkillInput('');
    if (addedCount > 0) {
      setResumeSaveError(null);
    }
  };

  const handleCustomSkillKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      handleAddCustomSkill();
    }
  };

  const handleRemoveSkill = (skillToRemove: string, source: 'skills' | 'customSkills') => {
    setResumeDraft((prev) => ({
      ...prev,
      [source]: prev[source].filter((s) => s !== skillToRemove),
    }));
    setResumeSaveError(null);
  };

  const handleClearResume = () => {
    if (!confirmClearResume) {
      setConfirmClearResume(true);
      return;
    }
    setResumeDraft((prev) => ({
      ...createEmptyResumeDraft(),
      id: prev.id,
      name: prev.name,
    }));
    setConfirmClearResume(false);
    setExtractNotice(null);
    setPdfError(null);
  };

  const handleSaveResume = async () => {
    const trimmedRaw = resumeDraft.rawText.trim();
    if (!trimmedRaw && resumeDraft.skills.length === 0 && resumeDraft.customSkills.length === 0) {
      setResumeSaveError('Please upload a PDF, paste resume text, or add at least one skill.');
      return;
    }

    setSavingResume(true);
    setResumeSaveError(null);
    try {
      let nextSkills = resumeDraft.skills;
      let autoExtracted = false;

      if (trimmedRaw.length > 0 && resumeDraft.skills.length === 0 && resumeDraft.customSkills.length === 0) {
        nextSkills = extractSkillsFromText(resumeDraft.rawText);
        autoExtracted = true;
      }

      const isEditing = Boolean(resumeDraft.id);
      const targetId = resumeDraft.id ?? createResumeId();
      const resolvedName = (
        resumeDraft.name.trim() ||
        deriveDefaultResumeName({ fileName: resumeDraft.fileName }, resumes.length + 1)
      ).slice(0, MAX_PROFILE_NAME_CHARS);

      const savedProfile: SavedResumeProfile = {
        id: targetId,
        name: resolvedName,
        rawText: resumeDraft.rawText.slice(0, MAX_RESUME_RAW_TEXT_CHARS),
        fileName: resumeDraft.fileName ? sanitizeFileName(resumeDraft.fileName) : undefined,
        skills: nextSkills,
        customSkills: resumeDraft.customSkills
          .slice(0, MAX_CUSTOM_SKILLS)
          .map((skill) => skill.slice(0, MAX_CUSTOM_SKILL_CHARS)),
        updatedAt: Date.now(),
      };

      const nextResumes = isEditing
        ? resumes.map((item) => (item.id === targetId ? savedProfile : item))
        : [...resumes, savedProfile];

      const shouldActivate = !isEditing || activeResumeId === targetId || activeResumeId === null;
      const nextActiveId = shouldActivate ? targetId : activeResumeId;

      const savedLib = await sendRuntimeMessage<ResumeLibrary>({
        type: 'SAVE_RESUME_LIBRARY',
        resumes: nextResumes,
        activeResumeId: nextActiveId,
      });

      setResumes(savedLib.resumes);
      setActiveResumeId(savedLib.activeResumeId);

      const emptyDraft = createEmptyResumeDraft();
      setConfirmClearResume(false);
      setResumeEditorMode('closed');
      setResumeDraft(emptyDraft);
      setResumeBaselineDraft(cloneResumeDraft(emptyDraft));
      showSavedToast(
        autoExtracted
          ? `Saved "${resolvedName}" (${nextSkills.length} skills extracted)`
          : `Resume "${resolvedName}" saved`,
      );
    } catch (err) {
      setResumeSaveError(err instanceof Error ? err.message : 'Failed to save resume.');
    } finally {
      setSavingResume(false);
    }
  };

  const updateHighlightSetting = (
    key: keyof ExtensionSettings['highlight'],
    value: boolean,
  ) => {
    setSettings((prev) => ({
      ...prev,
      highlight: {
        ...prev.highlight,
        [key]: value,
      },
    }));
    setSettingsError(null);
  };

  const handleResetSettings = () => {
    setSettings((prev) => ({
      ...prev,
      highlight: cloneHighlightSettings(savedHighlightSettings),
    }));
    setSettingsError(null);
  };

  const handleOpenCreateAgent = () => {
    const emptyDraft = createEmptyAgentDraft('gemini');
    setAgentDraft(emptyDraft);
    setAgentBaselineDraft(cloneAgentDraft(emptyDraft));
    setEditorMode('create');
    setAgentFormError(null);
    setTestResult(null);
    setShowApiKey(false);
    setConfirmDeleteAgentId(null);
    window.requestAnimationFrame(() => {
      agentEditorRef.current?.scrollIntoView?.({ behavior: 'smooth', block: 'start' });
    });
  };

  const handleStartEditAgent = (agent: AIAgentProfile) => {
    const draft: AgentDraft = {
      id: agent.id,
      name: agent.name,
      provider: agent.provider,
      model: agent.model,
      apiKey: agent.apiKey,
    };
    setAgentDraft(draft);
    setAgentBaselineDraft(cloneAgentDraft(draft));
    setEditorMode('edit');
    setAgentFormError(null);
    setTestResult(null);
    setShowApiKey(false);
    setConfirmDeleteAgentId(null);
    window.requestAnimationFrame(() => {
      agentEditorRef.current?.scrollIntoView?.({ behavior: 'smooth', block: 'start' });
    });
  };

  const handleCancelAgentEditor = () => {
    const emptyDraft = createEmptyAgentDraft('gemini');
    setEditorMode('closed');
    setAgentDraft(emptyDraft);
    setAgentBaselineDraft(cloneAgentDraft(emptyDraft));
    setAgentFormError(null);
    setTestResult(null);
    setShowApiKey(false);
  };

  const handleResetAgentDraft = () => {
    setAgentDraft(cloneAgentDraft(agentBaselineDraft));
    setAgentFormError(null);
    setTestResult(null);
    setShowApiKey(false);
  };

  const handleAgentDraftProviderChange = (provider: Exclude<AIProvider, 'none'>) => {
    setAgentDraft((prev) => {
      const currentModel = prev.model.trim();
      const shouldResetModel =
        !currentModel ||
        (provider === 'gemini' && !currentModel.startsWith('gemini')) ||
        (provider === 'openai' && !/^(?:gpt|o\d)/i.test(currentModel));
      return {
        ...prev,
        provider,
        model: shouldResetModel ? DEFAULT_MODEL_FOR_PROVIDER[provider] : prev.model,
      };
    });
    setAgentFormError(null);
    setTestResult(null);
  };

  const updateAgentDraftField = <K extends keyof Omit<AgentDraft, 'id' | 'provider'>>(
    key: K,
    value: AgentDraft[K],
  ) => {
    const nextValue =
      key === 'name' && typeof value === 'string'
        ? (value.slice(0, MAX_PROFILE_NAME_CHARS) as AgentDraft[K])
        : value;
    setAgentDraft((prev) => ({
      ...prev,
      [key]: nextValue,
    }));
    setAgentFormError(null);
    if (key === 'model' || key === 'apiKey') {
      setTestResult(null);
    }
  };

  const handleSelectActiveAgent = async (agentId: string | null) => {
    const selected = agentId
      ? settings.aiAgents.find((item) => item.id === agentId) ?? null
      : null;
    setSwitchingAgentId(agentId ?? '__off__');
    setAgentFormError(null);
    try {
      if (selected) {
        const hasPermission = await ensureAIHostPermission(selected.provider);
        if (!hasPermission) {
          throw new Error(
            'Permission to connect to the AI provider was denied. Allow host access when prompted.',
          );
        }
      }
      const payload = await sendRuntimeMessage<SelectAIAgentPayload>({
        type: 'SELECT_AI_AGENT',
        agentId,
      });
      setSettings((prev) => ({
        ...prev,
        activeAgentId: payload.activeAgentId,
        ai: payload.ai,
      }));
      showSavedToast(selected ? `Switched to "${selected.name}"` : 'Switched to Local Only (AI Off)');
    } catch (err) {
      setAgentFormError(err instanceof Error ? err.message : 'Failed to switch active agent.');
    } finally {
      setSwitchingAgentId(null);
    }
  };

  const handleDeleteAgent = async (agent: AIAgentProfile) => {
    if (confirmDeleteAgentId !== agent.id) {
      setConfirmDeleteAgentId(agent.id);
      return;
    }

    const remaining = settings.aiAgents.filter((item) => item.id !== agent.id);
    const wasActive = settings.activeAgentId === agent.id;
    const nextActive = wasActive ? (remaining[0] ?? null) : (remaining.find((item) => item.id === settings.activeAgentId) ?? null);

    const persistedSettings: ExtensionSettings = {
      ...settings,
      highlight: cloneHighlightSettings(savedHighlightSettings),
      aiAgents: remaining,
      activeAgentId: nextActive ? nextActive.id : null,
      ai: nextActive
        ? { provider: nextActive.provider, model: nextActive.model, apiKey: nextActive.apiKey }
        : { provider: 'none', model: DEFAULT_MODEL_FOR_PROVIDER.gemini, apiKey: '' },
    };

    try {
      await sendRuntimeMessage({ type: 'SAVE_SETTINGS', settings: persistedSettings });
      setSettings((prev) => ({
        ...prev,
        aiAgents: persistedSettings.aiAgents,
        activeAgentId: persistedSettings.activeAgentId,
        ai: persistedSettings.ai,
      }));
      setConfirmDeleteAgentId(null);
      if (agentDraft.id === agent.id) {
        handleCancelAgentEditor();
      }
      showSavedToast(`Deleted "${agent.name}"`);
    } catch (err) {
      setAgentFormError(err instanceof Error ? err.message : 'Failed to delete AI agent.');
    }
  };

  const handleSaveAgent = async () => {
    const trimmedKey = agentDraft.apiKey.trim();
    if (!trimmedKey) {
      setAgentFormError('Please enter an API key before saving this agent.');
      return;
    }

    if (testResult && !testResult.ok) {
      setAgentFormError('Connection test failed. Fix the model or API key and re-test before saving.');
      return;
    }

    const resolvedModel = agentDraft.model.trim() || DEFAULT_MODEL_FOR_PROVIDER[agentDraft.provider];
    const resolvedName = (
      agentDraft.name.trim() ||
      `${agentDraft.provider === 'gemini' ? 'Gemini' : 'OpenAI'} (${resolvedModel})`
    ).slice(0, MAX_PROFILE_NAME_CHARS);

    const existingAgent = agentDraft.id
      ? settings.aiAgents.find((item) => item.id === agentDraft.id) ?? null
      : null;
    const credentialsChanged =
      !existingAgent ||
      existingAgent.provider !== agentDraft.provider ||
      existingAgent.model !== resolvedModel ||
      existingAgent.apiKey !== trimmedKey;

    setSavingAgent(true);
    setAgentFormError(null);

    try {
      if (credentialsChanged && testResult?.ok !== true) {
        try {
          const hasPermission = await ensureAIHostPermission(agentDraft.provider);
          if (!hasPermission) {
            throw new Error(
              'Permission to connect to the AI provider was denied. Allow host access when prompted.',
            );
          }
          const verified = await sendRuntimeMessage<TestAIConnectionPayload>({
            type: 'TEST_AI_CONNECTION',
            settings: {
              provider: agentDraft.provider,
              model: resolvedModel,
              apiKey: trimmedKey,
            },
          });
          setTestResult({
            ok: true,
            message: `Connection succeeded with ${verified.model}.`,
          });
        } catch (err) {
          const message =
            err instanceof Error
              ? err.message
              : 'Connection test failed. Verify your key and model.';
          setTestResult({ ok: false, message });
          setAgentFormError('Connection test failed. Fix the model or API key before saving.');
          return;
        }
      }

      const isEditing = Boolean(agentDraft.id);
      const targetId = agentDraft.id ?? createAgentId();
      const savedAgent: AIAgentProfile = {
        id: targetId,
        name: resolvedName,
        provider: agentDraft.provider,
        model: resolvedModel,
        apiKey: trimmedKey,
        updatedAt: Date.now(),
      };

      const nextAgents = isEditing
        ? settings.aiAgents.map((item) => (item.id === targetId ? savedAgent : item))
        : [...settings.aiAgents, savedAgent];

      const shouldActivate = !isEditing || settings.activeAgentId === targetId || settings.activeAgentId === null;
      const nextActiveAgent = shouldActivate
        ? savedAgent
        : (nextAgents.find((item) => item.id === settings.activeAgentId) ?? savedAgent);

      const persistedSettings: ExtensionSettings = {
        ...settings,
        highlight: cloneHighlightSettings(savedHighlightSettings),
        aiAgents: nextAgents,
        activeAgentId: nextActiveAgent.id,
        ai: {
          provider: nextActiveAgent.provider,
          model: nextActiveAgent.model,
          apiKey: nextActiveAgent.apiKey,
        },
      };

      await sendRuntimeMessage({ type: 'SAVE_SETTINGS', settings: persistedSettings });
      setSettings((prev) => ({
        ...prev,
        aiAgents: persistedSettings.aiAgents,
        activeAgentId: persistedSettings.activeAgentId,
        ai: persistedSettings.ai,
      }));
      const emptyDraft = createEmptyAgentDraft('gemini');
      setEditorMode('closed');
      setAgentDraft(emptyDraft);
      setAgentBaselineDraft(cloneAgentDraft(emptyDraft));
      setShowApiKey(false);
      setTestResult(null);
      showSavedToast(`Agent "${savedAgent.name}" saved`);
    } catch (err) {
      setAgentFormError(err instanceof Error ? err.message : 'Failed to save AI agent.');
    } finally {
      setSavingAgent(false);
    }
  };

  const handleSaveSettings = async () => {
    setSavingSettings(true);
    setSettingsError(null);
    try {
      await sendRuntimeMessage({
        type: 'SAVE_HIGHLIGHT_SETTINGS',
        highlight: settings.highlight,
      });
      setSavedHighlightSettings(cloneHighlightSettings(settings.highlight));
      showSavedToast('Settings saved');
    } catch (err) {
      setSettingsError(
        err instanceof Error ? err.message : 'Failed to save settings.',
      );
    } finally {
      setSavingSettings(false);
    }
  };

  const handleTestAIConnection = async () => {
    if (!agentDraft.apiKey.trim()) {
      setTestResult({ ok: false, message: 'Please enter an API key before testing.' });
      return;
    }

    setTestingAI(true);
    setTestResult(null);
    try {
      const hasPermission = await ensureAIHostPermission(agentDraft.provider);
      if (!hasPermission) {
        throw new Error(
          'Permission to connect to the AI provider was denied. Allow host access when prompted.',
        );
      }
      const result = await sendRuntimeMessage<TestAIConnectionPayload>({
        type: 'TEST_AI_CONNECTION',
        settings: {
          provider: agentDraft.provider,
          model: agentDraft.model,
          apiKey: agentDraft.apiKey,
        },
      });
      setTestResult({
        ok: true,
        message: `Connection succeeded with ${result.model}.`,
      });
    } catch (err) {
      setTestResult({
        ok: false,
        message:
          err instanceof Error ? err.message : 'Connection test failed. Verify your key and model.',
      });
    } finally {
      setTestingAI(false);
    }
  };

  const activeProviderPresets = MODEL_PRESETS[agentDraft.provider];
  const showAgentEditor = editorMode !== 'closed' || settings.aiAgents.length === 0;

  const isAgentTestFailed = testResult !== null && !testResult.ok;

  const showFloatingResumeBar = activeTab === 'resume' && (resumeDirty || Boolean(resumeSaveError));
  const showFloatingSettingsBar =
    activeTab === 'highlighting' && (settingsDirty || Boolean(settingsError));
  const showFloatingAgentBar =
    activeTab === 'ai' && (agentFormDirty || Boolean(agentFormError) || isAgentTestFailed);

  return (
    <div className="min-h-screen bg-slate-100 text-slate-900 dark:bg-slate-950 dark:text-slate-100">
      {/* Top Bar */}
      <header className="sticky top-0 z-40 bg-white/95 backdrop-blur dark:bg-slate-900/90">
        <div className="border-b border-slate-200 dark:border-slate-700/80">
          <div className="mx-auto flex max-w-4xl flex-wrap items-center justify-between gap-4 px-6 py-5">
            <div className="flex items-center gap-3">
              <BrandLogo size={36} className="shrink-0" />
              <div>
                <h1 className="text-lg font-semibold leading-tight tracking-tight text-slate-900 dark:text-slate-100">
                  CVMatch Settings
                </h1>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Local CV profiles, highlighting &amp; optional AI
                </p>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2.5">
              {/* Compact 3-way Theme Switcher */}
              <div
                role="group"
                aria-label="Color theme"
                className="inline-flex items-center rounded-xl bg-slate-100 p-0.5 dark:bg-slate-800/80"
              >
                {THEME_OPTIONS.map(({ id, label, Icon }) => {
                  const active = settings.theme === id;
                  return (
                    <button
                      key={id}
                      type="button"
                      onClick={() => void handleThemeChange(id)}
                      aria-pressed={active}
                      title={`${label} theme`}
                      className={`inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-xs font-medium transition ${
                        active
                          ? 'bg-white text-slate-900 dark:bg-slate-700 dark:text-slate-100'
                          : 'text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200'
                      }`}
                    >
                      <Icon className="h-3.5 w-3.5" />
                      <span>{label}</span>
                    </button>
                  );
                })}
              </div>

              <div className="flex items-center gap-2 rounded-xl bg-slate-100 px-3 py-1.5 text-xs text-slate-700 dark:bg-slate-800/70 dark:text-slate-300">
                <ShieldCheck className="h-4 w-4 text-slate-500 dark:text-slate-400" />
                <span>100% Local Storage</span>
              </div>
            </div>
          </div>
        </div>

        <div
          ref={headerNavRef}
          className={`grid transition-[grid-template-rows,opacity] duration-200 ease-out ${
            showHeaderNav
              ? 'grid-rows-[1fr] opacity-100'
              : 'pointer-events-none grid-rows-[0fr] opacity-0'
          }`}
          inert={!showHeaderNav}
        >
          <div className="overflow-hidden">
            {/* Navigation Tabs (inside header, separated by full-width divider, centered) */}
            <nav
              onFocus={() => updateHeaderNavVisible(true)}
              className="mx-auto flex max-w-4xl flex-wrap items-center justify-center gap-3 px-6 py-3.5"
              role="tablist"
              aria-label="Settings sections"
            >
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'resume'}
              onClick={() => setActiveTab('resume')}
              className={`inline-flex items-center gap-2 px-3 py-1 text-sm font-medium transition ${
                activeTab === 'resume'
                  ? 'text-orange-600 dark:text-orange-400'
                  : 'text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200'
              }`}
            >
              <FileText className="h-4 w-4" />
              <span>My Resume &amp; Skills</span>
              {resumeDirty && (
                <span
                  title="Unsaved resume changes"
                  className="h-2 w-2 rounded-full bg-amber-400"
                />
              )}
            </button>

            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'highlighting'}
              onClick={() => setActiveTab('highlighting')}
              className={`inline-flex items-center gap-2 px-3 py-1 text-sm font-medium transition ${
                activeTab === 'highlighting'
                  ? 'text-orange-600 dark:text-orange-400'
                  : 'text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200'
              }`}
            >
              <Sliders className="h-4 w-4" />
              <span>Highlighting &amp; Behavior</span>
              {settingsDirty && (
                <span
                  title="Unsaved settings changes"
                  className="h-2 w-2 rounded-full bg-amber-400"
                />
              )}
            </button>

            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'ai'}
              onClick={() => setActiveTab('ai')}
              className={`inline-flex items-center gap-2 px-3 py-1 text-sm font-medium transition ${
                activeTab === 'ai'
                  ? 'text-orange-600 dark:text-orange-400'
                  : 'text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200'
              }`}
            >
              <Sparkles className="h-4 w-4" />
              <span>Optional BYOK AI</span>
              {agentFormDirty && (
                <span
                  title="Unsaved AI agent changes"
                  className="h-2 w-2 rounded-full bg-amber-400"
                />
              )}
            </button>
            </nav>
            <div className="h-px w-full bg-slate-200 dark:bg-slate-700/80" />
          </div>
        </div>
      </header>

      {/* Main Container */}
      <main className="mx-auto max-w-4xl px-6 py-8 pb-28">
        {loadError && (
          <div className="mb-6 flex items-center gap-2.5 rounded-xl bg-rose-500/10 p-4 text-sm text-rose-700 dark:text-rose-200">
            <AlertCircle className="h-5 w-5 shrink-0 text-rose-500 dark:text-rose-400" />
            <span>{loadError}</span>
          </div>
        )}

        {loading ? (
          <div className="flex flex-col items-center justify-center gap-3 py-24 text-slate-500 dark:text-slate-400">
            <Loader2 className="h-7 w-7 animate-spin text-slate-500 dark:text-slate-400" />
            <p className="text-sm">Loading your CVMatch configuration...</p>
          </div>
        ) : (
          <>
            {/* TAB 1: MY RESUME & SKILLS */}
            {activeTab === 'resume' && (
              <div className="space-y-6">
                {/* Saved Resumes Library Card */}
                {resumes.length > 0 && (
                  <section className="rounded-2xl bg-white p-6 dark:bg-slate-900">
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <div>
                        <div className="flex items-center gap-2">
                          <FileText className="h-5 w-5 text-slate-500 dark:text-slate-400" />
                          <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                            Saved Resumes
                          </h2>
                          <span className="rounded-full bg-slate-200 px-2 py-0.5 text-[11px] font-medium text-slate-700 dark:bg-slate-800 dark:text-slate-300">
                            {resumes.length}
                          </span>
                        </div>
                        <p className="mt-1 text-xs text-slate-600 dark:text-slate-400">
                          Save tailored CVs for different roles (e.g. Frontend, Backend, GenAI) and
                          switch in 1 click.
                        </p>
                      </div>

                      {resumeEditorMode !== 'create' && (
                        <button
                          type="button"
                          onClick={handleOpenCreateResume}
                          className="inline-flex items-center gap-1.5 rounded-xl bg-orange-600 px-3.5 py-2 text-xs font-semibold text-white transition hover:bg-orange-500 dark:bg-orange-500 dark:hover:bg-orange-400"
                        >
                          <Plus className="h-3.5 w-3.5" />
                          <span>New Resume</span>
                        </button>
                      )}
                    </div>

                    <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2">
                      {resumes.map((cv) => {
                        const isActive = activeResumeId === cv.id;
                        const isConfirmingDelete = confirmDeleteResumeId === cv.id;
                        const isSwitching = switchingResumeId === cv.id;
                        const cvSkills = getAllResumeSkills(cv);

                        return (
                          <div
                            key={cv.id}
                            role="button"
                            tabIndex={0}
                            onClick={() => void handleSelectActiveResume(cv.id)}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter' || e.key === ' ') {
                                e.preventDefault();
                                void handleSelectActiveResume(cv.id);
                              }
                            }}
                            aria-pressed={isActive}
                            className={`flex cursor-pointer flex-col justify-between gap-3 rounded-xl p-4 text-left transition ${
                              isActive
                                ? 'bg-slate-50 ring-2 ring-orange-500 dark:bg-slate-800/70 dark:ring-orange-400'
                                : 'bg-slate-50 hover:bg-slate-100/80 dark:bg-slate-800/55 dark:hover:bg-slate-800/85'
                            }`}
                          >
                            <div className="flex items-start justify-between gap-2">
                              <div className="min-w-0">
                                <div className="flex flex-wrap items-center gap-1.5">
                                  <p className="truncate text-sm font-semibold text-slate-900 dark:text-slate-100">
                                    {cv.name}
                                  </p>
                                  {isSwitching && (
                                    <Loader2 className="h-3.5 w-3.5 animate-spin text-slate-500 dark:text-slate-400" />
                                  )}
                                </div>
                                <p className="mt-1 text-xs text-slate-600 dark:text-slate-400">
                                  {cvSkills.length} skill{cvSkills.length === 1 ? '' : 's'}
                                  {cv.fileName ? ` • ${cv.fileName}` : ''}
                                </p>
                              </div>

                              <div
                                className="flex shrink-0 items-center gap-1"
                                onClick={(e) => e.stopPropagation()}
                              >
                                <button
                                  type="button"
                                  onClick={() => handleStartEditResume(cv)}
                                  aria-label={`Edit ${cv.name}`}
                                  title="Edit resume"
                                  className="rounded-lg p-1.5 text-slate-500 transition hover:bg-slate-200/70 hover:text-slate-900 dark:text-slate-400 dark:hover:bg-slate-700/80 dark:hover:text-white"
                                >
                                  <Pencil className="h-3.5 w-3.5" />
                                </button>

                                <button
                                  type="button"
                                  onClick={() => void handleDeleteResume(cv)}
                                  aria-label={`Delete ${cv.name}`}
                                  title={
                                    isConfirmingDelete
                                      ? 'Click again to confirm delete'
                                      : 'Delete resume'
                                  }
                                  className={`rounded-lg px-2 py-1.5 text-[11px] font-medium transition ${
                                    isConfirmingDelete
                                      ? 'bg-rose-500/20 text-rose-600 dark:text-rose-300'
                                      : 'text-slate-500 hover:bg-rose-500/15 hover:text-rose-600 dark:text-slate-400 dark:hover:bg-rose-500/20 dark:hover:text-rose-300'
                                  }`}
                                >
                                  {isConfirmingDelete ? (
                                    <span>Confirm?</span>
                                  ) : (
                                    <Trash2 className="h-3.5 w-3.5" />
                                  )}
                                </button>
                              </div>
                            </div>

                            {cvSkills.length > 0 && (
                              <div className="flex flex-wrap gap-1 pt-1">
                                {cvSkills.slice(0, 4).map((skill) => (
                                  <span
                                    key={skill}
                                    className="rounded-md bg-slate-200/70 px-1.5 py-0.5 text-[10px] font-medium text-slate-700 dark:bg-slate-900/75 dark:text-slate-300"
                                  >
                                    {skill}
                                  </span>
                                ))}
                                {cvSkills.length > 4 && (
                                  <span className="px-1 text-[10px] text-slate-500 dark:text-slate-400">
                                    +{cvSkills.length - 4}
                                  </span>
                                )}
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  </section>
                )}

                {/* Add / Edit Resume Editor */}
                {showResumeEditor && (
                  <>
                    {/* Resume Name Header Card */}
                    <section
                      ref={resumeEditorRef}
                      className="rounded-2xl bg-white p-6 dark:bg-slate-900"
                    >
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div>
                          <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                            {resumeDraft.id
                              ? `Edit Resume: ${resumeDraft.name || 'Unnamed'}`
                              : resumes.length === 0
                                ? 'Create Your First Resume'
                                : 'Add New Resume'}
                          </h2>
                          {resumes.length === 0 && (
                            <p className="mt-1 text-xs text-slate-600 dark:text-slate-400">
                              Upload a PDF or paste your CV below. Once saved, you can store multiple
                              tailored CVs and switch in 1 click.
                            </p>
                          )}
                        </div>
                        {resumes.length > 0 && (
                          <button
                            type="button"
                            onClick={handleCancelResumeEditor}
                            className="rounded-lg bg-slate-100 px-3 py-1.5 text-xs font-medium text-slate-700 transition hover:bg-slate-200/70 dark:bg-slate-800 dark:text-slate-300 dark:hover:bg-slate-700"
                          >
                            Cancel
                          </button>
                        )}
                      </div>

                      <div className="mt-4">
                        <label
                          htmlFor="resume-name-input"
                          className="mb-2 block text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400"
                        >
                          Resume Name
                        </label>
                        <input
                          id="resume-name-input"
                          type="text"
                          value={resumeDraft.name}
                          onChange={(e) => {
                            setResumeDraft((prev) => ({
                              ...prev,
                              name: e.target.value.slice(0, MAX_PROFILE_NAME_CHARS),
                            }));
                            setResumeSaveError(null);
                          }}
                          placeholder="e.g. Frontend React CV, Backend Node.js, GenAI Engineer"
                          className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 focus:border-slate-400 focus:outline-none focus:ring-1 focus:ring-slate-400/40 dark:focus:border-slate-600 dark:focus:ring-slate-600/40 dark:border-slate-800 dark:bg-slate-950 dark:text-slate-100 dark:placeholder:text-slate-600"
                        />
                      </div>
                    </section>

                    {/* PDF Upload Card */}
                    <section className="rounded-2xl bg-white p-6 dark:bg-slate-900">
                      <div className="flex flex-wrap items-start justify-between gap-3">
                        <div>
                          <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                            Upload PDF Resume
                          </h2>
                          <p className="mt-1 text-xs text-slate-600 dark:text-slate-400">
                            Extracted completely client-side in your browser using PDF.js. Nothing is
                            uploaded to any external server.
                          </p>
                        </div>
                        {resumeDraft.fileName && (
                          <span className="inline-flex items-center gap-1.5 rounded-lg bg-slate-100 px-2.5 py-1 text-xs font-medium text-slate-700 dark:bg-slate-800 dark:text-slate-300">
                            <FileText className="h-3.5 w-3.5" />
                            <span>{resumeDraft.fileName}</span>
                          </span>
                        )}
                      </div>

                      <div
                        onDragOver={handleDragOver}
                        onDragLeave={handleDragLeave}
                        onDrop={handleDrop}
                        onClick={() => fileInputRef.current?.click()}
                        role="button"
                        aria-label="Upload PDF resume"
                        tabIndex={0}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault();
                            fileInputRef.current?.click();
                          }
                        }}
                        className={`mt-4 flex cursor-pointer flex-col items-center justify-center rounded-xl border-2 border-dashed px-6 py-8 text-center transition ${
                          isDragging
                            ? 'border-orange-500 bg-slate-50 dark:bg-slate-950/60'
                            : 'border-slate-300 bg-slate-50 hover:border-slate-400 hover:bg-slate-100/70 dark:border-slate-700 dark:bg-slate-950/60 dark:hover:border-slate-600 dark:hover:bg-slate-950'
                        }`}
                      >
                        <input
                          ref={fileInputRef}
                          type="file"
                          accept=".pdf,application/pdf"
                          onChange={handleFileInputChange}
                          className="hidden"
                        />
                        {parsingPdf ? (
                          <>
                            <Loader2 className="h-8 w-8 animate-spin text-slate-500 dark:text-slate-400" />
                            <p className="mt-3 text-sm font-medium text-slate-800 dark:text-slate-200">
                              Parsing PDF and extracting skills...
                            </p>
                          </>
                        ) : (
                          <>
                            <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-slate-200/80 text-orange-600 dark:bg-slate-800 dark:text-orange-400">
                              <Upload className="h-5 w-5" />
                            </div>
                            <p className="mt-3 text-sm font-medium text-slate-800 dark:text-slate-200">
                              Drag &amp; drop your PDF resume here, or{' '}
                              <span className="text-orange-600 underline underline-offset-2 dark:text-orange-400">
                                browse files
                              </span>
                            </p>
                            <p className="mt-1 text-xs text-slate-500">Supports .pdf documents</p>
                          </>
                        )}
                      </div>

                      {pdfError && (
                        <div className="mt-3 flex items-start gap-2 rounded-xl bg-rose-500/10 p-3 text-xs text-rose-700 dark:text-rose-200">
                          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-500 dark:text-rose-400" />
                          <span>{pdfError}</span>
                        </div>
                      )}

                      {extractNotice && (
                        <div className="mt-3 flex items-start gap-2 rounded-xl bg-emerald-500/10 p-3 text-xs text-emerald-800 dark:text-emerald-200">
                          <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600 dark:text-emerald-400" />
                          <span>{extractNotice}</span>
                        </div>
                      )}
                    </section>

                    {/* Raw Text Editor Card */}
                    <section className="rounded-2xl bg-white p-6 dark:bg-slate-900">
                      <div className="flex flex-wrap items-center justify-between gap-3">
                        <div>
                          <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                            Resume Text
                          </h2>
                          <p className="mt-1 text-xs text-slate-600 dark:text-slate-400">
                            Paste or edit your CV text directly, then re-extract recognized skills.
                          </p>
                        </div>

                        <button
                          type="button"
                          onClick={handleReextractSkills}
                          disabled={!resumeDraft.rawText.trim()}
                          className="inline-flex items-center gap-1.5 rounded-xl bg-slate-100 px-3 py-2 text-xs font-medium text-slate-700 transition hover:bg-slate-200/70 disabled:cursor-not-allowed disabled:opacity-50 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
                        >
                          <RefreshCw className="h-3.5 w-3.5" />
                          <span>Re-extract Skills from Text</span>
                        </button>
                      </div>

                      <textarea
                        value={resumeDraft.rawText}
                        onChange={(e) => handleRawTextChange(e.target.value)}
                        rows={8}
                        placeholder="Paste your resume summary, experience, and technical skills here..."
                        className="mt-4 w-full rounded-xl border border-slate-200 bg-slate-50 p-3.5 font-mono text-xs leading-relaxed text-slate-900 placeholder:text-slate-400 focus:border-slate-400 focus:outline-none focus:ring-1 focus:ring-slate-400/40 dark:focus:border-slate-600 dark:focus:ring-slate-600/40 dark:border-slate-800 dark:bg-slate-950 dark:text-slate-200 dark:placeholder:text-slate-600"
                      />

                      <div className="mt-2 flex items-center justify-between text-[11px] text-slate-500">
                        <span>{resumeDraft.rawText.length.toLocaleString()} characters</span>
                        {(resumeDraft.rawText.length > 0 || draftSkillsCount > 0) && (
                          <div className="flex items-center gap-2">
                            {confirmClearResume && (
                              <button
                                type="button"
                                onClick={() => setConfirmClearResume(false)}
                                className="text-slate-500 transition hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200"
                              >
                                Cancel
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={handleClearResume}
                              className={`inline-flex items-center gap-1 transition ${
                                confirmClearResume
                                  ? 'font-semibold text-rose-500 hover:text-rose-400 dark:text-rose-400 dark:hover:text-rose-300'
                                  : 'text-slate-500 hover:text-rose-500 dark:text-slate-400 dark:hover:text-rose-400'
                              }`}
                            >
                              <Trash2 className="h-3 w-3" />
                              <span>{confirmClearResume ? 'Confirm Clear?' : 'Clear Content'}</span>
                            </button>
                          </div>
                        )}
                      </div>
                    </section>

                    {/* Skills Chip Editor Card */}
                    <section className="rounded-2xl bg-white p-6 dark:bg-slate-900">
                      <div className="flex flex-wrap items-center justify-between gap-3">
                        <div>
                          <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                            Resume Skills ({draftSkillsCount})
                          </h2>
                          <p className="mt-1 text-xs text-slate-600 dark:text-slate-400">
                            Remove false positives or add custom technologies, frameworks, or domain
                            terms.
                          </p>
                        </div>
                      </div>

                      {/* Add Custom Skill Input */}
                      <div className="mt-4 flex gap-2">
                        <input
                          type="text"
                          value={customSkillInput}
                          onChange={(e) => setCustomSkillInput(e.target.value)}
                          onKeyDown={handleCustomSkillKeyDown}
                          placeholder="Add custom skill (e.g. GraphQL, Terraform, Next.js) and press Enter"
                          className="flex-1 rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2 text-sm text-slate-900 placeholder:text-slate-400 focus:border-slate-400 focus:outline-none focus:ring-1 focus:ring-slate-400/40 dark:focus:border-slate-600 dark:focus:ring-slate-600/40 dark:border-slate-800 dark:bg-slate-950 dark:text-slate-100 dark:placeholder:text-slate-600"
                        />
                        <button
                          type="button"
                          onClick={handleAddCustomSkill}
                          disabled={!customSkillInput.trim()}
                          className="inline-flex items-center gap-1.5 rounded-xl bg-slate-100 px-4 py-2 text-sm font-medium text-slate-800 transition hover:bg-slate-200/70 disabled:cursor-not-allowed disabled:opacity-50 dark:bg-slate-800 dark:text-slate-100 dark:hover:bg-slate-700"
                        >
                          <Plus className="h-4 w-4" />
                          <span>Add</span>
                        </button>
                      </div>

                      {/* Chips List */}
                      <div className="mt-5 space-y-4">
                        <div>
                          <p className="mb-2 text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                            Extracted Skills ({resumeDraft.skills.length})
                          </p>
                          {resumeDraft.skills.length === 0 ? (
                            <p className="text-xs text-slate-500">
                              No extracted skills yet. Upload a PDF or paste text above.
                            </p>
                          ) : (
                            <div className="flex flex-wrap gap-2">
                              {resumeDraft.skills.map((skill) => (
                                <span
                                  key={`extracted-${skill}`}
                                  className="inline-flex items-center gap-1.5 rounded-lg bg-slate-100 px-2.5 py-1 text-xs font-medium text-slate-700 dark:bg-slate-800 dark:text-slate-200"
                                >
                                  <span>{skill}</span>
                                  <button
                                    type="button"
                                    onClick={() => handleRemoveSkill(skill, 'skills')}
                                    aria-label={`Remove ${skill}`}
                                    className="rounded p-0.5 text-slate-500 transition hover:bg-slate-200 hover:text-slate-900 dark:text-slate-400 dark:hover:bg-slate-700 dark:hover:text-white"
                                  >
                                    <X className="h-3 w-3" />
                                  </button>
                                </span>
                              ))}
                            </div>
                          )}
                        </div>

                        <div>
                          <p className="mb-2 text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                            Custom Added Skills ({resumeDraft.customSkills.length})
                          </p>
                          {resumeDraft.customSkills.length === 0 ? (
                            <p className="text-xs text-slate-500">
                              No custom skills added yet.
                            </p>
                          ) : (
                            <div className="flex flex-wrap gap-2">
                              {resumeDraft.customSkills.map((skill) => (
                                <span
                                  key={`custom-${skill}`}
                                  className="inline-flex items-center gap-1.5 rounded-lg bg-slate-100 px-2.5 py-1 text-xs font-medium text-slate-700 dark:bg-slate-800 dark:text-slate-200"
                                >
                                  <span>{skill}</span>
                                  <button
                                    type="button"
                                    onClick={() => handleRemoveSkill(skill, 'customSkills')}
                                    aria-label={`Remove ${skill}`}
                                    className="rounded p-0.5 text-slate-500 transition hover:bg-slate-200 hover:text-slate-900 dark:text-slate-400 dark:hover:bg-slate-700 dark:hover:text-white"
                                  >
                                    <X className="h-3 w-3" />
                                  </button>
                                </span>
                              ))}
                            </div>
                          )}
                        </div>
                      </div>
                    </section>
                  </>
                )}
              </div>
            )}

            {/* TAB 2: HIGHLIGHTING & BEHAVIOR */}
            {activeTab === 'highlighting' && (
              <div className="space-y-6">
                <section className="rounded-2xl bg-white p-6 dark:bg-slate-900">
                  <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                    Appearance &amp; Color Theme
                  </h2>
                  <p className="mt-1 text-xs text-slate-600 dark:text-slate-400">
                    Applies across CVMatch Settings, Popup, and the floating job page widget.
                  </p>

                  <div className="mt-4 grid grid-cols-1 gap-2.5 sm:grid-cols-3">
                    {THEME_OPTIONS.map(({ id, label, description, Icon }) => {
                      const selected = settings.theme === id;
                      return (
                        <button
                          key={id}
                          type="button"
                          onClick={() => void handleThemeChange(id)}
                          aria-pressed={selected}
                          className={`flex items-start gap-3 rounded-xl p-3.5 text-left transition ${
                            selected
                              ? 'bg-slate-50 ring-2 ring-orange-500 dark:bg-slate-800/70 dark:ring-orange-400'
                              : 'bg-slate-50 hover:bg-slate-100/80 dark:bg-slate-800/55 dark:hover:bg-slate-800/85'
                          }`}
                        >
                          <div
                            className={`mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg ${
                              selected
                                ? 'bg-slate-200 text-slate-900 dark:bg-slate-900/75 dark:text-slate-100'
                                : 'bg-slate-200 text-slate-600 dark:bg-slate-900/75 dark:text-slate-300'
                            }`}
                          >
                            <Icon className="h-4 w-4" />
                          </div>
                          <div>
                            <p className="text-sm font-medium text-slate-900 dark:text-slate-100">
                              {label}
                            </p>
                            <p className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400">
                              {description}
                            </p>
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </section>

                <section className="rounded-2xl bg-white p-6 dark:bg-slate-900">
                  <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                    Page Highlighting &amp; Detection Behavior
                  </h2>
                  <p className="mt-1 text-xs text-slate-600 dark:text-slate-400">
                    Control how CVMatch highlights skill matches and gaps directly inside job
                    postings.
                  </p>

                  <div className="mt-5 space-y-3">
                    <ToggleRow
                      title="Enable Inline Skill Highlights"
                      description="Highlight matched CV skills in emerald and missing skill gaps in rose/amber directly inside the job description."
                      checked={settings.highlight.enabled}
                      onToggle={() =>
                        updateHighlightSetting('enabled', !settings.highlight.enabled)
                      }
                    />

                    <ToggleRow
                      title="Auto-Analyze LinkedIn Jobs"
                      description="Automatically scan and score job postings as you browse LinkedIn Jobs search results and listings."
                      checked={settings.highlight.autoAnalyzeLinkedIn}
                      onToggle={() =>
                        updateHighlightSetting(
                          'autoAnalyzeLinkedIn',
                          !settings.highlight.autoAnalyzeLinkedIn,
                        )
                      }
                    />

                    <ToggleRow
                      title="Show Floating Match Widget"
                      description="Display a compact floating match score badge on analyzed job pages for quick at-a-glance review."
                      checked={settings.highlight.showFloatingWidget}
                      onToggle={() =>
                        updateHighlightSetting(
                          'showFloatingWidget',
                          !settings.highlight.showFloatingWidget,
                        )
                      }
                    />
                  </div>
                </section>
              </div>
            )}

            {/* TAB 3: OPTIONAL BYOK AI ANALYSIS */}
            {activeTab === 'ai' && (
              <div className="space-y-6">
                {/* Privacy Banner */}
                <div className="flex items-start gap-3 rounded-2xl bg-slate-100 p-4 dark:bg-slate-900">
                  <ShieldCheck className="mt-0.5 h-5 w-5 shrink-0 text-slate-600 dark:text-slate-400" />
                  <div className="text-xs leading-relaxed text-slate-600 dark:text-slate-400">
                    <p className="font-semibold text-slate-900 dark:text-slate-100">
                      Bring Your Own Key (BYOK) — Strictly Local Storage
                    </p>
                    <p className="mt-1">
                      Your API key is stored solely in{' '}
                      <code className="font-semibold text-slate-900 dark:text-slate-100">
                        chrome.storage.local
                      </code>{' '}
                      on your device and is only sent directly to your chosen provider when you
                      click &ldquo;Run AI Deep Analysis&rdquo;.
                    </p>
                  </div>
                </div>

                {/* Saved AI Agents Area (1-Click Switcher + Edit + Delete) */}
                {settings.aiAgents.length > 0 && (
                  <section className="rounded-2xl bg-white p-6 dark:bg-slate-900">
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <div>
                        <div className="flex items-center gap-2">
                          <Cpu className="h-5 w-5 text-slate-500 dark:text-slate-400" />
                          <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                            Saved AI Agents
                          </h2>
                          <span className="rounded-full bg-slate-200 px-2 py-0.5 text-[11px] font-medium text-slate-700 dark:bg-slate-800 dark:text-slate-300">
                            {settings.aiAgents.length}
                          </span>
                        </div>
                        <p className="mt-1 text-xs text-slate-600 dark:text-slate-400">
                          Click any agent to switch in 1 click. Edit names, models, or API keys
                          anytime.
                        </p>
                      </div>

                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => void handleSelectActiveAgent(null)}
                          disabled={switchingAgentId !== null}
                          className={`inline-flex items-center gap-1.5 rounded-xl px-3 py-2 text-xs font-medium transition ${
                            settings.activeAgentId === null
                              ? 'bg-slate-100 text-slate-900 ring-1 ring-orange-500 dark:bg-slate-800/80 dark:text-slate-100 dark:ring-orange-400'
                              : 'bg-slate-100 text-slate-700 hover:bg-slate-200/70 dark:bg-slate-800 dark:text-slate-300 dark:hover:bg-slate-700'
                          }`}
                        >
                          <span>Local Only</span>
                        </button>

                        {editorMode !== 'create' && (
                          <button
                            type="button"
                            onClick={handleOpenCreateAgent}
                            className="inline-flex items-center gap-1.5 rounded-xl bg-orange-600 px-3.5 py-2 text-xs font-semibold text-white transition hover:bg-orange-500 dark:bg-orange-500 dark:hover:bg-orange-400"
                          >
                            <Plus className="h-3.5 w-3.5" />
                            <span>Add Agent</span>
                          </button>
                        )}
                      </div>
                    </div>

                    <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2">
                      {settings.aiAgents.map((agent) => {
                        const isActive = settings.activeAgentId === agent.id;
                        const isConfirmingDelete = confirmDeleteAgentId === agent.id;
                        const isSwitching = switchingAgentId === agent.id;

                        return (
                          <div
                            key={agent.id}
                            role="button"
                            tabIndex={0}
                            onClick={() => void handleSelectActiveAgent(agent.id)}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter' || e.key === ' ') {
                                e.preventDefault();
                                void handleSelectActiveAgent(agent.id);
                              }
                            }}
                            aria-pressed={isActive}
                            className={`group flex cursor-pointer flex-col justify-between gap-3 rounded-xl p-4 text-left transition ${
                              isActive
                                ? 'bg-slate-50 ring-2 ring-orange-500 dark:bg-slate-800/70 dark:ring-orange-400'
                                : 'bg-slate-50 hover:bg-slate-100/80 dark:bg-slate-800/55 dark:hover:bg-slate-800/85'
                            }`}
                          >
                            <div className="flex items-start justify-between gap-2">
                              <div className="min-w-0">
                                <div className="flex flex-wrap items-center gap-1.5">
                                  <p className="truncate text-sm font-semibold text-slate-900 dark:text-slate-100">
                                    {agent.name}
                                  </p>
                                  {isSwitching && (
                                    <Loader2 className="h-3.5 w-3.5 animate-spin text-slate-500 dark:text-slate-400" />
                                  )}
                                </div>
                                <p className="mt-1 text-xs text-slate-600 dark:text-slate-400">
                                  {agent.provider === 'gemini' ? 'Google Gemini' : 'OpenAI'} •{' '}
                                  <span className="font-mono text-[11px]">{agent.model}</span>
                                </p>
                              </div>

                              <div
                                className="flex shrink-0 items-center gap-1"
                                onClick={(e) => e.stopPropagation()}
                              >
                                <button
                                  type="button"
                                  onClick={() => handleStartEditAgent(agent)}
                                  aria-label={`Edit ${agent.name}`}
                                  title="Edit agent"
                                  className="rounded-lg p-1.5 text-slate-500 transition hover:bg-slate-200/70 hover:text-slate-900 dark:text-slate-400 dark:hover:bg-slate-700/80 dark:hover:text-white"
                                >
                                  <Pencil className="h-3.5 w-3.5" />
                                </button>

                                <button
                                  type="button"
                                  onClick={() => void handleDeleteAgent(agent)}
                                  aria-label={`Delete ${agent.name}`}
                                  title={isConfirmingDelete ? 'Click again to confirm delete' : 'Delete agent'}
                                  className={`rounded-lg px-2 py-1.5 text-[11px] font-medium transition ${
                                    isConfirmingDelete
                                      ? 'bg-rose-500/20 text-rose-600 dark:text-rose-300'
                                      : 'text-slate-500 hover:bg-rose-500/15 hover:text-rose-600 dark:text-slate-400 dark:hover:bg-rose-500/20 dark:hover:text-rose-300'
                                  }`}
                                >
                                  {isConfirmingDelete ? (
                                    <span>Confirm?</span>
                                  ) : (
                                    <Trash2 className="h-3.5 w-3.5" />
                                  )}
                                </button>
                              </div>
                            </div>

                            <div className="flex items-center justify-between pt-1 text-[11px] text-slate-500 dark:text-slate-400">
                              <span className="font-mono">{maskApiKey(agent.apiKey)}</span>
                              <span className="text-[10px]">
                                {isActive ? 'Used for AI Deep Check' : 'Click to activate'}
                              </span>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </section>
                )}

                {/* Add / Edit AI Agent Card */}
                {showAgentEditor && (
                  <section
                    ref={agentEditorRef}
                    className="rounded-2xl bg-white p-6 dark:bg-slate-900"
                  >
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div>
                        <div className="flex items-center gap-2">
                          <Sparkles className="h-5 w-5 text-slate-500 dark:text-slate-400" />
                          <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                            {agentDraft.id
                              ? `Edit AI Agent: ${agentDraft.name || 'Unnamed'}`
                              : settings.aiAgents.length === 0
                                ? 'Add Your First AI Agent'
                                : 'Add New AI Agent'}
                          </h2>
                        </div>
                        {settings.aiAgents.length === 0 && (
                          <p className="mt-1 text-xs text-slate-600 dark:text-slate-400">
                            Configure your first Gemini or OpenAI agent below. Once saved, you can
                            store multiple agents and switch in 1 click.
                          </p>
                        )}
                      </div>

                      {settings.aiAgents.length > 0 && (
                        <button
                          type="button"
                          onClick={handleCancelAgentEditor}
                          className="rounded-lg bg-slate-100 px-3 py-1.5 text-xs font-medium text-slate-700 transition hover:bg-slate-200/70 dark:bg-slate-800 dark:text-slate-300 dark:hover:bg-slate-700"
                        >
                          Cancel
                        </button>
                      )}
                    </div>

                    <div className="mt-5 space-y-5">
                      {/* Friendly Name Input */}
                      <div>
                        <label
                          htmlFor="agent-name-input"
                          className="mb-2 block text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400"
                        >
                          Agent Name
                        </label>
                        <input
                          id="agent-name-input"
                          type="text"
                          value={agentDraft.name}
                          onChange={(e) => updateAgentDraftField('name', e.target.value)}
                          placeholder="e.g. Fast Gemini, Work GPT-6, Personal Key"
                          className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 focus:border-slate-400 focus:outline-none focus:ring-1 focus:ring-slate-400/40 dark:focus:border-slate-600 dark:focus:ring-slate-600/40 dark:border-slate-800 dark:bg-slate-950 dark:text-slate-100 dark:placeholder:text-slate-600"
                        />
                      </div>

                      {/* Provider Selector */}
                      <div>
                        <label className="mb-2 block text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                          Provider
                        </label>
                        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                          {(
                            [
                              {
                                id: 'gemini',
                                label: 'Google Gemini',
                                sub: 'Gemini 4 Hydrogen / Neon / Carbon',
                              },
                              {
                                id: 'openai',
                                label: 'OpenAI',
                                sub: 'GPT-6.2 Sol / Astra / Luna',
                              },
                            ] as const
                          ).map((option) => {
                            const selected = agentDraft.provider === option.id;
                            return (
                              <button
                                key={option.id}
                                type="button"
                                onClick={() => handleAgentDraftProviderChange(option.id)}
                                className={`rounded-xl p-3.5 text-left transition ${
                                  selected
                                    ? 'bg-slate-50 ring-2 ring-orange-500 dark:bg-slate-800/70 dark:ring-orange-400'
                                    : 'bg-slate-50 hover:bg-slate-100/80 dark:bg-slate-800/55 dark:hover:bg-slate-800/85'
                                }`}
                              >
                                <p className="text-sm font-medium text-slate-900 dark:text-slate-100">
                                  {option.label}
                                </p>
                                <p className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400">
                                  {option.sub}
                                </p>
                              </button>
                            );
                          })}
                        </div>
                      </div>

                      {/* Model Input + Presets */}
                      <div>
                        <label
                          htmlFor="ai-model-input"
                          className="mb-2 block text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400"
                        >
                          Model
                        </label>
                        <div className="mb-2.5 flex flex-wrap gap-2">
                          {activeProviderPresets.map((preset) => {
                            const active = agentDraft.model === preset;
                            return (
                              <button
                                key={preset}
                                type="button"
                                onClick={() => updateAgentDraftField('model', preset)}
                                className={`rounded-lg px-3 py-1 text-xs font-medium transition ${
                                  active
                                    ? 'bg-slate-100 text-slate-900 ring-1 ring-orange-500 dark:bg-slate-800/80 dark:text-slate-100 dark:ring-orange-400'
                                    : 'bg-slate-100 text-slate-700 hover:bg-slate-200/70 dark:bg-slate-800/80 dark:text-slate-300 dark:hover:bg-slate-700'
                                }`}
                              >
                                {preset}
                              </button>
                            );
                          })}
                        </div>
                        <input
                          id="ai-model-input"
                          type="text"
                          value={agentDraft.model}
                          onChange={(e) => updateAgentDraftField('model', e.target.value)}
                          placeholder={DEFAULT_MODEL_FOR_PROVIDER[agentDraft.provider]}
                          className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 focus:border-slate-400 focus:outline-none focus:ring-1 focus:ring-slate-400/40 dark:focus:border-slate-600 dark:focus:ring-slate-600/40 dark:border-slate-800 dark:bg-slate-950 dark:text-slate-100 dark:placeholder:text-slate-600"
                        />
                      </div>

                      {/* API Key Input + Test Connection */}
                      <div>
                        <label
                          htmlFor="ai-apikey-input"
                          className="mb-2 block text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400"
                        >
                          API Key
                        </label>
                        <div className="flex flex-col gap-2.5 sm:flex-row">
                          <div className="relative flex-1">
                            <input
                              id="ai-apikey-input"
                              type={showApiKey ? 'text' : 'password'}
                              value={agentDraft.apiKey}
                              onChange={(e) => updateAgentDraftField('apiKey', e.target.value)}
                              autoComplete="off"
                              autoCapitalize="none"
                              autoCorrect="off"
                              data-lpignore="true"
                              data-1p-ignore="true"
                              spellCheck={false}
                              placeholder={
                                agentDraft.provider === 'gemini' ? 'AIza...' : 'sk-...'
                              }
                              className="w-full rounded-xl border border-slate-200 bg-slate-50 py-2.5 pl-3.5 pr-11 font-mono text-sm text-slate-900 placeholder:text-slate-400 focus:border-slate-400 focus:outline-none focus:ring-1 focus:ring-slate-400/40 dark:focus:border-slate-600 dark:focus:ring-slate-600/40 dark:border-slate-800 dark:bg-slate-950 dark:text-slate-100 dark:placeholder:text-slate-600"
                            />
                            <button
                              type="button"
                              onClick={() => setShowApiKey((prev) => !prev)}
                              aria-label={showApiKey ? 'Hide API key' : 'Show API key'}
                              className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded-lg p-1.5 text-slate-400 transition hover:bg-slate-200 hover:text-slate-700 dark:hover:bg-slate-800 dark:hover:text-slate-200"
                            >
                              {showApiKey ? (
                                <EyeOff className="h-4 w-4" />
                              ) : (
                                <Eye className="h-4 w-4" />
                              )}
                            </button>
                          </div>

                          <button
                            type="button"
                            onClick={() => void handleTestAIConnection()}
                            disabled={testingAI || !agentDraft.apiKey.trim()}
                            className="inline-flex shrink-0 items-center justify-center gap-2 rounded-xl bg-slate-100 px-4 py-2.5 text-sm font-medium text-slate-800 transition hover:bg-slate-200/70 disabled:cursor-not-allowed disabled:opacity-50 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
                          >
                            {testingAI ? (
                              <>
                                <Loader2 className="h-4 w-4 animate-spin" />
                                <span>Testing...</span>
                              </>
                            ) : (
                              <>
                                <Sparkles className="h-4 w-4 text-orange-500 dark:text-orange-400" />
                                <span>Test Connection</span>
                              </>
                            )}
                          </button>
                        </div>
                      </div>

                      {testResult && (
                        <div
                          className={`flex items-start gap-2 rounded-xl p-3 text-xs ${
                            testResult.ok
                              ? 'bg-emerald-500/10 text-emerald-800 dark:text-emerald-200'
                              : 'bg-rose-500/10 text-rose-700 dark:text-rose-200'
                          }`}
                        >
                          {testResult.ok ? (
                            <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600 dark:text-emerald-400" />
                          ) : (
                            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-500 dark:text-rose-400" />
                          )}
                          <span className="min-w-0 break-words [overflow-wrap:anywhere]">
                            {testResult.message}
                          </span>
                        </div>
                      )}
                    </div>
                  </section>
                )}
              </div>
            )}
          </>
        )}
      </main>

      {/* Conditional Floating Save Bar (visible ONLY when dirty or on save error) */}
      {(showFloatingResumeBar || showFloatingSettingsBar || showFloatingAgentBar) && (
        <div
          role="region"
          aria-label="Unsaved changes"
          className="fixed bottom-5 left-1/2 z-50 w-[min(calc(100%-2rem),48rem)] -translate-x-1/2 rounded-2xl bg-white/95 px-5 py-3.5 shadow-xl backdrop-blur dark:bg-slate-900/95"
        >
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div className="text-xs">
              {showFloatingResumeBar ? (
                resumeSaveError ? (
                  <span className="font-medium text-rose-600 dark:text-rose-400">
                    {resumeSaveError}
                  </span>
                ) : (
                  <span className="font-medium text-amber-600 dark:text-amber-400">
                    {resumeDraft.id
                      ? `Unsaved changes for "${resumeDraft.name.trim() || 'resume'}"`
                      : 'Unsaved changes for new resume'}
                  </span>
                )
              ) : showFloatingAgentBar ? (
                agentFormError ? (
                  <span className="font-medium text-rose-600 dark:text-rose-400">
                    {agentFormError}
                  </span>
                ) : isAgentTestFailed ? (
                  <span className="font-medium text-rose-600 dark:text-rose-400">
                    Connection test failed — fix the model or API key and test again before saving
                  </span>
                ) : (
                  <span className="font-medium text-amber-600 dark:text-amber-400">
                    {agentDraft.id
                      ? `Unsaved changes for "${agentDraft.name.trim() || 'agent'}"`
                      : 'Unsaved changes for new AI agent'}
                  </span>
                )
              ) : settingsError ? (
                <span className="font-medium text-rose-600 dark:text-rose-400">
                  {settingsError}
                </span>
              ) : (
                <span className="font-medium text-amber-600 dark:text-amber-400">
                  You have unsaved settings changes
                </span>
              )}
            </div>

            {showFloatingResumeBar ? (
              <div className="flex items-center gap-2">
                {resumes.length > 0 && (
                  <button
                    type="button"
                    onClick={handleCancelResumeEditor}
                    disabled={savingResume}
                    className="rounded-xl bg-slate-100 px-4 py-2 text-sm font-medium text-slate-700 transition hover:bg-slate-200/70 disabled:cursor-not-allowed disabled:opacity-60 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
                  >
                    Cancel
                  </button>
                )}
                <button
                  type="button"
                  onClick={handleResetResumeDraft}
                  disabled={savingResume}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-slate-100 px-4 py-2 text-sm font-medium text-slate-700 transition hover:bg-slate-200/70 disabled:cursor-not-allowed disabled:opacity-60 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
                >
                  <RotateCcw className="h-3.5 w-3.5" />
                  <span>Reset</span>
                </button>
                <button
                  type="button"
                  onClick={() => void handleSaveResume()}
                  disabled={savingResume}
                  className="inline-flex items-center gap-2 rounded-xl bg-orange-600 px-5 py-2 text-sm font-semibold text-white transition hover:bg-orange-500 disabled:cursor-not-allowed disabled:opacity-60 dark:bg-orange-500 dark:hover:bg-orange-400"
                >
                  {savingResume ? (
                    <>
                      <Loader2 className="h-4 w-4 animate-spin" />
                      <span>Saving...</span>
                    </>
                  ) : (
                    <>
                      <CheckCircle2 className="h-4 w-4" />
                      <span>{resumeDraft.id ? 'Update Resume' : 'Save Resume'}</span>
                    </>
                  )}
                </button>
              </div>
            ) : showFloatingAgentBar ? (
              <div className="flex items-center gap-2">
                {settings.aiAgents.length > 0 && (
                  <button
                    type="button"
                    onClick={handleCancelAgentEditor}
                    disabled={savingAgent || testingAI}
                    className="rounded-xl bg-slate-100 px-4 py-2 text-sm font-medium text-slate-700 transition hover:bg-slate-200/70 disabled:cursor-not-allowed disabled:opacity-60 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
                  >
                    Cancel
                  </button>
                )}
                <button
                  type="button"
                  onClick={handleResetAgentDraft}
                  disabled={savingAgent || testingAI}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-slate-100 px-4 py-2 text-sm font-medium text-slate-700 transition hover:bg-slate-200/70 disabled:cursor-not-allowed disabled:opacity-60 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
                >
                  <RotateCcw className="h-3.5 w-3.5" />
                  <span>Reset</span>
                </button>
                <button
                  type="button"
                  onClick={() => void handleSaveAgent()}
                  disabled={
                    savingAgent || testingAI || isAgentTestFailed || !agentDraft.apiKey.trim()
                  }
                  className="inline-flex items-center gap-2 rounded-xl bg-orange-600 px-5 py-2 text-sm font-semibold text-white transition hover:bg-orange-500 disabled:cursor-not-allowed disabled:opacity-60 dark:bg-orange-500 dark:hover:bg-orange-400"
                >
                  {savingAgent ? (
                    <>
                      <Loader2 className="h-4 w-4 animate-spin" />
                      <span>{testResult?.ok === true ? 'Saving...' : 'Verifying & Saving...'}</span>
                    </>
                  ) : (
                    <>
                      <CheckCircle2 className="h-4 w-4" />
                      <span>{agentDraft.id ? 'Update Agent' : 'Save Agent'}</span>
                    </>
                  )}
                </button>
              </div>
            ) : (
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={handleResetSettings}
                  disabled={savingSettings}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-slate-100 px-4 py-2 text-sm font-medium text-slate-700 transition hover:bg-slate-200/70 disabled:cursor-not-allowed disabled:opacity-60 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
                >
                  <RotateCcw className="h-3.5 w-3.5" />
                  <span>Reset</span>
                </button>
                <button
                  type="button"
                  onClick={() => void handleSaveSettings()}
                  disabled={savingSettings}
                  className="inline-flex items-center gap-2 rounded-xl bg-orange-600 px-5 py-2 text-sm font-semibold text-white transition hover:bg-orange-500 disabled:cursor-not-allowed disabled:opacity-60 dark:bg-orange-500 dark:hover:bg-orange-400"
                >
                  {savingSettings ? (
                    <>
                      <Loader2 className="h-4 w-4 animate-spin" />
                      <span>Saving...</span>
                    </>
                  ) : (
                    <>
                      <CheckCircle2 className="h-4 w-4" />
                      <span>Save Settings</span>
                    </>
                  )}
                </button>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Brief Save Confirmation Toast */}
      {savedToast && !showFloatingResumeBar && !showFloatingSettingsBar && !showFloatingAgentBar && (
        <div
          role="status"
          className="fixed bottom-5 right-5 z-50 inline-flex items-center gap-2 rounded-xl bg-white/95 px-4 py-2.5 text-xs font-medium text-emerald-700 shadow-md backdrop-blur dark:bg-slate-900/95 dark:text-emerald-300"
        >
          <Check className="h-4 w-4 text-emerald-500 dark:text-emerald-400" />
          <span>{savedToast}</span>
        </div>
      )}
    </div>
  );
}
