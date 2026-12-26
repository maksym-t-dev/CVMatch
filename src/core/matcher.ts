import type {
  MatchAnalysisResult,
  ResumeProfile,
  SkillDefinition,
  SkillMatchItem,
  TextHighlightSpan,
} from '../shared/types.ts';
import { getAllResumeSkills } from '../shared/storage.ts';
import { SKILLS_TAXONOMY, normalizeSkillName } from './skills-taxonomy.ts';

interface CompiledMatcher {
  regex: RegExp;
  aliasMap: Map<string, SkillDefinition>;
}

interface RawMatchOccurrence {
  term: string;
  skill: SkillDefinition;
  start: number;
  end: number;
}

interface LineInfo {
  start: number;
  end: number;
  text: string;
  inPreferredSection: boolean;
}

export const MAX_CUSTOM_SKILLS = 200;
export const MAX_CUSTOM_SKILL_LENGTH = 64;
export const MAX_ANALYSIS_TEXT_LENGTH = 100_000;
const MAX_SENTENCE_WINDOW_CHARS = 1_200;
const CONTROL_CHARS_RE = /[\u0000-\u001F\u007F]/g;

const PREFERRED_CUE_RE =
  /\b(?:nice[\s-]+to[\s-]+haves?|good[\s-]+to[\s-]+haves?|bonus(?:\s+points?)?|preferred|desirable|desired|optional|plus)\b/i;

