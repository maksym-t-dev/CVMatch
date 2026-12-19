import { describe, expect, it } from 'vitest';
import {
  areHighlightSettingsEqual,
  cloneAgentDraft,
  cloneHighlightSettings,
  cloneResumeDraft,
  isAgentDraftDirty,
  isResumeDraftDirty,
  type AgentDraft,
  type HighlightSettings,
  type ResumeDraft,
} from './dirty-state';

describe('options dirty-state helpers', () => {
  it('clears highlight dirty state when a toggled switch is reverted back to baseline', () => {
    const baseline: HighlightSettings = {
      enabled: true,
      autoAnalyzeLinkedIn: true,
      showFloatingWidget: true,
    };

    const toggled = { ...cloneHighlightSettings(baseline), enabled: false };
    expect(areHighlightSettingsEqual(toggled, baseline)).toBe(false);

    const reverted = { ...toggled, enabled: true };
    expect(areHighlightSettingsEqual(reverted, baseline)).toBe(true);
  });

  it('tracks resume draft dirtiness accurately and resets cleanly on rollback', () => {
    const baseline: ResumeDraft = {
      id: 'cv-1',
      name: 'Frontend CV',
      rawText: 'React, TypeScript',
      fileName: 'cv.pdf',
      skills: ['React', 'TypeScript'],
      customSkills: ['Storybook'],
    };

    const cloned = cloneResumeDraft(baseline);
    expect(isResumeDraftDirty(cloned, baseline)).toBe(false);

    const editedName = { ...cloned, name: 'Senior Frontend CV' };
    expect(isResumeDraftDirty(editedName, baseline)).toBe(true);
    expect(isResumeDraftDirty({ ...editedName, name: 'Frontend CV' }, baseline)).toBe(false);

    const addedSkill = { ...cloned, customSkills: [...cloned.customSkills, 'Vitest'] };
    expect(isResumeDraftDirty(addedSkill, baseline)).toBe(true);
    expect(
      isResumeDraftDirty(
        { ...addedSkill, customSkills: addedSkill.customSkills.filter((s) => s !== 'Vitest') },
        baseline,
      ),
    ).toBe(false);
  });

  it('tracks AI agent draft dirtiness accurately and clears when restored to baseline', () => {
    const baseline: AgentDraft = {
      id: 'agent-1',
      name: 'Fast Gemini',
      provider: 'gemini',
      model: 'gemini-4-hydrogen',
      apiKey: 'AIza-secret',
    };

    const cloned = cloneAgentDraft(baseline);
    expect(isAgentDraftDirty(cloned, baseline)).toBe(false);

    const edited = { ...cloned, model: 'gemini-4-neon' };
    expect(isAgentDraftDirty(edited, baseline)).toBe(true);

    const reverted = { ...edited, model: 'gemini-4-hydrogen' };
    expect(isAgentDraftDirty(reverted, baseline)).toBe(false);
  });
});
