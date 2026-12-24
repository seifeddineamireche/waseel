import { ConfigurationError, MessageInputError } from './errors.js';

export interface NormalizePhoneOptions {
  /**
   * Country calling code, digits only and without a plus sign (for example '966'). Used only for
   * national numbers: those written with a leading 0, such as 0501234567, and those whose length
   * is given in `nationalNumberLength`. waseel never guesses a country.
   */
  defaultCountryCode?: string | undefined;
  /**
   * How many digits a national number has, not counting a leading 0 that is only dialled inside
   * the country: 9 for 0501234567 in Saudi Arabia. Needs `defaultCountryCode`. Give every length that
   * your numbers have, such as `[8, 9]` where landlines are shorter. When it is set:
   * - a number of that length with no plus sign, 00 or leading 0 (such as 501234567) is national.
   *   Without this option, or with a length that is not given here, it is read as an international
   *   number, which gives a wrong number. So set it wherever national numbers are written without a 0,
   *   as in Tunisia, Qatar, Kuwait or Spain;
   * - the 8 that is dialled before national numbers in Russia, Kazakhstan, Belarus and Turkmenistan, and
   *   in older lists from Lithuania, is dropped: with '7' and 10, 8 912 345-67-89 gives 79123456789;
   * - a number with a leading 0 and any other length is refused, such as 0971501234567, where 00971 or
   *   +971 was meant.
   *
   * A number from another country that has the same length and no plus sign is read as national too. A
   * number that can be national or start with `defaultCountryCode`, each with a length in the list, is
   * refused: with '62' and `[9, 10, 11]`, 62812345678 has 11 digits, and 9 after the 62.
   */
  nationalNumberLength?: number | readonly number[] | undefined;
}

// Arabic-Indic digits (U+0660-U+0669) and Extended Arabic-Indic / Persian digits (U+06F0-U+06F9).
const NON_ASCII_DIGIT_RX = /[\u0660-\u0669\u06F0-\u06F9]/g;
// Characters that show nothing, such as the direction marks in a number copied from right-to-left text
// and the zero-width space of web pages.
const INVISIBLE_RX = /\p{Default_Ignorable_Code_Point}/gu;
// After digit mapping, only digits and common separators may remain.
const ALLOWED_RX = /^\+?[0-9\s\-().\u00A0]*$/;
/**
 * "966501234567.0" or "966 50 123 4567.0", as a spreadsheet writes a number. Where people put dots between
 * the groups, as in "+33 1.23.45.67.00", there are several, or fewer digits stand together before the last one.
 */
const DECIMAL_RX = /^[^.]*\.0$|[0-9]{7}\.0+$/;
/** Far more than any way of writing 15 digits. It keeps the work on a hostile input small. */
const MAX_INPUT_LENGTH = 200;

/**
 * Country calling codes where a 0 in front of a number is only dialled inside the country, and no
 * number starts with a single 0. So in +213 0550123456 the 0 is always a mistake. Derived from the
 * libphonenumber metadata (national prefix 0, or 80 in Belarus, and no number pattern that starts with
 * one 0). Two of them need the care that withoutTrunkZero takes: Hungary (36) and Rwanda (250).
 */
const TRUNK_ZERO_CODES = new Set(
  (
    '20 27 31 32 33 36 40 41 43 44 46 49 51 53 54 55 57 58 60 61 62 63 64 66 81 82 84 86 90 91 92 93 94 95 98 ' +
    '211 212 213 218 231 232 233 234 243 249 250 251 252 254 255 256 260 261 262 263 264 265 291 353 355 358 359 ' +
    '370 373 374 375 377 380 381 382 383 385 386 387 389 421 423 508 590 591 593 594 595 596 598 686 850 855 856 ' +
    '880 886 961 962 963 964 966 967 970 971 972 976 977 994 995 996'
  ).split(' ')
);

/**
 * Country calling codes where a leading 0 is part of the number itself and is dialled from abroad
 * too, with the shape of the numbers that have one. Same source.
 */
const ZERO_IN_NUMBER = new Map([
  ['39', /^0[124-9]/], // Italy and Vatican City: landlines. 03 is also how a mobile with a stray 0 looks.
  ['225', /^0\d{9}$/], // Côte d'Ivoire
  ['226', /^0\d{7}$/], // Burkina Faso
  ['229', /^0\d{9}$/], // Benin
  ['242', /^0\d{8}$/], // Congo
  ['378', /^0549/], // San Marino
  ['992', /^0\d{8}$/] // Tajikistan
]);

