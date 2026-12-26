export type SkillCategory =
  | 'frontend'
  | 'backend'
  | 'mobile'
  | 'devops'
  | 'database'
  | 'ai_data'
  | 'testing'
  | 'tools'
  | 'architecture';

export interface SkillDefinition {
  /** Canonical skill identifier (lowercase slug), e.g. "typescript" */
  id: string;
  /** Display label, e.g. "TypeScript" */
  name: string;
  category: SkillCategory;
  /** Lowercase aliases / synonyms (including canonical lowercase name) */
  aliases: string[];
}

export interface ResumeProfile {
  /** Raw text extracted from PDF or pasted by the user */
  rawText: string;
  /** Original uploaded file name if parsed from PDF */
  fileName?: string;
  /** Canonical skill names automatically extracted + manually edited */
  skills: string[];
  /** Custom user-added skills not necessarily in the built-in taxonomy */
  customSkills: string[];
  /** Timestamp of last update (ms) */
  updatedAt: number;
}

export interface SavedResumeProfile extends ResumeProfile {
  id: string;
  /** User-friendly label, e.g. "Frontend React CV", "GenAI Engineer CV" */
  name: string;
}

export interface ResumeLibrary {
  resumes: SavedResumeProfile[];
  activeResumeId: string | null;
}

export type AIProvider = 'none' | 'gemini' | 'openai';

export interface AISettings {
  provider: AIProvider;
  apiKey: string;
  model: string;
  /** True when a non-empty API key is stored locally (used to mask keys for Popup UI). */
  hasApiKey?: boolean;
}

export interface AIAgentProfile {
  id: string;
  /** User-friendly display name, e.g. "Work Gemini" */
  name: string;
  provider: Exclude<AIProvider, 'none'>;
  model: string;
  apiKey: string;
  updatedAt: number;
}

export interface HighlightSettings {
  enabled: boolean;
  autoAnalyzeLinkedIn: boolean;
  showFloatingWidget: boolean;
}

export type ThemeMode = 'system' | 'dark' | 'light';

export interface ExtensionSettings {
  theme: ThemeMode;
  ai: AISettings;
  aiAgents: AIAgentProfile[];
  activeAgentId: string | null;
  highlight: HighlightSettings;
}

export interface JobContext {
  url: string;
  title: string;
  company: string;
  description: string;
  source: 'linkedin' | 'generic';
  extractedAt: number;
}

export interface SkillMatchItem {
  id: string;
  name: string;
  category: SkillCategory;
  /** Distinct surface terms found in the job posting (e.g. ["TS", "TypeScript"]) */
  matchedTerms: string[];
  /** Number of occurrences in the job description */
  occurrences: number;
  /** True if detected in a "nice to have / bonus / preferred" context */
  isPreferredOnly: boolean;
}

export interface TextHighlightSpan {
  term: string;
  skillName: string;
  category: SkillCategory;
  status: 'matched' | 'missing';
  start: number;
  end: number;
}

export interface MatchAnalysisResult {
  /** Overall match percentage (0-100) */
  score: number;
  /** Skills present in both job description and user's CV */
  matchedSkills: SkillMatchItem[];
  /** Skills present in job description but missing from user's CV */
  missingSkills: SkillMatchItem[];
  /** Total unique skills detected in the job description */
  totalJobSkills: number;
  /** All highlight spans sorted by start offset */
  spans: TextHighlightSpan[];
  analyzedAt: number;
}

export interface AIAnalysisResult {
  provider: Exclude<AIProvider, 'none'>;
  model: string;
  fitScore: number;
  summary: string;
  strengths: string[];
  criticalGaps: string[];
  niceToHaveGaps: string[];
  resumeTips: string[];
  analyzedAt: number;
}

export interface TabAnalysisState {
  tabId: number;
  job: JobContext;
  match: MatchAnalysisResult;
  aiAnalysis?: AIAnalysisResult;
  resumeUpdatedAt?: number;
  /** Background-stamped persistence timestamp (ms) used for tamper-resistant cache eviction. */
  storedAt?: number;
}
