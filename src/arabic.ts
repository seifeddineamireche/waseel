import { ConfigurationError } from './errors.js';

// Diacritics in their isolated presentation forms, found in text copied from PDFs. NFKC would turn
// each one into a space and a mark, and so split the word.
const ISOLATED_MARKS_RX = /[\uFC5E-\uFC63\uFE70-\uFE7F]/g;
// Marks after the first 30 on one letter. NFKC sorts the marks of a letter, and a long run of them
// can block the process. 30 is the limit of Unicode's Stream-Safe Text Format:
// https://www.unicode.org/reports/tr15/#Stream_Safe_Text_Format
// U+FF9E and U+FF9F, the halfwidth Japanese sound marks, count as letters until NFKC makes them marks.
const EXCESS_MARKS_RX = /([\p{M}\uFF9E\uFF9F]{30})[\p{M}\uFF9E\uFF9F]+/gu;
// Every Arabic combining mark (diacritics and Quranic signs), tatweel U+0640, and the small waw and
// yeh of Quranic text, U+06E5 and U+06E6.
const MARKS_RX = /[\u0640\u06E5\u06E6]|(?=\p{Script_Extensions=Arabic})\p{M}/gu;
// Characters that show nothing by themselves (soft hyphen, zero-width and direction marks, BOM, the
// variation selector after an emoji such as ❤️) and the square drawn around the digit of 1️⃣.
const INVISIBLE_RX = /\p{Default_Ignorable_Code_Point}|\u20E3/gu;
const DIGIT_RX = /[\u0660-\u0669\u06F0-\u06F9]/g;
// Three or more of the same letter are emphasis: "السعررر". Latin letters stay, because XXL and XXXL are two sizes.
const EMPHASIS_RX = /((?=\p{L})\p{Script=Arabic})\1{2,}/gu;
// Three or more ي or و that come from ئ or ؤ, as in "شيئين" and "يؤوون". One of them would be another word: "شين".
const HAMZA_RUN_RX = /([\u064A\u0648])\1{2,}/g;
// Where a number touches an Arabic word, as in "مقاس42". In Arabizi, as in "ch7al", a digit is a letter.
const NUMBER_EDGE_RX = /(?<=(?=\p{L})\p{Script=Arabic})(?=[0-9])|(?<=[0-9])(?=(?=\p{L})\p{Script=Arabic})/gu;
// Everything that is not a letter, combining mark, number or whitespace.
const PUNCT_RX = /[^\p{L}\p{M}\p{N}\s]/gu;
// Marks with no letter before them, such as the accent typed as an apostrophe in "l´adresse".
const STRAY_MARKS_RX = /(^|\s)\p{M}+/gu;

/**
 * Normalizes text for keyword matching. Steps, in order:
 * 1. NFKC (also turns Arabic presentation forms into base letters).
 * 2. Removes invisible characters (soft hyphen, zero-width and direction marks, BOM, the variation
 *    selector of emoji) and the keycap of 1️⃣, which becomes 1.
 * 3. Removes Arabic diacritics and Quranic marks, and tatweel U+0640.
 * 4. Folds alef variants أ إ آ ٱ to ا; ى to ي; ة to ه; ؤ to و; ئ to ي; and the letters that Persian, Urdu
 *    and Kurdish keyboards type in Arabic text: ی to ي; ک and ڪ to ك; and ھ ہ ۂ ۃ ە ۀ to ه.
 * 5. Leaves one of an Arabic letter that is repeated three times or more for emphasis: "السعررر". It leaves
 *    two where a ئ or ؤ is among them, as in "شيئين", which is a correct word.
 * 6. Turns Arabic-Indic (U+0660-U+0669) and Persian (U+06F0-U+06F9) digits into 0-9, and puts a space
 *    between a number and an Arabic word that touch: "مقاس42".
 * 7. Lower-cases (Latin letters and any other cased script).
 * 8. Replaces every other character that is not a letter, mark, number or whitespace
 *    (including Arabic ، ؛ ؟ and emoji) with a space.
 * 9. Collapses whitespace and trims.
 *
 * The folds are lossy on purpose: they make "مرحبًا", "مرحبا" and "مَرحَبا" equal, and "فاتورة" equal
 * to "فاتوره". Do not use the result for display. A ء on the line stays, because without it a word can become
 * another. So "دواء" and "دوا", or "بطيء" and "بطئ", are two keywords.
 */
export function normalizeArabic(text: string): string {
  return String(text ?? '')
    .replace(ISOLATED_MARKS_RX, '')
    .replace(EXCESS_MARKS_RX, '$1')
    .normalize('NFKC')
    .replace(INVISIBLE_RX, '')
    .replace(MARKS_RX, '')
    .replace(/[\u0622\u0623\u0625\u0671]/g, '\u0627')
    .replace(/\u0649/g, '\u064A')
    .replace(/\u0629/g, '\u0647')
    .replace(/\u06CC/g, '\u064A')
    .replace(/[\u06A9\u06AA]/g, '\u0643')
    .replace(/[\u06BE\u06C0-\u06C3\u06D5]/g, '\u0647')
    .replace(EMPHASIS_RX, '$1')
    .replace(/\u0624/g, '\u0648')
    .replace(/\u0626/g, '\u064A')
    .replace(HAMZA_RUN_RX, '$1$1')
    .replace(DIGIT_RX, (ch) => {
      const code = ch.charCodeAt(0);
      return String(code >= 0x06f0 ? code - 0x06f0 : code - 0x0660);
    })
    .replace(NUMBER_EDGE_RX, ' ')
    .toLowerCase()
    .replace(PUNCT_RX, ' ')
    .replace(STRAY_MARKS_RX, '$1')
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
  match?: KeywordMatchMode | undefined;
  /**
   * Also match the keyword when Arabic letters are written attached in front of it: و or ف ("and",
   * "so"), then ب or ل ("with", "for"), then the article ال, where ل + ال is written لل. With this,
   * "السعر" also matches "والسعر", "بالسعر" and "للسعر", and "سعر" matches those and "بسعر" too. For a
   * phrase, the letters are allowed in front of its first word. Off by default.
   *
   * It cannot tell an attached letter from the first letter of another word: "كرة" (ball) also
   * matches "بكرة" (tomorrow), and "كم" matches "مرحبا بكم". So use it only for a keyword that does not
   * become another word with و ف ب ل in front, and list the forms you want for the others.
   */
  attachedLetters?: boolean | undefined;
}