/** What is dialled before a national number in the countries where that does not start with a 0. Same source. */
const NATIONAL_PREFIX_8 = new Map([
  ['7', '8'], // Russia and Kazakhstan
  ['375', '80'], // Belarus
  ['370', '8'], // Lithuania, which now dials 0
  ['993', '8'] // Turkmenistan
]);
/** The same prefix left after the country code. No number there has as many digits as it makes with one. */
const PREFIX_8_AFTER_CODE_RX = /^(?:(7)8(?=\d{10}$)|(375)80(?=\d{9}$)|(370|993)8(?=\d{8}$))/;

/** The calling code in `codes` that `digits` starts with. No calling code is a prefix of another. */
function leadingCode(digits: string, codes: { has(code: string): boolean }): string | undefined {
  return [2, 3].map((length) => digits.slice(0, length)).find((code) => codes.has(code));
}

/** A national number of country `code` without the 0 that is only dialled inside the country. */
function withoutTrunkZero(code: string, national: string): string {
  if (code === '36' && national.startsWith('06')) return national.slice(2); // Hungary dials 06, not 0.
  if (ZERO_IN_NUMBER.has(code) || (code === '250' && national.startsWith('06'))) return national; // Rwanda: 06 is a landline.
  return national.replace(/^0(?=[1-9])/, '');
}

/** The calling code when the digits are that code, then a 0 that no number there can start with. */
function codeBeforeTrunkZero(digits: string): string | undefined {
  const code = leadingCode(digits, TRUNK_ZERO_CODES);
  if (code === undefined) return undefined;
  const national = digits.slice(code.length);
  return withoutTrunkZero(code, national) === national ? undefined : code;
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
    if (code !== undefined) return code + withoutTrunkZero(code, written.slice(code.length));
    return written.replace(PREFIX_8_AFTER_CODE_RX, '$1$2$3');
  }
  const code = leadingCode(written, ZERO_IN_NUMBER);
  if (code !== undefined && ZERO_IN_NUMBER.get(code)?.test(written.slice(code.length))) return written;
  if (code === '39') {
    throw new MessageInputError([
      'the bracketed 0 is ambiguous in an Italian number: landlines keep it and mobile numbers do not, so write the number without brackets'
    ]);
  }
  return internationalDigits(unbracketed);
}

/** What is wrong with a number that was written with 0 or 00 in front and has a length that its country does not know. */
function wrongPrefix(digits: string, written: string, defaultCode: string | undefined): string | undefined {
  if (!written.startsWith('0')) return undefined;
  // In "0011 966 50 123 4567", the 11 after the 00 would be read as country code 1.
  if (digits.startsWith('1') && !/^1[2-9]\d{9}$/.test(digits)) {
    return 'country code 1 has 10 digits after it. A number from elsewhere starts with + and its own country code, not with 011, 0011 or 001';
  }
  // 0966501234567. A national number can start with the digits of its country code, but then it is shorter.
  if (!written.startsWith('00') && digits.startsWith(`${defaultCode}${defaultCode}`) && digits.length > 13) {
    return `a number that starts with one 0 is national: write + or 00 before country code ${defaultCode}`;
  }
  return undefined;
}

