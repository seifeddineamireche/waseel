import { ConfigurationError, MessageInputError } from './errors.js';

export interface NormalizePhoneOptions {
  /**
   * Country calling code, digits only and without a plus sign (for example '966'). Used only for
   * national numbers: those written with a leading 0, such as 0501234567, and those whose length
   * is given in `nationalNumberLength`. waseel never guesses a country.
   */
  defaultCountryCode?: string;
  /**
   * How many digits a national number has, not counting a leading 0 that is only dialled inside
   * the country: 9 for 0501234567 in Saudi Arabia, `[8, 9]` where landlines are shorter. Needs
   * `defaultCountryCode`. When it is set:
   * - a number of that length with no plus sign, 00 or leading 0 (such as 501234567) is national.
   *   Without this option it is read as an international number, which gives a wrong number;
   * - a national number of any other length is refused.
   *
   * A number from another country that has the same length and no plus sign is read as national too.
   */
  nationalNumberLength?: number | readonly number[];
}

// Arabic-Indic digits (U+0660-U+0669) and Extended Arabic-Indic / Persian digits (U+06F0-U+06F9).
const NON_ASCII_DIGIT_RX = /[\u0660-\u0669\u06F0-\u06F9]/g;
// Invisible direction marks that appear when a number is pasted from right-to-left text.
const DIRECTION_MARKS_RX = /[\u200E\u200F\u061C\u202A-\u202E\u2066-\u2069]/g;
// After digit mapping, only digits and common separators may remain.
const ALLOWED_RX = /^\+?[0-9\s\-().\u00A0]*$/;

/**
 * Country calling codes where a 0 in front of a number is only dialled inside the country, and no
 * number starts with a single 0. So in +213 0550123456 the 0 is always a mistake. Derived from the
 * libphonenumber metadata (national prefix 0, and no number pattern that starts with one 0).
 */
const TRUNK_ZERO_CODES = new Set(
  (
    '20 27 31 32 33 40 41 43 44 46 49 51 53 54 55 57 58 60 61 62 63 64 66 81 82 84 86 90 91 92 93 94 95 98 ' +
    '211 212 213 218 231 232 233 234 243 249 251 252 254 255 256 260 261 262 263 264 265 291 353 355 358 359 ' +
    '370 373 374 377 380 381 382 383 385 386 387 389 421 423 508 590 591 593 594 595 596 598 686 850 855 856 ' +
    '880 886 961 962 963 964 966 967 970 971 972 976 977 994 995 996'
  ).split(' ')
);

/**
 * Country calling codes where a leading 0 is part of the number itself and is dialled from abroad
 * too: Italy and Vatican City (landlines), Côte d'Ivoire, Burkina Faso, Benin, Congo, San Marino
 * and Tajikistan. Same source.
 */
const ZERO_IN_NUMBER_CODES = new Set(['39', '225', '226', '229', '242', '378', '992']);

/** The calling code in `codes` that `digits` starts with. No calling code is a prefix of another. */
function leadingCode(digits: string, codes: ReadonlySet<string>): string | undefined {
  return [2, 3].map((length) => digits.slice(0, length)).find((code) => codes.has(code));
}

/** The calling code when the digits are that code, then a 0 that no number there can start with. */
function codeBeforeTrunkZero(digits: string): string | undefined {
  const code = leadingCode(digits, TRUNK_ZERO_CODES);
  return code !== undefined && /^0[1-9]/.test(digits.slice(code.length)) ? code : undefined;
}

function toAsciiDigits(text: string): string {
  return text.replace(NON_ASCII_DIGIT_RX, (ch) => {
    const code = ch.charCodeAt(0);
    return String(code >= 0x06f0 ? code - 0x06f0 : code - 0x0660);
  });
}

function digitsOf(text: string): string {
  return text.replace(/[^0-9]/g, '');
}

/** Digits of an international number, from the text after its + or 00: the country code comes first. */
function internationalDigits(text: string): string {
  const written = digitsOf(text);
  // "+966 (0) 50 123 4567": the bracketed 0 is dialled only inside the country.
  const unbracketed = text.replace(/\(\s*0\s*\)/g, '');
  if (unbracketed === text) {
    const code = codeBeforeTrunkZero(written);
    return code === undefined ? written : code + written.slice(code.length + 1);
  }
  const code = leadingCode(written, ZERO_IN_NUMBER_CODES);
  if (code === undefined) return internationalDigits(unbracketed);
  if (code === '39' && written.startsWith('03', 2)) {
    throw new MessageInputError([
      'the bracketed 0 is ambiguous in an Italian number: landlines keep it and mobile numbers do not, so write the number without brackets'
    ]);
  }
  return written;
}