export interface KeywordMatch {
  rule: KeywordRule;
  /** The keyword as written in the rule (not normalized). */
  keyword: string;
}

const MODES: readonly string[] = ['word', 'exact', 'prefix'];

// و, ف, then ب or ل, then ال, each one optional. ل + ال is written لل.
const ATTACHED_RX = /^\u0648?\u0641?(?:\u0644\u0644|[\u0628\u0644]?(?:\u0627\u0644)?)$/;
const ATTACHED_CONJUNCTION_RX = /^\u0648?\u0641?$/;

/** A keyword, prepared once for matching. */
interface PreparedKeyword {
  raw: string;
  normalized: string;
  /** Starts with the article ال. In أل, إل and آل the alef belongs to the word, as in آلة. */
  hasArticle: boolean;
}

function prepareKeyword(raw: string): PreparedKeyword {
  const normalized = normalizeArabic(raw);
  const startsWithHamza = /^\P{L}*[\u0622\u0623\u0625]/u.test(String(raw).normalize('NFKC'));
  return { raw, normalized, hasArticle: normalized.startsWith('\u0627\u0644') && !startsWithHamza };
}

/** Whether `word` is `keyword`, alone or with attached letters in front (see KeywordRule.attachedLetters). */
function isWordWithAttachedLetters(word: string, keyword: string, hasArticle: boolean): boolean {
  if (word.endsWith(keyword) && ATTACHED_RX.test(word.slice(0, word.length - keyword.length))) return true;
  // A keyword with its article drops the ا after ل: للسعر. Before another ل one is dropped too: للبن, لله.
  const noun = keyword.slice(2);
  // No noun has a single letter: this is a word like آلة or آلي, typed without its hamza or madda.
  if (!hasArticle || noun.length < 2) return false;
  const joined = (noun.startsWith('\u0644') ? '\u0644' : '\u0644\u0644') + noun;
  return word.endsWith(joined) && ATTACHED_CONJUNCTION_RX.test(word.slice(0, word.length - joined.length));
}

// Matching works on normalized strings split on single spaces, so the boundaries are spaces and
// follow Unicode letters. No regex \b is used: it is ASCII-only and wrong for Arabic.
function matchesNormalized(text: string, prepared: PreparedKeyword, mode: KeywordMatchMode, attachedLetters: boolean): boolean {
  const keyword = prepared.normalized;
  if (keyword === '') return false;
  if (attachedLetters) {
    const words = text.split(' ');
    const [first = '', ...rest] = keyword.split(' ');
    const lastStart = mode === 'word' ? words.length - rest.length - 1 : 0;
    if (mode === 'exact' && words.length !== rest.length + 1) return false;
    for (let i = 0; i <= lastStart; i++) {
      if (!isWordWithAttachedLetters(words[i] ?? '', first, prepared.hasArticle)) continue;
      if (rest.every((word, j) => words[i + 1 + j] === word)) return true;
    }
    return false;
  }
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
  for (const rule of rules) {
    const mode = rule.match ?? 'word';
    const attachedLetters = rule.attachedLetters === true;
    for (const keyword of rule.keywords) {
      if (matchesNormalized(normalized, prepareKeyword(keyword), mode, attachedLetters)) return { rule, keyword };
    }
  }
  return undefined;
}

/**
 * Validates the rules once and returns a function that matches text against them (same behavior
 * as matchKeywords). Throws ConfigurationError for an empty or duplicate id, an empty keyword
 * list, a keyword that is empty after normalization, an unknown match mode, or an attachedLetters
 * that is not a boolean.
 */
export function createKeywordRouter(rules: KeywordRule[]): (text: string) => KeywordMatch | undefined {
  const problems: string[] = [];
  const seen = new Set<string>();
  const compiled: {
    rule: KeywordRule;
    mode: KeywordMatchMode;
    attachedLetters: boolean;
    keywords: PreparedKeyword[];
  }[] = [];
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
    if (rule.attachedLetters !== undefined && typeof rule.attachedLetters !== 'boolean') {
      problems.push(`${label}: attachedLetters must be true or false`);
    }
    if (!Array.isArray(rule.keywords) || rule.keywords.length === 0) {
      problems.push(`${label}: keywords is empty`);
      continue;
    }
    const keywords = Array.from(rule.keywords, prepareKeyword);
    for (const { raw, normalized } of keywords) {
      if (normalized === '') problems.push(`${label}: keyword "${String(raw)}" is empty after normalization`);
    }
    compiled.push({ rule, mode, attachedLetters: rule.attachedLetters === true, keywords });
  }
  if (problems.length > 0) {
    throw new ConfigurationError(`Invalid keyword rules: ${problems.join('; ')}`);
  }
  return (text: string): KeywordMatch | undefined => {
    const normalized = normalizeArabic(text);
    for (const { rule, mode, attachedLetters, keywords } of compiled) {
      for (const keyword of keywords) {
        if (matchesNormalized(normalized, keyword, mode, attachedLetters)) return { rule, keyword: keyword.raw };
      }
    }
    return undefined;
  };
}
