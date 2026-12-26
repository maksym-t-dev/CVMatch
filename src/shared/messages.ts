import type {
  AIAnalysisResult,
  AISettings,
  ExtensionSettings,
  HighlightSettings,
  JobContext,
  MatchAnalysisResult,
  ResumeProfile,
  SavedResumeProfile,
  TabAnalysisState,
  ThemeMode,
} from './types';

export type RuntimeRequest =
  | { type: 'GET_STATE'; tabId?: number }
  | { type: 'SAVE_RESUME'; resume: ResumeProfile }
  | { type: 'SAVE_RESUME_LIBRARY'; resumes: SavedResumeProfile[]; activeResumeId: string | null }
  | { type: 'SELECT_RESUME'; resumeId: string }
  | { type: 'SAVE_SETTINGS'; settings: ExtensionSettings }
  | { type: 'SAVE_HIGHLIGHT_SETTINGS'; highlight: HighlightSettings }
  | { type: 'SELECT_AI_AGENT'; agentId: string | null }
  | { type: 'SAVE_THEME'; theme: ThemeMode }
  | { type: 'JOB_DETECTED'; job: JobContext; match: MatchAnalysisResult }
  | { type: 'JOB_CLEARED' }
  | { type: 'REQUEST_PAGE_SCAN'; tabId?: number }
  | { type: 'TOGGLE_HIGHLIGHTS'; enabled: boolean; tabId?: number }
  | { type: 'RUN_AI_ANALYSIS'; job: JobContext; match: MatchAnalysisResult; tabId?: number }
  | { type: 'TEST_AI_CONNECTION'; settings: ExtensionSettings['ai'] }
  | { type: 'OPEN_OPTIONS' };

export type ContentInboundMessage =
  | { type: 'SCAN_NOW' }
  | { type: 'SET_HIGHLIGHTS'; enabled: boolean }
  | { type: 'STATE_UPDATED'; resumeChanged?: boolean };

export type RuntimeResponse<T = unknown> =
  | { ok: true; data: T }
  | { ok: false; error: string };

export interface GetStatePayload {
  resume: ResumeProfile;
  resumes: SavedResumeProfile[];
  activeResumeId: string | null;
  settings: ExtensionSettings;
  tabState: TabAnalysisState | null;
}

export interface SelectResumePayload {
  activeResumeId: string;
  resume: ResumeProfile;
}

export interface RunAIAnalysisPayload {
  aiAnalysis: AIAnalysisResult;
}

export type ScanFailureReason = 'no-content' | 'no-skills';

export interface ScanPagePayload {
  found: boolean;
  injected?: boolean;
  reason?: ScanFailureReason;
}

export interface TestAIConnectionPayload {
  ok: true;
  model: string;
}

export interface SelectAIAgentPayload {
  activeAgentId: string | null;
  ai: AISettings;
}