function checkOptions(options: NormalizePhoneOptions): readonly number[] {
  const { defaultCountryCode, nationalNumberLength } = options;
  if (defaultCountryCode !== undefined && !/^[1-9][0-9]{0,2}$/.test(defaultCountryCode)) {
    throw new ConfigurationError(
      'defaultCountryCode must be 1 to 3 digits without a plus sign or leading zero (for example "966")'
    );
  }
  if (nationalNumberLength === undefined) return [];
  if (defaultCountryCode === undefined) {
    throw new ConfigurationError('nationalNumberLength needs defaultCountryCode');
  }
  const lengths = typeof nationalNumberLength === 'number' ? [nationalNumberLength] : nationalNumberLength;
  if (!Array.isArray(lengths) || lengths.length === 0 || !lengths.every((n) => Number.isInteger(n) && n >= 4 && n <= 14)) {
    throw new ConfigurationError('nationalNumberLength must be a whole number from 4 to 14, or a non-empty list of them');
  }
  return lengths;
}

/**
 * Normalizes a phone number to digits only, with the country code and without a plus sign. This is
 * the form of `wa_id` in WhatsApp's answers and webhooks, so it can be compared with them.
 * WhatsAppClient adds the plus sign when it sends.
 *
 * Accepted: `+966 50 123 4567`, `00966501234567`, `966-50-123-4567`, `(966) 50 123 4567`, and the
 * same written with Arabic-Indic or Persian digits.
 *
 * - A leading `+` or `00` marks an international number. In countries where a leading 0 is only
 *   dialled inside the country, a 0 left after the country code is dropped: `+966 0501234567` and
 *   `+966 (0) 50 123 4567` both give 966501234567. Where the 0 is part of the number (Italian
 *   landlines, Côte d'Ivoire and others) it is kept.
 * - A number with a single leading 0 is national and needs `defaultCountryCode`. The 0 is dropped,
 *   except where it is part of the number. Without `defaultCountryCode` this throws.
 * - Any other number is taken as already starting with its country code, unless its length is one
 *   of `nationalNumberLength`.
 * - The result must be 8 to 15 digits (the E.164 maximum is 15) and must not start with 0.
 *
 * Throws MessageInputError for bad input and ConfigurationError for a bad option.
 * This function checks the shape only; it cannot know whether the number exists.
 */
export function normalizePhone(input: string, options: NormalizePhoneOptions = {}): string {
  if (typeof input !== 'string') {
    throw new MessageInputError(['phone number must be a string']);
  }
  const defaultCode = options.defaultCountryCode;
  const nationalLengths = checkOptions(options);

  const text = toAsciiDigits(input.replace(DIRECTION_MARKS_RX, '')).trim();
  if (text === '') throw new MessageInputError(['phone number is empty']);
  if (!ALLOWED_RX.test(text)) {
    throw new MessageInputError(['phone number contains characters other than digits, spaces and - ( ) . +']);
  }

  const written = digitsOf(text);
  let digits: string;
  if (text.startsWith('+')) {
    digits = internationalDigits(text);
  } else if (written.startsWith('00')) {
    digits = internationalDigits(text.replace(/^[^0-9]*0[^0-9]*0/, ''));
  } else if (written.startsWith('0')) {
    if (defaultCode === undefined) {
      throw new MessageInputError([
        'national number with a leading 0 needs defaultCountryCode (or write it with + and the country code)'
      ]);
    }
    const national = ZERO_IN_NUMBER_CODES.has(defaultCode) ? written : written.slice(1);
    if (nationalLengths.length > 0 && !nationalLengths.includes(national.length)) {
      throw new MessageInputError([
        `national number must have ${nationalLengths.join(' or ')} digits, got ${national.length}`
      ]);
    }
    digits = defaultCode + national;
  } else if (/[0-9][^0-9]*\(\s*0\s*\)/.test(text)) {
    // "966 (0) 50 123 4567": only a number with its country code is written this way.
    digits = internationalDigits(text);
  } else if (defaultCode === undefined) {
    digits = written;
  } else if (nationalLengths.includes(written.length)) {
    digits = defaultCode + written;
  } else {
    const code = codeBeforeTrunkZero(written);
    if (code !== undefined) {
      throw new MessageInputError([
        `a number without + is read as international, but no number has a 0 after country code ${code}: ` +
          'write it with +, or set nationalNumberLength if it is a national number without its leading 0'
      ]);
    }
    digits = written;
  }

  if (digits.startsWith('0')) {
    throw new MessageInputError(['phone number must not start with 0 after the country code']);
  }
  if (digits.length < 8 || digits.length > 15) {
    throw new MessageInputError([`phone number must have 8 to 15 digits, got ${digits.length}`]);
  }
  return digits;
}
