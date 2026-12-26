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

  it('does not leak CV skill status or canonical name into light-DOM title attributes', () => {
    const container = document.createElement('div');
    container.innerHTML = '<p>Experience with TS and Docker required.</p>';
    document.body.appendChild(container);

    const match = analyzeJobMatch(container.textContent ?? '', makeResume(['TypeScript']));
    const count = applyHighlights(container, match);
    expect(count).toBe(2);

    const marks = Array.from(container.querySelectorAll('mark[data-cvmatch-mark="true"]'));
    expect(marks).toHaveLength(2);
    for (const mark of marks) {
      expect(mark.hasAttribute('title')).toBe(false);
      expect(mark.getAttribute('title')).toBeNull();
    }
  });

  it('enforces MAX_MARKS and skips containers inside skipped ancestors', () => {
    const skipped = document.createElement('textarea');
    skipped.textContent = 'React TypeScript';
    document.body.appendChild(skipped);

    const match = analyzeJobMatch('React TypeScript', makeResume(['React']));
    expect(applyHighlights(skipped, match)).toBe(0);

    const overlayChild = document.createElement('div');
    const overlayHost = document.createElement('div');
    overlayHost.id = 'cvmatch-overlay-host';
    overlayChild.textContent = 'React TypeScript';
    overlayHost.appendChild(overlayChild);
    document.body.appendChild(overlayHost);
    expect(applyHighlights(overlayChild, match)).toBe(0);

    const container = document.createElement('div');
    const p = document.createElement('p');
    p.textContent = new Array(800).fill('React').join(' ');
    container.appendChild(p);
    document.body.appendChild(container);

    const count = applyHighlights(container, match);
    expect(count).toBe(600);
    expect(container.querySelectorAll('mark[data-cvmatch-mark="true"]')).toHaveLength(600);
  });
});