const PREFERRED_SECTION_HEADER_RE =
  /^\s*(?:#{1,6}\s*|[-*•]\s*)?(?:nice[\s-]+to[\s-]+haves?|good[\s-]+to[\s-]+haves?|bonus(?:\s+(?:points|skills|qualifications|experience))?|preferred(?:\s+(?:skills|qualifications|experience|requirements))?|desired(?:\s+(?:skills|qualifications|experience|requirements))?|desirable(?:\s+(?:skills|qualifications|experience))?|optional(?:\s+(?:skills|qualifications|experience))?|plus(?:\s+skills)?|additional\s+(?:skills|qualifications)|what\s+would\s+be\s+a\s+plus):?$/i;

const NON_PREFERRED_SECTION_HEADER_RE =
  /^\s*(?:#{1,6}\s*)?(?:required(?:\s+(?:skills|qualifications|experience|requirements))?|requirements|minimum\s+qualifications|basic\s+qualifications|essential\s+(?:skills|qualifications)|must[\s-]+haves?|core\s+(?:skills|competencies|requirements)|key\s+(?:skills|responsibilities)|responsibilities|what\s+you(?:'ll|\s+will)\s+do|who\s+you\s+are|about\s+(?:us|the\s+role|the\s+company|you)|benefits|compensation|salary|perks|what\s+we\s+offer|qualifications):?$/i;

const TRAILING_PREFERRED_PAREN_RE =
  /^\s*\(\s*(?:nice[\s-]+to[\s-]+haves?|good[\s-]+to[\s-]+haves?|bonus|preferred|desired|desirable|optional|plus|a\s+plus)\s*\)/i;

const INLINE_SHORT_PAREN_TAG_RE =
  /\(\s*(?:nice[\s-]+to[\s-]+haves?|good[\s-]+to[\s-]+haves?|bonus|preferred|desired|desirable|optional|plus|a\s+plus)\s*\)/gi;

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function normalizeWhitespace(value: string): string {
  return value.toLowerCase().replace(/\s+/g, ' ').trim();
}

function stripControlChars(value: string): string {
  return value.replace(CONTROL_CHARS_RE, '');
}

function simpleHash(value: string): string {
  let hash = 2166136261;
  for (let i = 0; i < value.length; i += 1) {
    hash ^= value.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(36);
}

export const TOKEN_BOUNDARY_LOOKBEHIND = '(?<![a-zA-Z0-9_+#])';
export const TOKEN_BOUNDARY_LOOKAHEAD = '(?![a-zA-Z0-9_+#])';

const AMBIGUOUS_CAPITALIZED_WORDS = new Set([
  'go',
  'express',
  'spring',
  'spark',
  'swift',
  'helm',
  'notion',
  'bootstrap',
]);

const SINGLE_CHAR_PROSE_PREFIX_RE =
  /\b(?:series|option|plan|grade|section|part|type|track|appendix|vitamin|schedule|class|tier)\s+$/i;

function buildMatcher(extraSkills: SkillDefinition[] = []): CompiledMatcher {
  const aliasMap = new Map<string, SkillDefinition>();
  const allSkills = extraSkills.length > 0 ? [...SKILLS_TAXONOMY, ...extraSkills] : SKILLS_TAXONOMY;

  for (const skill of allSkills) {
    for (const alias of skill.aliases) {
      const normalized = normalizeWhitespace(alias);
      if (normalized && !aliasMap.has(normalized)) {
        aliasMap.set(normalized, skill);
      }
    }
  }

  // Sort longest-first so multi-word and symbol-suffixed skills (e.g. "Spring Boot", "C++", "Tailwind CSS")
  // take precedence over shorter substrings (e.g. "Spring", "C", "CSS").
  const sortedAliases = Array.from(aliasMap.keys()).sort((a, b) => {
    if (b.length !== a.length) return b.length - a.length;
    return a.localeCompare(b);
  });

  const patterns = sortedAliases.map((alias) =>
    alias
      .split(' ')
      .map((part) => escapeRegex(part))
      .join('\\s+')
  );

  const regex = new RegExp(
    `${TOKEN_BOUNDARY_LOOKBEHIND}(?:${patterns.join('|')})${TOKEN_BOUNDARY_LOOKAHEAD}`,
    'gi'
  );

  return { regex, aliasMap };
}

const DEFAULT_MATCHER: CompiledMatcher = buildMatcher();

let cachedCustomMatcherKey = '';
let cachedCustomMatcher: CompiledMatcher | null = null;

function getMatcherForCustomSkills(customSkills: SkillDefinition[]): CompiledMatcher {
  if (customSkills.length === 0) {
    return DEFAULT_MATCHER;
  }
  const key = JSON.stringify(
    customSkills
      .map((s) => [s.id, s.name, s.aliases] as const)
      .sort((a, b) => a[0].localeCompare(b[0]) || a[1].localeCompare(b[1])),
  );
  if (cachedCustomMatcher && cachedCustomMatcherKey === key) {
    return cachedCustomMatcher;
  }
  cachedCustomMatcher = buildMatcher(customSkills);
  cachedCustomMatcherKey = key;
  return cachedCustomMatcher;
}

/**
 * Shared boundary & prose false-positive guard used by both matcher and DOM highlighter.
 */
export function isValidCandidateMatch(
  text: string,
  start: number,
  end: number,
  matchedText: string,
): boolean {
  if (matchedText.startsWith('.') && start > 0 && text[start - 1] === '.') {
    return false;
  }

  // Single-character languages ("C", "R") require uppercase in free text to avoid
  // false positives on list markers "(c)" or abbreviations like "R&D", "C-level", "Series C", "C.V.".
  if (matchedText.length === 1) {
    if (matchedText !== matchedText.toUpperCase()) {
      return false;
    }
    if (start > 0 && text[start - 1] === '&') {
      return false;
    }
    if (SINGLE_CHAR_PROSE_PREFIX_RE.test(text.slice(Math.max(0, start - 24), start))) {
      return false;
    }
    const after = text.slice(end);
    if (matchedText === 'R' && (/^&[dr]\b/i.test(after) || /^\.\s+[A-Z]/.test(after))) {
      return false;
    }
    if (
      matchedText === 'C' &&
      (/^-(?:level|suite|corp|section)\b/i.test(after) || /^\.[A-Z]/i.test(after))
    ) {
      return false;
    }
    return true;
  }

  const lower = matchedText.toLowerCase();
  if (AMBIGUOUS_CAPITALIZED_WORDS.has(lower)) {
    // Reject all-lowercase prose ("ready to go", "express interest", "spark innovation", etc.)
    if (matchedText === lower) {
      return false;
    }
    const after = text.slice(end);
    if (
      lower === 'go' &&
      /^(?:-(?:to-market|live)\b|\s+(?:to\s+market|to\b|live\b|above\b|beyond\b|from\b|through\b|forward\b|fast\b|ahead\b|for\b|on\b|out\b|back\b|into\b|over\b))/i.test(
        after,
      )
    ) {
      return false;
    }
    if (lower === 'express' && /\bamerican\s+$/i.test(text.slice(Math.max(0, start - 16), start))) {
      return false;
    }
    if (lower === 'spring' && /^\s+20\d{2}\b/.test(after)) {
      return false;
    }
  }

  return true;
}

function scanText(text: string, matcher: CompiledMatcher): RawMatchOccurrence[] {
  if (!text || !text.trim()) return [];

  const results: RawMatchOccurrence[] = [];
  matcher.regex.lastIndex = 0;

  let match: RegExpExecArray | null;
  while ((match = matcher.regex.exec(text)) !== null) {
    const matchedText = match[0];
    if (matchedText.length === 0) {
      matcher.regex.lastIndex += 1;
      continue;
    }
    const start = match.index;
    const end = start + matchedText.length;

    if (!isValidCandidateMatch(text, start, end, matchedText)) {
      continue;
    }

    const skill = matcher.aliasMap.get(normalizeWhitespace(matchedText));
    if (!skill) {
      continue;
    }

    results.push({
      term: matchedText,
      skill,
      start,
      end,
    });
  }

  return results;
}

function slugifyCustomSkill(name: string): string {
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return slug || 'skill';
}

function buildLineInfos(text: string): LineInfo[] {
  const lines: LineInfo[] = [];
  let inPreferredSection = false;
  let cursor = 0;

  while (cursor <= text.length) {
    const newlineIdx = text.indexOf('\n', cursor);
    const end = newlineIdx === -1 ? text.length : newlineIdx;
    const lineText = text.slice(cursor, end);

    const trimmed = lineText.trim();
    if (trimmed.length > 0) {
      if (PREFERRED_SECTION_HEADER_RE.test(trimmed)) {
        inPreferredSection = true;
      } else if (
        NON_PREFERRED_SECTION_HEADER_RE.test(trimmed) ||
        /^#{1,6}\s+\S/.test(trimmed) ||
        (trimmed.endsWith(':') &&
          !/^[-*•]\s/.test(trimmed) &&
          trimmed.split(/\s+/).length <= 6 &&
          !PREFERRED_CUE_RE.test(trimmed))
      ) {
        inPreferredSection = false;
      }
    }

    lines.push({
      start: cursor,
      end,
      text: lineText,
      inPreferredSection,
    });

    if (newlineIdx === -1) break;
    cursor = newlineIdx + 1;
  }

  return lines;
}

function findLineForOffset(lines: LineInfo[], offset: number): LineInfo | null {
  let low = 0;
  let high = lines.length - 1;

  while (low <= high) {
    const mid = (low + high) >> 1;
    const line = lines[mid];
    if (offset < line.start) {
      high = mid - 1;
    } else if (offset > line.end) {
      low = mid + 1;
    } else {
      return line;
    }
  }

  return null;
}

function isSentenceDot(text: string, dotIndex: number): boolean {
  if (dotIndex + 1 >= text.length || !/\s/.test(text[dotIndex + 1])) {
    return false;
  }
  const before = text.slice(Math.max(0, dotIndex - 4), dotIndex + 1).toLowerCase();
  if (before.endsWith('e.g.') || before.endsWith('i.e.')) {
    return false;
  }
  return true;
}

function getSentenceBounds(text: string, line: LineInfo, start: number, end: number): { sentStart: number; sentEnd: number } {
  let sentStart = line.start;
  for (let i = start - 1; i >= line.start; i--) {
    const ch = text[i];
    if (ch === ';' || ch === '!' || ch === '?') {
      sentStart = i + 1;
      break;
    }
    if (ch === '.' && isSentenceDot(text, i)) {
      sentStart = i + 1;
      break;
    }
  }

  let sentEnd = line.end;
  for (let i = end; i < line.end; i++) {
    const ch = text[i];
    if (ch === ';' || ch === '!' || ch === '?') {
      sentEnd = i;
      break;
    }
    if (ch === '.' && (i + 1 === line.end || isSentenceDot(text, i))) {
      sentEnd = i;
      break;
    }
  }

  return { sentStart, sentEnd };
}

function isPreferredOccurrence(text: string, lines: LineInfo[], occ: RawMatchOccurrence): boolean {
  const line = findLineForOffset(lines, occ.start);
  if (!line) return false;
  if (line.inPreferredSection) return true;

  let { sentStart, sentEnd } = getSentenceBounds(text, line, occ.start, occ.end);
  if (sentEnd - sentStart > MAX_SENTENCE_WINDOW_CHARS) {
    const half = Math.floor(MAX_SENTENCE_WINDOW_CHARS / 2);
    const mid = Math.floor((occ.start + occ.end) / 2);
    sentStart = Math.max(sentStart, Math.min(occ.start, mid - half));
    sentEnd = Math.min(sentEnd, Math.max(occ.end, mid + half));
  }
  const sentence = text.slice(sentStart, sentEnd);
  const relStart = occ.start - sentStart;
  const relEnd = occ.end - sentStart;

  // 1. Immediate trailing tag like "GraphQL (nice to have)"
  if (TRAILING_PREFERRED_PAREN_RE.test(sentence.slice(relEnd))) {
    return true;
  }

  // 2. Inside parentheses that contain a preferred cue, e.g. "(Docker is a bonus)"
  const parenRanges: Array<{ start: number; end: number; hasCue: boolean }> = [];
  const parenRe = /\([^()]*\)/g;
  let parenMatch: RegExpExecArray | null;
  while ((parenMatch = parenRe.exec(sentence)) !== null) {
    const pStart = parenMatch.index;
    const pEnd = pStart + parenMatch[0].length;
    const hasCue = PREFERRED_CUE_RE.test(parenMatch[0]);
    parenRanges.push({ start: pStart, end: pEnd, hasCue });
    if (hasCue && relStart >= pStart && relEnd <= pEnd) {
      return true;
    }
  }

  // 3. Sentence/clause-level cue after stripping parentheticals with cues (single linear pass)
  const maskRanges: Array<{ start: number; end: number }> = [];
  INLINE_SHORT_PAREN_TAG_RE.lastIndex = 0;
  let inlineTagMatch: RegExpExecArray | null;
  while ((inlineTagMatch = INLINE_SHORT_PAREN_TAG_RE.exec(sentence)) !== null) {
    maskRanges.push({
      start: inlineTagMatch.index,
      end: inlineTagMatch.index + inlineTagMatch[0].length,
    });
  }
  for (const p of parenRanges) {
    if (p.hasCue) {
      maskRanges.push({ start: p.start, end: p.end });
    }
  }

  let maskedSentence = sentence;
  if (maskRanges.length > 0) {
    maskRanges.sort((a, b) => a.start - b.start);
    const chunks: string[] = [];
    let cursor = 0;
    for (const range of maskRanges) {
      if (range.end <= cursor) continue;
      const start = Math.max(range.start, cursor);
      if (start > cursor) {
        chunks.push(sentence.slice(cursor, start));
      }
      chunks.push(' '.repeat(range.end - start));
      cursor = range.end;
    }
    if (cursor < sentence.length) {
      chunks.push(sentence.slice(cursor));
    }
    maskedSentence = chunks.join('');
  }

  // Handle contrast clauses like "TypeScript is required, while GraphQL is preferred"
  const contrastSplitRe = /,\s*(?:while|whereas|although|though)\b/gi;
  let clauseStart = 0;
  let clauseEnd = maskedSentence.length;
  let contrastMatch: RegExpExecArray | null;
  while ((contrastMatch = contrastSplitRe.exec(maskedSentence)) !== null) {
    const boundary = contrastMatch.index;
    if (boundary < relStart) {
      clauseStart = boundary + 1;
    } else if (boundary >= relEnd) {
      clauseEnd = boundary;
      break;
    }
  }

  const clause = maskedSentence.slice(clauseStart, clauseEnd);
  return PREFERRED_CUE_RE.test(clause);
}

function sortSkillItems(items: SkillMatchItem[]): SkillMatchItem[] {
  return items.sort((a, b) => {
    if (a.isPreferredOnly !== b.isPreferredOnly) {
      return a.isPreferredOnly ? 1 : -1;
    }
    if (b.occurrences !== a.occurrences) {
      return b.occurrences - a.occurrences;
    }
    return a.name.localeCompare(b.name);
  });
}

/**
 * Extracts deduplicated canonical skill names from arbitrary text (e.g. resume or job posting).
 */
export function extractSkillsFromText(text: string): string[] {
  const boundedText =
    text && text.length > MAX_ANALYSIS_TEXT_LENGTH ? text.slice(0, MAX_ANALYSIS_TEXT_LENGTH) : text;
  const occurrences = scanText(boundedText, DEFAULT_MATCHER);
  const seenIds = new Set<string>();
  const skills: string[] = [];

  for (const occ of occurrences) {
    if (!seenIds.has(occ.skill.id)) {
      seenIds.add(occ.skill.id);
      skills.push(occ.skill.name);
    }
  }

  return skills;
}

/**
 * Matches a job description against a user's ResumeProfile, returning matched/missing skills,
 * weighted match score (0-100), preferred-only detection, and non-overlapping highlight spans.
 */
export function analyzeJobMatch(jobDescription: string, resume: ResumeProfile): MatchAnalysisResult {
  const analyzedAt = Date.now();
  const boundedJobDescription =
    jobDescription && jobDescription.length > MAX_ANALYSIS_TEXT_LENGTH
      ? jobDescription.slice(0, MAX_ANALYSIS_TEXT_LENGTH)
      : jobDescription;

  if (!boundedJobDescription || !boundedJobDescription.trim()) {
    return {
      score: 0,
      matchedSkills: [],
      missingSkills: [],
      totalJobSkills: 0,
      spans: [],
      analyzedAt,
    };
  }

  const resumeSkills = getAllResumeSkills(resume);
  const resumeSkillIds = new Set<string>();
  const customSkills: SkillDefinition[] = [];
  const seenCustomLower = new Set<string>();

  for (const rawSkill of resumeSkills) {
    if (typeof rawSkill !== 'string') continue;
    const cleanedSkill = stripControlChars(rawSkill).trim();
    if (!cleanedSkill) continue;

    const canonical = normalizeSkillName(cleanedSkill);
    if (canonical) {
      resumeSkillIds.add(canonical.id);
      continue;
    }

    if (cleanedSkill.length > MAX_CUSTOM_SKILL_LENGTH) continue;
    if (customSkills.length >= MAX_CUSTOM_SKILLS) continue;

    const lower = normalizeWhitespace(cleanedSkill);
    if (!lower || seenCustomLower.has(lower)) continue;
    seenCustomLower.add(lower);

    const customId = `custom:${slugifyCustomSkill(lower)}:${simpleHash(lower)}`;
    resumeSkillIds.add(customId);
    customSkills.push({
      id: customId,
      name: cleanedSkill,
      category: 'tools',
      aliases: [lower],
    });
  }

  const matcher = getMatcherForCustomSkills(customSkills);
  const occurrences = scanText(boundedJobDescription, matcher);
  const lines = buildLineInfos(boundedJobDescription);

  interface SkillAccumulator {
    skill: SkillDefinition;
    matchedTerms: Set<string>;
    occurrences: number;
    allPreferred: boolean;
    isMatched: boolean;
  }

  const bySkillId = new Map<string, SkillAccumulator>();
  const spans: TextHighlightSpan[] = [];
  let lastSpanEnd = 0;

  for (const occ of occurrences) {
    if (occ.start < lastSpanEnd) {
      continue;
    }
    lastSpanEnd = occ.end;

    const isMatched = resumeSkillIds.has(occ.skill.id);
    const preferred = isPreferredOccurrence(boundedJobDescription, lines, occ);

    spans.push({
      term: occ.term,
      skillName: occ.skill.name,
      category: occ.skill.category,
      status: isMatched ? 'matched' : 'missing',
      start: occ.start,
      end: occ.end,
    });

    const existing = bySkillId.get(occ.skill.id);
    if (existing) {
      existing.matchedTerms.add(occ.term);
      existing.occurrences += 1;
      existing.allPreferred = existing.allPreferred && preferred;
    } else {
      bySkillId.set(occ.skill.id, {
        skill: occ.skill,
        matchedTerms: new Set([occ.term]),
        occurrences: 1,
        allPreferred: preferred,
        isMatched,
      });
    }
  }

  const matchedSkills: SkillMatchItem[] = [];
  const missingSkills: SkillMatchItem[] = [];

  for (const acc of bySkillId.values()) {
    const item: SkillMatchItem = {
      id: acc.skill.id,
      name: acc.skill.name,
      category: acc.skill.category,
      matchedTerms: Array.from(acc.matchedTerms),
      occurrences: acc.occurrences,
      isPreferredOnly: acc.allPreferred,
    };

    if (acc.isMatched) {
      matchedSkills.push(item);
    } else {
      missingSkills.push(item);
    }
  }

  sortSkillItems(matchedSkills);
  sortSkillItems(missingSkills);

  const totalJobSkills = matchedSkills.length + missingSkills.length;

  let totalWeight = 0;
  let matchedWeight = 0;

  for (const item of matchedSkills) {
    const weight = item.isPreferredOnly ? 0.5 : 1.0;
    totalWeight += weight;
    matchedWeight += weight;
  }
  for (const item of missingSkills) {
    const weight = item.isPreferredOnly ? 0.5 : 1.0;
    totalWeight += weight;
  }

  const score =
    totalJobSkills === 0 || totalWeight === 0
      ? 0
      : Math.min(100, Math.max(0, Math.round((matchedWeight / totalWeight) * 100)));

  return {
    score,
    matchedSkills,
    missingSkills,
    totalJobSkills,
    spans,
    analyzedAt,
  };
}
