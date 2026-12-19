import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_SETTINGS } from '../shared/storage';
import { OVERLAY_HOST_ID, hideOverlay, renderOverlay } from './overlay';

describe('Shadow DOM overlay', () => {
  afterEach(() => {
    hideOverlay();
  });

  it('mounts on documentElement, escapes untrusted HTML, and renders full AI analysis', () => {
    const xssTitle = '<img src=x onerror=alert(1)> Senior Engineer';

    renderOverlay(
      {
        job: {
          url: 'https://www.linkedin.com/jobs/view/1',
          title: xssTitle,
          company: '<script>evil()</script>',
          description: 'TypeScript, React, Docker',
          source: 'linkedin',
          extractedAt: 1000,
        },
        match: {
          score: 67,
          matchedSkills: [
            {
              id: 'typescript',
              name: 'TypeScript',
              category: 'frontend',
              matchedTerms: ['TypeScript'],
              occurrences: 1,
              isPreferredOnly: false,
            },
          ],
          missingSkills: [
            {
              id: 'docker',
              name: 'Docker',
              category: 'devops',
              matchedTerms: ['Docker'],
              occurrences: 1,
              isPreferredOnly: false,
            },
          ],
          totalJobSkills: 2,
          spans: [],
          analyzedAt: 1000,
        },
        resume: {
          rawText: 'TypeScript',
          skills: ['TypeScript'],
          customSkills: [],
          updatedAt: 1000,
        },
        settings: DEFAULT_SETTINGS,
        highlightsActive: true,
        aiAnalysis: {
          provider: 'gemini',
          model: 'gemini-2.5-flash',
          fitScore: 80,
          summary: 'Strong frontend foundation.',
          strengths: ['Deep TypeScript expertise'],
          criticalGaps: ['Docker orchestration'],
          niceToHaveGaps: ['Terraform'],
          resumeTips: ['Mention containerization exposure'],
          analyzedAt: 2000,
        },
      },
      {
        onToggleHighlights: vi.fn(),
        onRunAIAnalysis: vi.fn(),
        onOpenSettings: vi.fn(),
      },
    );

    const host = document.getElementById(OVERLAY_HOST_ID);
    expect(host).not.toBeNull();
    expect(host?.parentElement).toBe(document.documentElement);
    expect(document.body.querySelector(`#${OVERLAY_HOST_ID}`)).toBeNull();

    const shadow = host?.shadowRoot;
    expect(shadow).not.toBeNull();
    expect(shadow?.querySelectorAll('img')).toHaveLength(0);
    expect(shadow?.querySelectorAll('script')).toHaveLength(0);
    expect(shadow?.querySelector('.cvm-job-title')?.textContent).toBe(xssTitle);

    const text = shadow?.textContent ?? '';
    expect(text).toContain('Deep TypeScript expertise');
    expect(text).toContain('Docker orchestration');
    expect(text).toContain('Terraform');
    expect(text).toContain('Mention containerization exposure');

    hideOverlay();
    expect(document.getElementById(OVERLAY_HOST_ID)).toBeNull();
  });

  it('supports dark and light themes without white card borders and invokes onCycleTheme', () => {
    const onCycleTheme = vi.fn();
    const baseState = {
      job: {
        url: 'https://www.linkedin.com/jobs/view/2',
        title: 'Backend Developer',
        company: 'Acme',
        description: 'Node.js, PostgreSQL',
        source: 'linkedin' as const,
        extractedAt: 1000,
      },
      match: {
        score: 70,
        matchedSkills: [],
        missingSkills: [],
        totalJobSkills: 2,
        spans: [],
        analyzedAt: 1000,
      },
      resume: {
        rawText: 'Node.js',
        skills: ['Node.js'],
        customSkills: [],
        updatedAt: 1000,
      },
      highlightsActive: true,
    };

    const callbacks = {
      onToggleHighlights: vi.fn(),
      onRunAIAnalysis: vi.fn(),
      onOpenSettings: vi.fn(),
      onCycleTheme,
    };

    renderOverlay({ ...baseState, settings: { ...DEFAULT_SETTINGS, theme: 'dark' } }, callbacks);
    const shadow = document.getElementById(OVERLAY_HOST_ID)?.shadowRoot;
    const root = shadow?.querySelector('.cvm-root') as HTMLElement | null;
    expect(root?.dataset.theme).toBe('dark');

    const styleText = shadow?.querySelector('style')?.textContent ?? '';
    expect(styleText).toContain('--cvm-card-border: none');
    expect(styleText).toContain('--cvm-header-border: none');
    expect(styleText).toContain('--cvm-accent:');
    expect(styleText).toContain('overflow-wrap: anywhere');
    expect(shadow?.querySelector('.cvm-brand svg.cvm-brand-logo')).not.toBeNull();

    const themeBtn = shadow?.querySelector('button[aria-label="Switch color theme"]') as
      | HTMLButtonElement
      | undefined;
    expect(themeBtn).toBeDefined();
    themeBtn?.click();
    expect(onCycleTheme).toHaveBeenCalledTimes(1);

    renderOverlay({ ...baseState, settings: { ...DEFAULT_SETTINGS, theme: 'light' } }, callbacks);
    const lightRoot = document
      .getElementById(OVERLAY_HOST_ID)
      ?.shadowRoot?.querySelector('.cvm-root') as HTMLElement | null;
    expect(lightRoot?.dataset.theme).toBe('light');
  });

  it('renders a 1-click saved AI agent selector when multiple agents exist and invokes onSelectAgent', () => {
    const onSelectAgent = vi.fn();

    renderOverlay(
      {
        job: {
          url: 'https://www.linkedin.com/jobs/view/3',
          title: 'Fullstack Engineer',
          company: 'Acme',
          description: 'TypeScript, Node.js',
          source: 'linkedin',
          extractedAt: 1000,
        },
        match: {
          score: 100,
          matchedSkills: [],
          missingSkills: [],
          totalJobSkills: 2,
          spans: [],
          analyzedAt: 1000,
        },
        resume: {
          rawText: 'TypeScript',
          skills: ['TypeScript'],
          customSkills: [],
          updatedAt: 1000,
        },
        settings: {
          ...DEFAULT_SETTINGS,
          activeAgentId: 'a1',
          aiAgents: [
            {
              id: 'a1',
              name: 'Fast Gemini',
              provider: 'gemini',
              model: 'gemini-4-hydrogen',
              apiKey: '',
              updatedAt: 100,
            },
            {
              id: 'a2',
              name: 'Deep GPT-6',
              provider: 'openai',
              model: 'gpt-6.2-sol',
              apiKey: '',
              updatedAt: 200,
            },
          ],
        },
        highlightsActive: true,
      },
      {
        onToggleHighlights: vi.fn(),
        onRunAIAnalysis: vi.fn(),
        onOpenSettings: vi.fn(),
        onSelectAgent,
      },
    );

    const shadow = document.getElementById(OVERLAY_HOST_ID)?.shadowRoot;
    const trigger = shadow?.querySelector('button[aria-label="Active AI agent"]') as
      | HTMLButtonElement
      | null;
    expect(trigger).not.toBeNull();
    expect(trigger?.textContent).toBe('Fast Gemini (gemini-4-hydrogen)');
    expect(trigger?.getAttribute('aria-expanded')).toBe('false');

    trigger?.click();
    const listbox = shadow?.querySelector('[role="listbox"][aria-label="Active AI agent"]');
    expect(listbox).not.toBeNull();
    const options = Array.from(
      listbox?.querySelectorAll<HTMLButtonElement>('button[role="option"]') ?? [],
    );
    expect(options).toHaveLength(2);
    expect(options[0].textContent).toBe('Fast Gemini (gemini-4-hydrogen)');
    expect(options[0].getAttribute('aria-selected')).toBe('true');
    expect(options[1].textContent).toBe('Deep GPT-6 (gpt-6.2-sol)');

    options[1].click();
    expect(onSelectAgent).toHaveBeenCalledWith('a2');
    expect(shadow?.querySelector('[role="listbox"][aria-label="Active AI agent"]')).toBeNull();
  });

  it('renders a 1-click saved resume selector when multiple CVs exist and invokes onSelectResume', () => {
    const onSelectResume = vi.fn();

    renderOverlay(
      {
        job: {
          url: 'https://www.linkedin.com/jobs/view/4',
          title: 'GenAI Engineer',
          company: 'Acme',
          description: 'Python, React',
          source: 'linkedin',
          extractedAt: 1000,
        },
        match: {
          score: 50,
          matchedSkills: [],
          missingSkills: [],
          totalJobSkills: 2,
          spans: [],
          analyzedAt: 1000,
        },
        resume: {
          rawText: 'React',
          skills: ['React'],
          customSkills: [],
          updatedAt: 1000,
        },
        resumes: [
          {
            id: 'cv-1',
            name: 'Frontend CV',
            rawText: 'React',
            skills: ['React', 'TypeScript'],
            customSkills: [],
            updatedAt: 100,
          },
          {
            id: 'cv-2',
            name: 'GenAI CV',
            rawText: 'Python',
            skills: ['Python'],
            customSkills: ['RAG'],
            updatedAt: 200,
          },
        ],
        activeResumeId: 'cv-1',
        settings: DEFAULT_SETTINGS,
        highlightsActive: true,
      },
      {
        onToggleHighlights: vi.fn(),
        onRunAIAnalysis: vi.fn(),
        onOpenSettings: vi.fn(),
        onSelectResume,
      },
    );

    const shadow = document.getElementById(OVERLAY_HOST_ID)?.shadowRoot;
    const trigger = shadow?.querySelector('button[aria-label="Active resume"]') as
      | HTMLButtonElement
      | null;
    expect(trigger).not.toBeNull();
    expect(trigger?.textContent).toBe('Frontend CV (2 skills)');

    trigger?.click();
    const listbox = shadow?.querySelector('[role="listbox"][aria-label="Active resume"]');
    expect(listbox).not.toBeNull();
    const options = Array.from(
      listbox?.querySelectorAll<HTMLButtonElement>('button[role="option"]') ?? [],
    );
    expect(options).toHaveLength(2);
    expect(options[0].textContent).toBe('Frontend CV (2 skills)');
    expect(options[1].textContent).toBe('GenAI CV (2 skills)');

    // Pressing Escape closes the open dropdown without closing the overlay
    const root = shadow?.querySelector('.cvm-root') as HTMLElement | null;
    root?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(shadow?.querySelector('[role="listbox"][aria-label="Active resume"]')).toBeNull();
    expect(document.getElementById(OVERLAY_HOST_ID)).not.toBeNull();

    // Reopen and pick second CV
    (shadow?.querySelector('button[aria-label="Active resume"]') as HTMLButtonElement | null)?.click();
    const secondOption = shadow?.querySelector(
      '[role="listbox"][aria-label="Active resume"] button[data-value="cv-2"]',
    ) as HTMLButtonElement | null;
    secondOption?.click();
    expect(onSelectResume).toHaveBeenCalledWith('cv-2');
  });

  it('closes from expanded card, collapsed pill, and Escape key', () => {
    const onClose = vi.fn();
    const baseState = {
      job: {
        url: 'https://www.linkedin.com/jobs/view/5',
        title: 'Frontend Engineer',
        company: 'Acme',
        description: 'React, TypeScript',
        source: 'linkedin' as const,
        extractedAt: 1000,
      },
      match: {
        score: 80,
        matchedSkills: [],
        missingSkills: [],
        totalJobSkills: 2,
        spans: [],
        analyzedAt: 1000,
      },
      resume: {
        rawText: 'React',
        skills: ['React'],
        customSkills: [],
        updatedAt: 1000,
      },
      settings: DEFAULT_SETTINGS,
      highlightsActive: true,
    };

    renderOverlay(baseState, {
      onToggleHighlights: vi.fn(),
      onRunAIAnalysis: vi.fn(),
      onOpenSettings: vi.fn(),
      onClose,
    });

    const shadow = document.getElementById(OVERLAY_HOST_ID)?.shadowRoot;
    const closeBtn = shadow?.querySelector('button[aria-label="Close CVMatch"]') as
      | HTMLButtonElement
      | null;
    expect(closeBtn).not.toBeNull();
    expect(closeBtn?.querySelector('svg.cvm-icon-svg')).not.toBeNull();
    closeBtn?.click();
    expect(onClose).toHaveBeenCalledTimes(1);

    // Pressing Escape inside the overlay also closes it
    const root = shadow?.querySelector('.cvm-root') as HTMLElement | null;
    root?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(onClose).toHaveBeenCalledTimes(2);

    // Minimizing shows collapsed pill with its own Close button
    const minimizeBtn = shadow?.querySelector('button[aria-label="Minimize CVMatch"]') as
      | HTMLButtonElement
      | null;
    expect(minimizeBtn?.querySelector('svg.cvm-icon-svg')).not.toBeNull();
    minimizeBtn?.click();
    const pill = shadow?.querySelector('.cvm-pill-collapsed');
    expect(pill).not.toBeNull();
    const pillCloseBtn = pill?.querySelector('button[aria-label="Close CVMatch"]') as
      | HTMLButtonElement
      | null;
    expect(pillCloseBtn).not.toBeNull();
    expect(pillCloseBtn?.querySelector('svg.cvm-icon-svg')).not.toBeNull();
    pillCloseBtn?.click();
    expect(onClose).toHaveBeenCalledTimes(3);

    // Fallback without onClose removes host directly from DOM
    renderOverlay(baseState, {
      onToggleHighlights: vi.fn(),
      onRunAIAnalysis: vi.fn(),
      onOpenSettings: vi.fn(),
    });
    const fallbackClose = document
      .getElementById(OVERLAY_HOST_ID)
      ?.shadowRoot?.querySelector('button[aria-label="Close CVMatch"]') as HTMLButtonElement | null;
    fallbackClose?.click();
    expect(document.getElementById(OVERLAY_HOST_ID)).toBeNull();
  });
});
