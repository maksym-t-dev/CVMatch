import type { JobContext, MatchAnalysisResult } from '../shared/types';

export const MIN_GENERIC_JOB_SKILLS = 1;

export type JobDetectionValidationResult =
  | { valid: true }
  | { valid: false; reason: 'no-skills' };

/**
 * Validates whether an extracted page should be treated as a job posting.
 * Dedicated LinkedIn job views are always accepted (including non-technical roles),
 * while generic non-LinkedIn pages must contain at least MIN_GENERIC_JOB_SKILLS
 * recognized skills so non-job websites (e.g. YouTube Music, news, social feeds)
 * do not open an empty 0% overlay.
 */
export function validateDetectedJobMatch(
  source: JobContext['source'],
  match: Pick<MatchAnalysisResult, 'totalJobSkills'>,
): JobDetectionValidationResult {
  if (source === 'generic' && match.totalJobSkills < MIN_GENERIC_JOB_SKILLS) {
    return { valid: false, reason: 'no-skills' };
  }
  return { valid: true };
}

export interface ExtractedJobResult {
  job: JobContext;
  container: HTMLElement;
}

const DESCRIPTION_SELECTORS = [
  '.jobs-description-content__text',
  '.jobs-description__content',
  '#job-details',
  '.jobs-box__html-content',
  '[class*="jobs-description"] .mt4',
  'article.jobs-description__container',
  '.show-more-less-html__markup',
  '.description__text',
  '[data-testid="expandable-text-box"]',
] as const;

const TITLE_SELECTORS = [
  '.job-details-jobs-unified-top-card__job-title',
  '.jobs-unified-top-card__job-title',
  '.top-card-layout__title',
  '.topcard__title',
  'h1.t-24',
  '.jobs-search__job-details h1',
  '.scaffold-layout__detail h1',
  'main h1',
  'h1',
] as const;

const COMPANY_SELECTORS = [
  '.job-details-jobs-unified-top-card__company-name',
  '.jobs-unified-top-card__company-name',
  '.top-card-layout__card a.topcard__org-name-link',
  '.topcard__org-name-link',
  '.topcard__flavor a',
  '.topcard__flavor',
] as const;

const BLOCK_ELEMENT_TAGS = new Set([
  'ADDRESS',
  'ARTICLE',
  'ASIDE',
  'BLOCKQUOTE',
  'BR',
  'DD',
  'DIV',
  'DL',
  'DT',
  'FIELDSET',
  'FIGCAPTION',
  'FIGURE',
  'FOOTER',
  'FORM',
  'H1',
  'H2',
  'H3',
  'H4',
  'H5',
  'H6',
  'HEADER',
  'HR',
  'LI',
  'MAIN',
  'NAV',
  'OL',
  'P',
  'PRE',
  'SECTION',
  'TABLE',
  'TR',
  'UL',
]);

/**
 * Checks whether the given URL (defaulting to current location) is a LinkedIn jobs page.
 */
export function isLinkedInJobPage(url?: string): boolean {
  const targetUrl = url ?? window.location.href;
  try {
    const parsed = new URL(targetUrl);
    const hostname = parsed.hostname.toLowerCase();
    const isLinkedInHost = hostname === 'linkedin.com' || hostname.endsWith('.linkedin.com');
    if (!isLinkedInHost) return false;

    const pathname = parsed.pathname.toLowerCase();
    return pathname.startsWith('/jobs') || parsed.searchParams.has('currentJobId');
  } catch {
    return /linkedin\.com\/jobs/i.test(targetUrl);
  }
}

function normalizeInlineText(text: string | null | undefined): string {
  if (!text) return '';
  return text.replace(/\s+/g, ' ').trim();
}

function isHiddenElement(el: Element): boolean {
  if (el.getAttribute('aria-hidden') === 'true') return true;
  if ((el as HTMLElement).hidden) return true;
  const inlineStyle = el.getAttribute('style')?.toLowerCase() ?? '';
  if (/display\s*:\s*none|visibility\s*:\s*hidden/.test(inlineStyle)) {
    return true;
  }
  return false;
}

