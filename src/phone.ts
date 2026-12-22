import { ConfigurationError, MessageInputError } from './errors.js';

export interface NormalizePhoneOptions {
  /**
   * Country calling code, digits only and without a plus sign (for example '966'). Used only for
   * national numbers written with a leading 0, such as 0501234567. waseel never guesses a country.
   */
  defaultCountryCode?: string;
}

// Arabic-Indic digits (U+0660-U+0669) and Extended Arabic-Indic / Persian digits (U+06F0-U+06F9).
const NON_ASCII_DIGIT_RX = /[\u0660-\u0669\u06F0-\u06F9]/g;
// Invisible direction marks that appear when a number is pasted from right-to-left text.
const DIRECTION_MARKS_RX = /[\u200E\u200F\u061C\u202A-\u202E\u2066-\u2069]/g;
// After digit mapping, only digits and common separators may remain.
const ALLOWED_RX = /^\+?[0-9\s\-().\u00A0]*$/;

function toAsciiDigits(text: string): string {
  return text.replace(NON_ASCII_DIGIT_RX, (ch) => {
    const code = ch.charCodeAt(0);
    return String(code >= 0x06f0 ? code - 0x06f0 : code - 0x0660);
  });
}

/**
 * Normalizes a phone number to the form the WhatsApp Cloud API uses for the `to` field and for
 * `wa_id`: digits only, with the country code and without a plus sign.
 * (https://developers.facebook.com/docs/whatsapp/cloud-api/guides/send-messages)
 *
 * Accepted: `+966 50 123 4567`, `00966501234567`, `966-50-123-4567`, `(966) 50 123 4567`, and the
 * same written with Arabic-Indic or Persian digits.
 *
 * - A leading `+` or `00` marks an international number.
 * - A number with a single leading 0 is national and needs `defaultCountryCode`; the 0 is dropped.
 *   Without `defaultCountryCode` this throws.
 * - Any other number is taken as already starting with its country code.
 * - The result must be 8 to 15 digits (the E.164 maximum is 15) and must not start with 0.
 *
 * Throws MessageInputError for bad input and ConfigurationError for a bad `defaultCountryCode`.
 * This function checks the shape only; it cannot know whether the number exists.
 */
export function normalizePhone(input: string, options: NormalizePhoneOptions = {}): string {
  if (typeof input !== 'string') {
    throw new MessageInputError(['phone number must be a string']);
  }
  const defaultCode = options.defaultCountryCode;
  if (defaultCode !== undefined && !/^[1-9][0-9]{0,2}$/.test(defaultCode)) {
    throw new ConfigurationError(
      'defaultCountryCode must be 1 to 3 digits without a plus sign or leading zero (for example "966")'
    );
  }

  const text = toAsciiDigits(input.replace(DIRECTION_MARKS_RX, '')).trim();
  if (text === '') throw new MessageInputError(['phone number is empty']);
  if (!ALLOWED_RX.test(text)) {
    throw new MessageInputError(['phone number contains characters other than digits, spaces and - ( ) . +']);
  }

  const hasPlus = text.startsWith('+');
  // "+966 (0) 50 123 4567": the bracketed 0 is the national trunk prefix and is not dialled with a
  // country code. Keeping it would silently produce a wrong number. Only for an international form.
  const international = hasPlus || /^0\s*0/.test(text);
  const cleaned = international ? text.replace(/\(\s*0\s*\)/g, '') : text;
  let digits = cleaned.replace(/[^0-9]/g, '');

  if (hasPlus) {
    // International already.
  } else if (digits.startsWith('00')) {
    digits = digits.slice(2);
  } else if (digits.startsWith('0')) {
    if (defaultCode === undefined) {
      throw new MessageInputError([
        'national number with a leading 0 needs defaultCountryCode (or write it with + and the country code)'
      ]);
    }
    digits = defaultCode + digits.slice(1);
  }

  if (digits.startsWith('0')) {
    throw new MessageInputError(['phone number must not start with 0 after the country code']);
  }
  if (digits.length < 8 || digits.length > 15) {
    throw new MessageInputError([`phone number must have 8 to 15 digits, got ${digits.length}`]);
  }
  return digits;
}
