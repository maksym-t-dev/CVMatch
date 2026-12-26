import {
  TOKEN_BOUNDARY_LOOKAHEAD,
  TOKEN_BOUNDARY_LOOKBEHIND,
  isValidCandidateMatch,
} from '../core/matcher';
import type { MatchAnalysisResult, SkillMatchItem } from '../shared/types';

const HIGHLIGHT_STYLE_ID = 'cvmatch-highlight-styles';
const MARK_SELECTOR = 'mark[data-cvmatch-mark="true"]';
const SKIP_ANCESTOR_SELECTOR =
  'script, style, noscript, textarea, input, select, option, mark[data-cvmatch-mark], #cvmatch-overlay-host';

const MAX_TERMS = 250;
const MAX_TERM_LENGTH = 80;
const MAX_TEXT_NODES = 5_000;
const MAX_TOTAL_CHARS = 250_000;
const MAX_MARKS = 600;

interface TermDescriptor {
  term: string;
  key: string;
  skillName: string;
  status: 'matched' | 'missing';
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function ensureHighlightStyles(): void {
  if (document.getElementById(HIGHLIGHT_STYLE_ID)) {
    return;
  }

  const style = document.createElement('style');
  style.id = HIGHLIGHT_STYLE_ID;
  style.textContent = `
mark[data-cvmatch-mark="true"] {
  color: inherit;
  padding: 0 2px;
  border-radius: 3px;
  transition: background-color 150ms ease;
}

mark[data-cvmatch-mark="true"][data-cvmatch-status="matched"] {
  background-color: #10b98133;
  border-bottom: 2px solid #10b981;
}

mark[data-cvmatch-mark="true"][data-cvmatch-status="missing"] {
  background-color: #f43f5e29;
  text-decoration: underline wavy #f43f5e;
  text-underline-offset: 3px;
  font-weight: 600;
}
`.trim();

  const target = document.head ?? document.documentElement;
  target?.appendChild(style);
}

/**
 * Removes all CVMatch highlight marks inside the given container (or document)
 * and normalizes parent text nodes so the original DOM structure is restored.
 */
export function clearHighlights(container?: ParentNode): void {
  const root: ParentNode | null = container ?? document;
  if (!root) return;

  const marks = root.querySelectorAll<HTMLElement>(MARK_SELECTOR);
  if (marks.length === 0) return;

  const affectedParents = new Set<Node>();

  for (const mark of marks) {
    const parent = mark.parentNode;
    if (!parent) continue;
    affectedParents.add(parent);

    while (mark.firstChild) {
      parent.insertBefore(mark.firstChild, mark);
    }
    parent.removeChild(mark);
  }

  for (const parent of affectedParents) {
    parent.normalize();
  }
}

function collectTermDescriptors(match: MatchAnalysisResult): TermDescriptor[] {
  const map = new Map<string, TermDescriptor>();

  const registerItems = (items: SkillMatchItem[], status: 'matched' | 'missing') => {
    for (const item of items) {
      const candidates = item.matchedTerms.length > 0 ? item.matchedTerms : [item.name];
      for (const rawTerm of candidates) {
        const term = rawTerm.trim();
        if (!term || term.length > MAX_TERM_LENGTH) continue;
        const key = term.replace(/\s+/g, ' ').toLowerCase();
        const existing = map.get(key);
        // Matched takes precedence if a term ever appears in both lists
        if (existing && existing.status === 'matched') continue;
        if (!existing && map.size >= MAX_TERMS) continue;

        map.set(key, {
          term,
          key,
          skillName: item.name,
          status,
        });
      }
    }
  };

  registerItems(match.matchedSkills, 'matched');
  registerItems(match.missingSkills, 'missing');

  return Array.from(map.values()).sort((a, b) => b.term.length - a.term.length);
}

function buildCombinedRegex(terms: TermDescriptor[]): RegExp | null {
  if (terms.length === 0) return null;

  const patternParts = terms.map((descriptor) => {
    const collapsed = descriptor.term.replace(/\s+/g, ' ');
    return escapeRegExp(collapsed).replace(/ /g, '\\s+');
  });
  const pattern = `${TOKEN_BOUNDARY_LOOKBEHIND}(?:${patternParts.join('|')})${TOKEN_BOUNDARY_LOOKAHEAD}`;
  return new RegExp(pattern, 'gi');
}

function findDescriptor(
  matchedText: string,
  lookup: Map<string, TermDescriptor>
): TermDescriptor | undefined {
  const normalized = matchedText.replace(/\s+/g, ' ').toLowerCase();
  return lookup.get(normalized);
}

function createMarkElement(text: string, descriptor: TermDescriptor): HTMLElement {
  const mark = document.createElement('mark');
  mark.setAttribute('data-cvmatch-mark', 'true');
  mark.setAttribute('data-cvmatch-status', descriptor.status);
  mark.textContent = text;
  return mark;
}

/**
 * Highlights matched and missing skills inside text nodes of the given container.
 * Returns the number of `<mark>` elements created.
 */
export function applyHighlights(container: HTMLElement, match: MatchAnalysisResult): number {
  if (container.closest(SKIP_ANCESTOR_SELECTOR)) {
    return 0;
  }

  clearHighlights(container);

  const descriptors = collectTermDescriptors(match);
  const regex = buildCombinedRegex(descriptors);
  if (!regex) {
    return 0;
  }

  ensureHighlightStyles();

  const lookup = new Map<string, TermDescriptor>();
  for (const descriptor of descriptors) {
    lookup.set(descriptor.key, descriptor);
  }

  const textNodes: Text[] = [];
  let totalChars = 0;
  const walker = document.createTreeWalker(
    container,
    NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT,
    {
      acceptNode(node) {
        if (node.nodeType === Node.ELEMENT_NODE) {
          return (node as Element).matches(SKIP_ANCESTOR_SELECTOR)
            ? NodeFilter.FILTER_REJECT
            : NodeFilter.FILTER_SKIP;
        }
        if (!node.nodeValue || !node.nodeValue.trim()) {
          return NodeFilter.FILTER_REJECT;
        }
        return NodeFilter.FILTER_ACCEPT;
      },
    }
  );

  let current = walker.nextNode();
  while (current) {
    const textNode = current as Text;
    const len = textNode.nodeValue?.length ?? 0;
    if (textNodes.length >= MAX_TEXT_NODES || totalChars + len > MAX_TOTAL_CHARS) {
      break;
    }
    textNodes.push(textNode);
    totalChars += len;
    current = walker.nextNode();
  }

  let markCount = 0;

  for (const textNode of textNodes) {
    if (markCount >= MAX_MARKS) break;
    const text = textNode.nodeValue;
    if (!text) continue;

    regex.lastIndex = 0;
    let lastIndex = 0;
    let hasMarks = false;
    const fragment = document.createDocumentFragment();

    let result = regex.exec(text);
    while (result !== null && markCount < MAX_MARKS) {
      const matchedText = result[0];
      const matchStart = result.index;
      const matchEnd = matchStart + matchedText.length;
      const descriptor = findDescriptor(matchedText, lookup);

      if (descriptor && isValidCandidateMatch(text, matchStart, matchEnd, matchedText)) {
        if (matchStart > lastIndex) {
          fragment.appendChild(document.createTextNode(text.slice(lastIndex, matchStart)));
        }
        fragment.appendChild(createMarkElement(matchedText, descriptor));
        lastIndex = matchEnd;
        hasMarks = true;
        markCount += 1;
      }

      if (result[0].length === 0) {
        regex.lastIndex += 1;
      }
      result = regex.exec(text);
    }

    if (hasMarks) {
      if (lastIndex < text.length) {
        fragment.appendChild(document.createTextNode(text.slice(lastIndex)));
      }
      textNode.parentNode?.replaceChild(fragment, textNode);
    }
  }

  return markCount;
}