function checkOptions(options: NormalizePhoneOptions): readonly number[] {
  const { defaultCountryCode, nationalNumberLength } = options;
  if (
    defaultCountryCode !== undefined &&
    (typeof defaultCountryCode !== 'string' || !/^[1-9][0-9]{0,2}$/.test(defaultCountryCode))
  ) {
    throw new ConfigurationError(
      'defaultCountryCode must be a string of 1 to 3 digits without a plus sign or leading zero (for example "966")'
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
 * the form of `wa_id` in WhatsApp's answers and webhooks. The value can still differ: Meta says that
 * the Cloud API may change the prefix of numbers from Brazil and Mexico. So to recognize a customer
 * later, store the `waId` that a send or a webhook gave you.
 * https://developers.facebook.com/documentation/business-messaging/whatsapp/messages/send-messages
 * WhatsAppClient adds the plus sign when it sends.
 * The 15 that is dialled before mobile numbers in Argentina stays: write +54 9 and the area code instead.
 *
 * Accepted: `+966 50 123 4567`, `00966501234567`, `966-50-123-4567`, `966.50.123.4567`,
 * `(+966) 50 123 4567`, `966501234567+` as people type it in right-to-left text, and the same written with
 * Arabic-Indic or Persian digits, or with another kind of dash. `966501234567.0` is refused: a spreadsheet
 * saved it as a number, which also loses a leading 0 or +.
 *
 * - A leading `+` or `00` marks an international number. In countries where a leading 0 is only
 *   dialled inside the country, a 0 left after the country code is dropped: `+966 0501234567` and
 *   `+966 (0) 50 123 4567` both give 966501234567. Where the 0 is part of the number (Italian
 *   landlines, Côte d'Ivoire and others) it is kept.
 * - A number with a single leading 0 is national and needs `defaultCountryCode`. The 0 is dropped,
 *   except where it is part of the number. Without `defaultCountryCode` this throws.
 * - Any other number is taken as already starting with its country code, unless its length is one
 *   of `nationalNumberLength`. With that option, `966 0501234567` loses its 0 too.
 * - The result must be 8 to 15 digits (the E.164 maximum is 15) and must not start with 0.
 *
 * Throws MessageInputError for bad input and ConfigurationError for a bad option.
 * This function checks the shape only; it cannot know whether the number exists.
 */
export function normalizePhone(input: string, options: NormalizePhoneOptions = {}): string {
  if (typeof input !== 'string') {
    throw new MessageInputError(['phone number must be a string']);
  }
  // Only what looks like a country. A caller such as map() or a setter of Mongoose gives an index or the earlier value there.
  if (typeof options === 'string' && /^(?:\+?\d{1,4}|[a-z]{2})$/i.test(options)) {
    throw new ConfigurationError("the options must be an object, such as { defaultCountryCode: '966' }");
  }
  options ??= {}; // null from a database: no options, as everywhere else
  const defaultCode = options.defaultCountryCode;
  const nationalLengths = checkOptions(options);

  const text = toAsciiDigits(input.replace(INVISIBLE_RX, ''))
    .replace(/\p{Pd}/gu, '-') // the other dashes, common in numbers copied from a page or a document
    .trim()
    .replace(/^\(\s*\+/, '+(') // (+966) 50 123 4567
    .replace(/^([^+]*)\+$/, '+$1'); // 966501234567+, which looks right to people who type it in right-to-left text
  if (text === '') throw new MessageInputError(['phone number is empty']);
  // Checked here because a database column of a fixed width pads the number with spaces.
  if (text.length > MAX_INPUT_LENGTH) throw new MessageInputError(['phone number is too long']);
  if (!ALLOWED_RX.test(text)) {
    throw new MessageInputError([
      ALLOWED_RX.test(text.replaceAll('+', ''))
        ? 'phone number has a + in the wrong place: it comes first, before the country code'
        : 'phone number contains characters other than digits, spaces and - ( ) . +'
    ]);
  }
  // The last 0 would be read as one more digit, which can give the number of somebody else.
  if (DECIMAL_RX.test(text)) {
    throw new MessageInputError([
      'phone number ends in .0: it was saved as a number, which also loses a leading 0 or +, so save it as text'
    ]);
  }

  const written = digitsOf(text);
  // No match: without a prefix the second length check below repeats the first.
  const prefix8 = NATIONAL_PREFIX_8.get(defaultCode ?? '') ?? '';
  let digits: string;
  if (written.startsWith('00')) {
    // Also "+00966...", from a form that puts the + in front itself.
    digits = internationalDigits(text.replace(/^[^0-9]*0[^0-9]*0/, ''));
  } else if (text.startsWith('+')) {
    digits = internationalDigits(text);
  } else if (written.startsWith('0')) {
    if (defaultCode === undefined) {
      throw new MessageInputError([
        'a number with a leading 0 is national: write it with + and its country code, or pass it through normalizePhone() with defaultCountryCode'
      ]);
    }
    const national = withoutTrunkZero(defaultCode, written);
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
  } else {
    const international = internationalDigits(text); // without the 0 of "966 0501234567"
    const isNational = nationalLengths.includes(written.length);
    const hasCode = written.startsWith(defaultCode) && nationalLengths.includes(international.length - defaultCode.length);
    if (isNational && hasCode) {
      throw new MessageInputError([
        `the number can be national, or start with country code ${defaultCode}: write it with + and its country code`
      ]);
    }
    if (isNational) {
      digits = defaultCode + written;
    } else if (hasCode) {
      digits = international;
    } else if (written.startsWith(prefix8) && nationalLengths.includes(written.length - prefix8.length)) {
      digits = defaultCode + written.slice(prefix8.length);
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
  }

  if (digits.startsWith('0')) {
    throw new MessageInputError(['phone number must not start with 0: after + or 00 comes the country code']);
  }
  const issue = wrongPrefix(digits, written, defaultCode);
  if (issue !== undefined) throw new MessageInputError([issue]);
  if (digits.length < 8 || digits.length > 15) {
    throw new MessageInputError([`phone number must have 8 to 15 digits, got ${digits.length}`]);
  }
  return digits;
}
