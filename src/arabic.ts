import { ConfigurationError } from './errors.js';

// Diacritics U+064B-U+065F (fathatan ... wavy hamza below) and superscript alef U+0670, plus tatweel U+0640.
const MARKS_RX = /[\u064B-\u065F\u0670\u0640]/g;
// Invisible characters that would otherwise split a word: soft hyphen, Arabic letter mark,
// zero-width and direction marks, word joiner, BOM.
const INVISIBLE_RX = /[\u00AD\u061C\u200B-\u200F\u202A-\u202E\u2060\u2066-\u2069\uFEFF]/g;
const DIGIT_RX = /[\u0660-\u0669\u06F0-\u06F9]/g;
// Everything that is not a letter, combining mark, number or whitespace.
const PUNCT_RX = /[^\p{L}\p{M}\p{N}\s]/gu;

/**
 * Normalizes text for keyword matching. Steps, in order:
 * 1. NFKC (also turns Arabic presentation forms into base letters).
 * 2. Removes invisible characters (soft hyphen, zero-width, direction marks, BOM).
 * 3. Removes diacritics U+064B-U+065F and U+0670, and tatweel U+0640.
 * 4. Folds alef variants أ إ آ ٱ to ا; ى to ي; ة to ه; ؤ to و; ئ to ي.
 * 5. Turns Arabic-Indic (U+0660-U+0669) and Persian (U+06F0-U+06F9) digits into 0-9.
 * 6. Lower-cases (Latin letters and any other cased script).
 * 7. Replaces every other character that is not a letter, mark, number or whitespace
 *    (including Arabic ، ؛ ؟) with a space.
 * 8. Collapses whitespace and trims.
 *
 * The folds are lossy on purpose: they make "مرحبًا", "مرحبا" and "مَرحَبا" equal, and "فاتورة" equal
 * to "فاتوره". Do not use the result for display.
 */
export function normalizeArabic(text: string): string {
  return String(text ?? '')
    .normalize('NFKC')
    .replace(INVISIBLE_RX, '')
    .replace(MARKS_RX, '')
    .replace(/[\u0622\u0623\u0625\u0671]/g, '\u0627')
    .replace(/\u0649/g, '\u064A')
    .replace(/\u0629/g, '\u0647')
    .replace(/\u0624/g, '\u0648')
    .replace(/\u0626/g, '\u064A')
    .replace(DIGIT_RX, (ch) => {
      const code = ch.charCodeAt(0);
      return String(code >= 0x06f0 ? code - 0x06f0 : code - 0x0660);
    })
    .toLowerCase()
    .replace(PUNCT_RX, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export type KeywordMatchMode = 'word' | 'exact' | 'prefix';

export interface KeywordRule {
  /** Unique, non-empty identifier of the rule. */
  id: string;
  /** Keywords or phrases. Each one must be non-empty after normalizeArabic. */
  keywords: string[];
  /**
   * 'word' (default): the keyword is a whole word, or a phrase of whole words, anywhere in the
   * text. It is never matched inside a longer word, so "سعر" does not match "اسعار" or "السعر".
   * List each form you want ("سعر", "السعر", "اسعار") as its own keyword.
   * 'exact': the whole message equals the keyword.
   * 'prefix': the message starts with the keyword, as whole words.
   */
  match?: KeywordMatchMode;
}

export interface KeywordMatch {
  rule: KeywordRule;
  /** The keyword as written in the rule (not normalized). */
  keyword: string;
}

const MODES: readonly string[] = ['word', 'exact', 'prefix'];

// Matching works on normalized strings split on single spaces, so the boundaries are spaces and
// follow Unicode letters. No regex \b is used: it is ASCII-only and wrong for Arabic.
function matchesNormalized(text: string, keyword: string, mode: KeywordMatchMode): boolean {
  if (text === '' || keyword === '') return false;
  switch (mode) {
    case 'exact':
      return text === keyword;
    case 'prefix':
      return text === keyword || text.startsWith(`${keyword} `);
    case 'word':
      return ` ${text} `.includes(` ${keyword} `);
  }
}

/**
 * Returns the first rule (in array order) with a keyword that matches the text, after both sides
 * go through normalizeArabic, with the keyword that matched. Keywords that are empty after
 * normalization never match. Use createKeywordRouter to validate rules once.
 */
export function matchKeywords(text: string, rules: KeywordRule[]): KeywordMatch | undefined {
  const normalized = normalizeArabic(text);
  if (normalized === '') return undefined;
  for (const rule of rules) {
    const mode = rule.match ?? 'word';
    for (const keyword of rule.keywords) {
      if (matchesNormalized(normalized, normalizeArabic(keyword), mode)) return { rule, keyword };
    }
  }
  return undefined;
}

/**
 * Validates the rules once and returns a function that matches text against them (same behavior
 * as matchKeywords). Throws ConfigurationError for an empty or duplicate id, an empty keyword
 * list, a keyword that is empty after normalization, or an unknown match mode.
 */
export function createKeywordRouter(rules: KeywordRule[]): (text: string) => KeywordMatch | undefined {
  const problems: string[] = [];
  const seen = new Set<string>();
  const compiled: { rule: KeywordRule; mode: KeywordMatchMode; keywords: { raw: string; normalized: string }[] }[] = [];
  if (!Array.isArray(rules)) throw new ConfigurationError('Invalid keyword rules: rules must be an array');
  for (const [index, rule] of rules.entries()) {
    const label = `rule ${index}`;
    if (typeof rule !== 'object' || rule === null) {
      problems.push(`${label}: rule is not an object`);
      continue;
    }
    if (typeof rule.id !== 'string' || rule.id.trim() === '') problems.push(`${label}: id is empty`);
    else if (seen.has(rule.id)) problems.push(`${label}: duplicate id "${rule.id}"`);
    else seen.add(rule.id);
    const mode = rule.match ?? 'word';
    if (!MODES.includes(mode)) problems.push(`${label}: unknown match mode "${String(mode)}"`);
    if (!Array.isArray(rule.keywords) || rule.keywords.length === 0) {
      problems.push(`${label}: keywords is empty`);
      continue;
    }
    const keywords: { raw: string; normalized: string }[] = [];
    for (const raw of rule.keywords) {
      const normalized = normalizeArabic(raw);
      if (normalized === '') problems.push(`${label}: keyword "${String(raw)}" is empty after normalization`);
      keywords.push({ raw, normalized });
    }
    compiled.push({ rule, mode, keywords });
  }
  if (problems.length > 0) {
    throw new ConfigurationError(`Invalid keyword rules: ${problems.join('; ')}`);
  }
  return (text: string): KeywordMatch | undefined => {
    const normalized = normalizeArabic(text);
    if (normalized === '') return undefined;
    for (const { rule, mode, keywords } of compiled) {
      for (const keyword of keywords) {
        if (matchesNormalized(normalized, keyword.normalized, mode)) return { rule, keyword: keyword.raw };
      }
    }
    return undefined;
  };
}
