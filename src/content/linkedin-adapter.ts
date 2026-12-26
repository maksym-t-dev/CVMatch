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

const MAX_EXTRACTION_DEPTH = 64;
const MAX_EXTRACTION_NODES = 15_000;
const MAX_DESCRIPTION_CHARS = 50_000;
const MAX_TITLE_CHARS = 250;
const MAX_COMPANY_CHARS = 200;

const INVISIBLE_UNICODE_RE = /[\u200B-\u200F\u202A-\u202E\u2060-\u2069\uFEFF]|\uDB40[\uDC00-\uDC7F]/g;
const VISUALLY_HIDDEN_CLASS_RE = /\b(?:sr-only|visually-hidden|screen-reader-text)\b/i;
const INLINE_HIDDEN_STYLE_RE =
  /(?:display\s*:\s*none|visibility\s*:\s*hidden|opacity\s*:\s*0(?:\.0+)?(?:\s*;|$)|font-size\s*:\s*0(?:px|em|rem|pt|%)?(?:\s*;|$))/i;
const TRANSPARENT_RGBA_RE = /^rgba\(\s*\d+\s*,\s*\d+\s*,\s*\d+\s*,\s*0(?:\.0+)?\s*\)$/i;
const ZERO_CLIP_RE = /^rect\(\s*0(?:px)?[\s,]+0(?:px)?[\s,]+0(?:px)?[\s,]+0(?:px)?\s*\)$/i;
const HIDDEN_CLIP_PATH_RE = /^inset\(\s*(?:50%|100%)/i;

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
    return false;
  }
}

function stripInvisibleUnicode(text: string): string {
  return text.replace(INVISIBLE_UNICODE_RE, '');
}

function normalizeInlineText(text: string | null | undefined, maxLength?: number): string {
  if (!text) return '';
  const cleaned = stripInvisibleUnicode(text).replace(/\s+/g, ' ').trim();
  if (maxLength !== undefined && cleaned.length > maxLength) {
    return cleaned.slice(0, maxLength).trim();
  }
  return cleaned;
}

function isHiddenElement(el: Element): boolean {
  if (el.getAttribute('aria-hidden') === 'true') return true;
  if ((el as HTMLElement).hidden) return true;
  if (el.hasAttribute('inert')) return true;

  const classAttr = el.getAttribute('class') ?? '';
  if (classAttr && VISUALLY_HIDDEN_CLASS_RE.test(classAttr)) {
    return true;
  }

  const inlineStyle = el.getAttribute('style') ?? '';
  if (inlineStyle && INLINE_HIDDEN_STYLE_RE.test(inlineStyle)) {
    return true;
  }

  if (typeof window !== 'undefined' && typeof window.getComputedStyle === 'function') {
    const cs = window.getComputedStyle(el);
    if (cs.display === 'none') return true;
    if (cs.visibility === 'hidden' || cs.visibility === 'collapse') return true;
    if (cs.getPropertyValue?.('content-visibility') === 'hidden') return true;
    if (cs.opacity !== '' && parseFloat(cs.opacity) === 0) return true;
    if (cs.fontSize !== '' && parseFloat(cs.fontSize) < 1) return true;
    if (cs.color === 'transparent' || TRANSPARENT_RGBA_RE.test(cs.color)) return true;
    if (ZERO_CLIP_RE.test(cs.clip) || HIDDEN_CLIP_PATH_RE.test(cs.clipPath)) return true;
    if (
      cs.overflow === 'hidden' &&
      cs.width !== '' &&
      cs.height !== '' &&
      parseFloat(cs.width) === 0 &&
      parseFloat(cs.height) === 0
    ) {
      return true;
    }
    if (
      (cs.textIndent !== '' && Math.abs(parseFloat(cs.textIndent)) >= 5000) ||
      ((cs.position === 'absolute' || cs.position === 'fixed') &&
        ((cs.left !== '' && parseFloat(cs.left) <= -5000) ||
          (cs.top !== '' && parseFloat(cs.top) <= -5000)))
    ) {
      return true;
    }
  }

  return false;
}

type WalkFrame =
  | { kind: 'node'; node: Node; depth: number }
  | { kind: 'newline' };