function extractReadableBlockText(
  container: HTMLElement,
  options: { skipChromeRegions: boolean },
): string {
  const parts: string[] = [];

  function pushNewline() {
    if (parts.length > 0 && parts[parts.length - 1] !== '\n') {
      parts.push('\n');
    }
  }

  function walk(node: Node): void {
    if (node.nodeType === Node.TEXT_NODE) {
      const value = node.nodeValue;
      if (!value) return;
      const collapsed = value.replace(/[ \t\r\n]+/g, ' ');
      if (!collapsed.trim()) {
        return;
      }
      const prev = parts[parts.length - 1];
      if (prev && prev !== '\n' && !/\s$/.test(prev) && !/^\s/.test(collapsed)) {
        parts.push(' ');
      }
      parts.push(collapsed.trim());
      return;
    }

    if (node.nodeType !== Node.ELEMENT_NODE) {
      return;
    }

    const el = node as Element;
    const tag = el.tagName.toUpperCase();

    if (
      el.id === 'cvmatch-overlay-host' ||
      tag === 'SCRIPT' ||
      tag === 'STYLE' ||
      tag === 'NOSCRIPT' ||
      tag === 'TEMPLATE' ||
      isHiddenElement(el)
    ) {
      return;
    }

    if (
      options.skipChromeRegions &&
      (tag === 'NAV' || tag === 'HEADER' || tag === 'FOOTER' || tag === 'ASIDE')
    ) {
      return;
    }

    if (tag === 'BR' || tag === 'HR') {
      pushNewline();
      return;
    }

    const isBlock = el !== container && BLOCK_ELEMENT_TAGS.has(tag);
    if (isBlock) {
      pushNewline();
    }

    for (let child = el.firstChild; child; child = child.nextSibling) {
      walk(child);
    }

    if (isBlock) {
      pushNewline();
    }
  }

  walk(container);
  return parts.join('');
}

function extractDescriptionText(
  container: HTMLElement,
  options: { skipChromeRegions?: boolean } = {},
): string {
  const { skipChromeRegions = false } = options;
  const hasOverlay = container.querySelector('#cvmatch-overlay-host') !== null;

  let rawText: string;
  if (hasOverlay || skipChromeRegions) {
    rawText = extractReadableBlockText(container, { skipChromeRegions });
  } else {
    const inner = container.innerText;
    rawText =
      typeof inner === 'string' && inner.length > 0
        ? inner
        : extractReadableBlockText(container, { skipChromeRegions: false });
  }

  return rawText
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function queryFirstNonEmpty(selectors: readonly string[]): string {
  for (const selector of selectors) {
    const elements = document.querySelectorAll<HTMLElement>(selector);
    for (const el of elements) {
      if (el.closest('#cvmatch-overlay-host')) continue;
      const text = normalizeInlineText(el.innerText || el.textContent);
      if (text) return text;
    }
  }
  return '';
}

function findDescriptionContainer(): HTMLElement | null {
  for (const selector of DESCRIPTION_SELECTORS) {
    const candidates = document.querySelectorAll<HTMLElement>(selector);
    for (const el of candidates) {
      if (el.closest('#cvmatch-overlay-host')) continue;
      const text = extractDescriptionText(el);
      if (text.length > 0 && text.toLowerCase() !== 'loading...') {
        return el;
      }
    }
  }
  return null;
}

/**
 * Extracts job details and description container from LinkedIn split-pane search or standalone job view.
 */
export function extractLinkedInJob(): ExtractedJobResult | null {
  if (!isLinkedInJobPage()) {
    return null;
  }

  const container = findDescriptionContainer();
  if (!container) {
    return null;
  }

  const description = extractDescriptionText(container);
  if (!description) {
    return null;
  }

  const rawTitle = queryFirstNonEmpty(TITLE_SELECTORS);
  const title = rawTitle || normalizeInlineText(document.title.split('|')[0]) || 'LinkedIn Job';
  const company = queryFirstNonEmpty(COMPANY_SELECTORS);

  return {
    job: {
      url: window.location.href,
      title,
      company,
      description,
      source: 'linkedin',
      extractedAt: Date.now(),
    },
    container,
  };
}

/**
 * Extracts job-like page content from non-LinkedIn pages when manually triggered.
 */
export function extractGenericJobFallback(): ExtractedJobResult | null {
  const candidates: (HTMLElement | null)[] = [
    document.querySelector<HTMLElement>('main'),
    document.querySelector<HTMLElement>('article'),
    document.body,
  ];

  let container: HTMLElement | null = null;
  let description = '';

  for (const candidate of candidates) {
    if (!candidate) continue;
    const text = extractDescriptionText(candidate, { skipChromeRegions: true });
    if (text.length > 0) {
      container = candidate;
      description = text;
      break;
    }
  }

  if (!container || !description) {
    return null;
  }

  const h1Text = normalizeInlineText(
    document.querySelector<HTMLElement>('main h1, article h1, h1')?.textContent,
  );
  const title = h1Text || normalizeInlineText(document.title) || 'Current Page';
  const company = window.location.hostname.replace(/^www\./i, '');

  return {
    job: {
      url: window.location.href,
      title,
      company,
      description,
      source: 'generic',
      extractedAt: Date.now(),
    },
    container,
  };
}
