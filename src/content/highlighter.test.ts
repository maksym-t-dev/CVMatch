import { beforeEach, describe, expect, it } from 'vitest';
import { analyzeJobMatch } from '../core/matcher';
import type { ResumeProfile } from '../shared/types';
import { applyHighlights, clearHighlights } from './highlighter';

function makeResume(skills: string[]): ResumeProfile {
  return {
    rawText: skills.join(', '),
    skills,
    customSkills: [],
    updatedAt: 1000,
  };
}

describe('DOM highlighter', () => {
  beforeEach(() => {
    document.head.innerHTML = '';
    document.body.innerHTML = '';
  });

  it('highlights matched and missing skills and restores DOM cleanly on clearHighlights', () => {
    const container = document.createElement('div');
    container.innerHTML =
      '<p>We need TypeScript, React, and Kubernetes skills.</p><script>const TypeScript = 1;</script><textarea>React</textarea>';
    document.body.appendChild(container);

    const originalHtml = container.innerHTML;
    const match = analyzeJobMatch(container.textContent ?? '', makeResume(['TypeScript', 'React']));

    const count = applyHighlights(container, match);
    expect(count).toBe(3);

    const marks = container.querySelectorAll('mark[data-cvmatch-mark="true"]');
    expect(marks).toHaveLength(3);
    expect(marks[0].getAttribute('data-cvmatch-status')).toBe('matched');
    expect(marks[1].getAttribute('data-cvmatch-status')).toBe('matched');
    expect(marks[2].getAttribute('data-cvmatch-status')).toBe('missing');

    // Script and textarea must remain untouched
    expect(container.querySelector('script mark')).toBeNull();
    expect(container.querySelector('textarea mark')).toBeNull();

    clearHighlights(container);
    expect(container.querySelectorAll('mark[data-cvmatch-mark="true"]')).toHaveLength(0);
    expect(container.innerHTML).toBe(originalHtml);
  });

  it('shares matcher guards to avoid highlighting Ctrl+C, R&D, Series C, or go-to-market', () => {
    const container = document.createElement('div');
    container.innerHTML =
      '<p>Use Ctrl+C, R&amp;D, Series C, and go-to-market with C and R and Go.</p>';
    document.body.appendChild(container);

    const text = container.textContent ?? '';
    const match = analyzeJobMatch(text, makeResume(['C', 'R']));

    // Even if Go/C/R are active in match results, only valid standalone tokens should be marked
    const count = applyHighlights(container, match);
    const markedTexts = Array.from(
      container.querySelectorAll('mark[data-cvmatch-mark="true"]'),
    ).map((m) => m.textContent);

    expect(count).toBe(3);
    expect(markedTexts).toEqual(['C', 'R', 'Go']);
  });
});
