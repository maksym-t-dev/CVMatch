import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  extractGenericJobFallback,
  extractLinkedInJob,
  isLinkedInJobPage,
} from './linkedin-adapter';

describe('linkedin-adapter', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
    document.title = 'LinkedIn';
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('identifies LinkedIn job URLs accurately', () => {
    expect(isLinkedInJobPage('https://www.linkedin.com/jobs/view/123456/')).toBe(true);
    expect(isLinkedInJobPage('https://www.linkedin.com/jobs/search/?currentJobId=999')).toBe(true);
    expect(isLinkedInJobPage('https://www.linkedin.com/feed/')).toBe(false);
    expect(isLinkedInJobPage('https://boards.greenhouse.io/company/jobs/1')).toBe(false);
  });

  it('extracts logged-in split-pane and public logged-out LinkedIn job views', () => {
    vi.stubGlobal('location', new URL('https://www.linkedin.com/jobs/view/42'));
    document.body.innerHTML = `
      <div class="job-details-jobs-unified-top-card__job-title">Staff TypeScript Engineer</div>
      <div class="job-details-jobs-unified-top-card__company-name">Acme Corp</div>
      <div class="jobs-description-content__text">
        <p>Required: TypeScript, React.</p>
        <p>Nice to have:</p>
        <ul><li>Kubernetes</li></ul>
      </div>
    `;

    const result = extractLinkedInJob();
    expect(result).not.toBeNull();
    expect(result?.job.title).toBe('Staff TypeScript Engineer');
    expect(result?.job.company).toBe('Acme Corp');
    expect(result?.job.description).toContain('Required: TypeScript, React.');
    expect(result?.job.description).toContain('Nice to have:\nKubernetes');

    // Public logged-out layout
    document.body.innerHTML = `
      <h1 class="top-card-layout__title">Backend Go Engineer</h1>
      <div class="top-card-layout__card"><a class="topcard__org-name-link">Beta Inc</a></div>
      <div class="show-more-less-html__markup">We build services in Go and PostgreSQL.</div>
    `;
    const publicRes = extractLinkedInJob();
    expect(publicRes?.job.title).toBe('Backend Go Engineer');
    expect(publicRes?.job.company).toBe('Beta Inc');
    expect(publicRes?.job.description).toContain('Go and PostgreSQL');
  });

  it('preserves line breaks and skips nav/footer/overlay in generic fallback extraction', () => {
    window.history.replaceState({}, '', '/careers/frontend');
    document.body.innerHTML = `
      <nav>Site Navigation</nav>
      <main>
        <h1>Frontend Engineer</h1>
        <p>Required: React, TypeScript</p>
        <p>Nice to have:</p>
        <ul><li>Docker</li></ul>
      </main>
      <div id="cvmatch-overlay-host">CVMatch HUD</div>
      <footer>Copyright 2026</footer>
    `;

    const result = extractGenericJobFallback();
    expect(result).not.toBeNull();
    expect(result?.job.title).toBe('Frontend Engineer');
    expect(result?.job.description).not.toContain('Site Navigation');
    expect(result?.job.description).not.toContain('CVMatch HUD');
    expect(result?.job.description).toContain('Nice to have:\nDocker');
  });
});
