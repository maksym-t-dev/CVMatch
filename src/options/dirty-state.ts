import type { AIProvider, ExtensionSettings, SavedResumeProfile } from '../shared/types.ts';

export type HighlightSettings = ExtensionSettings['highlight'];

export interface ResumeDraft {
  id: string | null;
  name: string;
  rawText: string;
  fileName?: string;
  skills: string[];
  customSkills: string[];
}

export interface AgentDraft {
  id: string | null;
  name: string;
  provider: Exclude<AIProvider, 'none'>;
  model: string;
  apiKey: string;
}

export function cloneHighlightSettings(highlight: HighlightSettings): HighlightSettings {
  return {
    enabled: highlight.enabled,
    autoAnalyzeLinkedIn: highlight.autoAnalyzeLinkedIn,
    showFloatingWidget: highlight.showFloatingWidget,
  };
}

export function areHighlightSettingsEqual(
  a: HighlightSettings,
  b: HighlightSettings,
): boolean {
  return (
    a.enabled === b.enabled &&
    a.autoAnalyzeLinkedIn === b.autoAnalyzeLinkedIn &&
    a.showFloatingWidget === b.showFloatingWidget
  );
}

export function cloneResumeDraft(draft: ResumeDraft): ResumeDraft {
  return {
    id: draft.id,
    name: draft.name,
    rawText: draft.rawText,
    fileName: draft.fileName,
    skills: [...draft.skills],
    customSkills: [...draft.customSkills],
  };
}

export function createResumeDraftFromProfile(profile: SavedResumeProfile): ResumeDraft {
  return {
    id: profile.id,
    name: profile.name,
    rawText: profile.rawText,
    fileName: profile.fileName,
    skills: [...profile.skills],
    customSkills: [...profile.customSkills],
  };
}

function areStringArraysEqual(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

export function isResumeDraftDirty(draft: ResumeDraft, baseline: ResumeDraft): boolean {
  return (
    draft.id !== baseline.id ||
    draft.name !== baseline.name ||
    draft.rawText !== baseline.rawText ||
    (draft.fileName ?? '') !== (baseline.fileName ?? '') ||
    !areStringArraysEqual(draft.skills, baseline.skills) ||
    !areStringArraysEqual(draft.customSkills, baseline.customSkills)
  );
}

export function cloneAgentDraft(draft: AgentDraft): AgentDraft {
  return {
    id: draft.id,
    name: draft.name,
    provider: draft.provider,
    model: draft.model,
    apiKey: draft.apiKey,
  };
}

export function isAgentDraftDirty(draft: AgentDraft, baseline: AgentDraft): boolean {
  return (
    draft.id !== baseline.id ||
    draft.name !== baseline.name ||
    draft.provider !== baseline.provider ||
    draft.model !== baseline.model ||
    draft.apiKey !== baseline.apiKey
  );
}