function extractReadableBlockText(
  container: HTMLElement,
  options: { skipChromeRegions: boolean; maxChars?: number },
): string {
  const maxChars = options.maxChars ?? MAX_DESCRIPTION_CHARS;
  const parts: string[] = [];
  let charCount = 0;
  let visitedNodes = 0;

  const pushNewline = () => {
    if (parts.length > 0 && parts[parts.length - 1] !== '\n') {
      parts.push('\n');
      charCount += 1;
    }
  };

  const stack: WalkFrame[] = [{ kind: 'node', node: container, depth: 0 }];

  while (stack.length > 0 && visitedNodes < MAX_EXTRACTION_NODES && charCount < maxChars) {
    const frame = stack.pop()!;
    if (frame.kind === 'newline') {
      pushNewline();
      continue;
    }

    visitedNodes += 1;
    const { node, depth } = frame;

    if (node.nodeType === Node.TEXT_NODE) {
      const value = node.nodeValue;
      if (!value) continue;
      const collapsed = stripInvisibleUnicode(value).replace(/[ \t\r\n]+/g, ' ');
      const trimmed = collapsed.trim();
      if (!trimmed) continue;

      const prev = parts[parts.length - 1];
      if (prev && prev !== '\n' && !/\s$/.test(prev) && !/^\s/.test(collapsed)) {
        parts.push(' ');
        charCount += 1;
      }
      parts.push(trimmed);
      charCount += trimmed.length;
      continue;
    }

    if (node.nodeType !== Node.ELEMENT_NODE) {
      continue;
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
      continue;
    }

    if (
      options.skipChromeRegions &&
      (tag === 'NAV' || tag === 'HEADER' || tag === 'FOOTER' || tag === 'ASIDE')
    ) {
      continue;
    }

    if (tag === 'BR' || tag === 'HR') {
      pushNewline();
      continue;
    }

    if (depth >= MAX_EXTRACTION_DEPTH) {
      continue;
    }

    const isBlock = el !== container && BLOCK_ELEMENT_TAGS.has(tag);
    if (isBlock) {
      pushNewline();
      stack.push({ kind: 'newline' });
    }

    const children = el.childNodes;
    for (let i = children.length - 1; i >= 0; i -= 1) {
      stack.push({ kind: 'node', node: children[i], depth: depth + 1 });
    }
  }

  return parts.join('');
}

function extractDescriptionText(
  container: HTMLElement,
  options: { skipChromeRegions?: boolean } = {},
): string {
  const { skipChromeRegions = false } = options;
  const rawText = extractReadableBlockText(container, {
    skipChromeRegions,
    maxChars: MAX_DESCRIPTION_CHARS,
  });

  const normalized = stripInvisibleUnicode(rawText)
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  return normalized.length > MAX_DESCRIPTION_CHARS
    ? normalized.slice(0, MAX_DESCRIPTION_CHARS).trim()
    : normalized;
}

function extractInlineElementText(el: HTMLElement, maxLength: number): string {
  return normalizeInlineText(
    extractReadableBlockText(el, { skipChromeRegions: false, maxChars: maxLength * 2 }),
    maxLength,
  );
}

function queryFirstNonEmpty(selectors: readonly string[], maxLength: number): string {
  for (const selector of selectors) {
    const elements = document.querySelectorAll<HTMLElement>(selector);
    for (const el of elements) {
      if (el.closest('#cvmatch-overlay-host')) continue;
      if (isHiddenElement(el)) continue;
      const text = extractInlineElementText(el, maxLength);
      if (text) return text;
    }
  }
  return '';
}

function findDescriptionContainer(): { container: HTMLElement; description: string } | null {
  for (const selector of DESCRIPTION_SELECTORS) {
    const candidates = document.querySelectorAll<HTMLElement>(selector);
    for (const el of candidates) {
      if (el.closest('#cvmatch-overlay-host')) continue;
      if (isHiddenElement(el)) continue;
      const description = extractDescriptionText(el);
      if (description.length > 0 && description.toLowerCase() !== 'loading...') {
        return { container: el, description };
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

  const found = findDescriptionContainer();
  if (!found) {
    return null;
  }

  const { container, description } = found;
  const rawTitle = queryFirstNonEmpty(TITLE_SELECTORS, MAX_TITLE_CHARS);
  const title =
    rawTitle || normalizeInlineText(document.title.split('|')[0], MAX_TITLE_CHARS) || 'LinkedIn Job';
  const company = queryFirstNonEmpty(COMPANY_SELECTORS, MAX_COMPANY_CHARS);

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

  const h1El = document.querySelector<HTMLElement>('main h1, article h1, h1');
  const h1Text = h1El && !isHiddenElement(h1El) ? extractInlineElementText(h1El, MAX_TITLE_CHARS) : '';
  const title = h1Text || normalizeInlineText(document.title, MAX_TITLE_CHARS) || 'Current Page';
  const company = window.location.hostname.replace(/^www\./i, '').slice(0, MAX_COMPANY_CHARS);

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
