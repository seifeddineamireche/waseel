import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createKeywordRouter, matchKeywords, normalizeArabic, type KeywordRule } from '../src/arabic.js';
import { MessageInputError, WebhookVerificationError } from '../src/errors.js';
import { normalizePhone, type NormalizePhoneOptions } from '../src/phone.js';
import { parseWebhook, type WebhookEvents } from '../src/webhook.js';

// Random inputs from a fixed seed, so every run is the same and a failure can be repeated.
function random(seed: number) {
  let state = seed >>> 0;
  const next = (): number => {
    // mulberry32
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const int = (max: number): number => Math.floor(next() * max);
  const pick = <T>(items: readonly T[]): T => items[int(items.length)] as T;
  const string = (alphabet: readonly string[], maxLength: number): string =>
    Array.from({ length: int(maxLength + 1) }, () => pick(alphabet)).join('');
  return { next, int, pick, string };
}
type Random = ReturnType<typeof random>;

// ---- parseWebhook -----------------------------------------------------------------------------

/** Any JSON value, with the names the parser looks for among the keys. */
function junk(r: Random, depth: number): unknown {
  const kind = r.int(depth > 0 ? 10 : 8);
  if (kind === 0) return null;
  if (kind === 1) return r.next() < 0.5;
  if (kind === 2) return r.pick([0, -1, 1.5, 1e21, 1750000000, 1750000000000]);
  if (kind <= 7) return r.pick(['', ' ', 'text', 'messages', '1750000000', '-5', 'wamid.X', '966500000000', '\u0000', '💡', 'مرحبا']);
  if (kind === 8) return Array.from({ length: r.int(4) }, () => junk(r, depth - 1));
  return Object.fromEntries(Array.from({ length: r.int(4) }, () => [r.pick(KEYS), junk(r, depth - 1)]));
}

const KEYS = [
  'id', 'from', 'from_user_id', 'timestamp', 'type', 'text', 'body', 'image', 'location', 'latitude', 'contacts', 'interactive',
  'button_reply', 'title', 'reaction', 'message_id', 'order', 'product_items', 'system', 'errors', 'error_data', 'context',
  'status', 'pricing', 'conversation', 'profile', 'wa_id', 'metadata', '__proto__', 'constructor', 'toString', 'hasOwnProperty'
];

/** One valid example of each message type and a few statuses, shaped like Meta's documented payloads. */
function samplePayload(): Record<string, unknown> {
  const from = '16505551234';
  const message = (type: string, value: unknown) => ({ from, id: `wamid.${type}`, timestamp: '1750000000', type, [type]: value });
  const media = { id: '1037543291543636', mime_type: 'image/jpeg', sha256: 'abc=', caption: 'hi' };
  return {
    object: 'whatsapp_business_account',
    entry: [
      {
        id: '102290129340398',
        changes: [
          {
            field: 'messages',
            value: {
              messaging_product: 'whatsapp',
              metadata: { display_phone_number: '15550783881', phone_number_id: '106540352242922' },
              contacts: [{ profile: { name: 'Pablo Morales' }, wa_id: from, user_id: 'US.13491208655302741918' }],
              messages: [
                { ...message('text', { body: 'hello' }), context: { from: '15550783881', id: 'wamid.PREVIOUS' } },
                ...['image', 'video', 'audio', 'document', 'sticker'].map((type) => message(type, media)),
                message('location', { latitude: 24.7, longitude: 46.6, name: 'Riyadh' }),
                message('contacts', [{ name: { formatted_name: 'Barbara' }, phones: [{ phone: '+16505559999' }] }]),
                message('interactive', { type: 'button_reply', button_reply: { id: 'yes', title: 'Yes' } }),
                message('button', { payload: 'stop', text: 'Stop' }),
                message('reaction', { message_id: 'wamid.OUT', emoji: '👍' }),
                message('order', { catalog_id: '1', product_items: [{ product_retailer_id: 'a', quantity: 2, item_price: 7.5 }] }),
                message('system', { body: 'changed', type: 'user_changed_number', wa_id: '16505559999' }),
                { ...message('unsupported', { type: 'edit' }), errors: [{ code: 131051, title: 'Unsupported' }] }
              ]
            }
          },
          {
            field: 'messages',
            value: {
              messaging_product: 'whatsapp',
              metadata: { display_phone_number: '15550783881', phone_number_id: '106540352242922' },
              statuses: ['sent', 'delivered', 'failed'].map((status) => ({
                id: 'wamid.OUT',
                status,
                timestamp: '1750000000',
                recipient_id: from,
                conversation: { id: 'c', expiration_timestamp: '1750086400', origin: { type: 'service' } },
                pricing: { billable: true, pricing_model: 'PMP', type: 'regular', category: 'service' },
                errors: [{ code: 131026, title: 'Undeliverable', error_data: { details: 'why' } }]
              })),
              errors: [{ code: 130429, title: 'Rate limit hit' }]
            }
          }
        ]
      }
    ]
  };
}

/** Replaces, removes or repeats a few values anywhere inside `root`, except the `object` field. */
function damage(root: Record<string, unknown>, r: Random): void {
  const places: { holder: Record<string, unknown>; key: string }[] = [];
  const visit = (holder: Record<string, unknown>): void => {
    for (const key of Object.keys(holder)) {
      if (holder === root && key === 'object') continue;
      places.push({ holder, key });
      const value = holder[key];
      if (typeof value === 'object' && value !== null) visit(value as Record<string, unknown>);
    }
  };
  visit(root);
  for (let n = 1 + r.int(5); n > 0; n--) {
    const { holder, key } = r.pick(places);
    const action = r.int(4);
    if (action === 0) delete holder[key];
    else if (action === 1 && Array.isArray(holder)) holder.push(holder[Number(key)]);
    else holder[key] = junk(r, 3);
  }
}

/** The messages and statuses a payload holds, read in the plainest way possible. */
function itemsOf(payload: unknown, list: 'messages' | 'statuses'): unknown[] {
  const items: unknown[] = [];
  const array = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
  const field = (value: unknown, key: string): unknown =>
    typeof value === 'object' && value !== null && Object.hasOwn(value, key) ? (value as Record<string, unknown>)[key] : undefined;
  for (const entry of array(field(payload, 'entry'))) {
    for (const change of array(Array.isArray(entry) ? undefined : field(entry, 'changes'))) {
      if (Array.isArray(change) || field(change, 'field') !== 'messages') continue;
      const value = field(change, 'value');
      if (!Array.isArray(value)) items.push(...array(field(value, list)));
    }
  }
  return items;
}

test('parseWebhook: a damaged payload never throws, and no message or status is lost or reordered', () => {
  const r = random(20261223);
  let skippedInAll = 0;
  for (let run = 0; run < 4000; run++) {
    const payload = samplePayload();
    damage(payload, r);
    // Through JSON, as in a real request: this is also what makes "__proto__" an own key.
    const received: unknown = JSON.parse(JSON.stringify(payload));
    const where = `run ${run}: ${JSON.stringify(received)}`;
    let events: WebhookEvents;
    try {
      events = parseWebhook(received);
    } catch (err) {
      assert.fail(`${String(err)} in ${where}`);
    }
    for (const list of ['messages', 'statuses'] as const) {
      const all = itemsOf(received, list);
      const parsed = events[list].map((item) => item.raw);
      const skipped = events.skipped.filter((item) => item.path.includes(`.value.${list}[`));
      assert.equal(parsed.length + skipped.length, all.length, `${list} count, ${where}`);
      const rest = [...all];
      for (const raw of parsed) {
        const at = rest.indexOf(raw);
        assert.ok(at >= 0, `${list} order, ${where}`);
        rest.splice(0, at + 1);
      }
      skippedInAll += skipped.length;
    }
    for (const item of [...events.messages, ...events.statuses]) {
      assert.ok(item.id !== '' && !Number.isNaN(item.timestamp.getTime()), where);
    }
  }
  assert.ok(skippedInAll > 100, 'the damage should reach the items themselves');
});

test('parseWebhook: anything that is not a WhatsApp payload is refused, whatever it is', () => {
  const r = random(7);
  for (let run = 0; run < 2000; run++) {
    const value = junk(r, 4);
    assert.throws(() => parseWebhook(value), WebhookVerificationError, JSON.stringify(value));
  }
});

// ---- normalizePhone ---------------------------------------------------------------------------

const PHONE_OPTIONS: NormalizePhoneOptions[] = [
  {},
  { defaultCountryCode: '966' },
  { defaultCountryCode: '39' },
  { defaultCountryCode: '1' },
  { defaultCountryCode: '213', nationalNumberLength: 9 },
  { defaultCountryCode: '213', nationalNumberLength: [8, 9] }
];

test('normalizePhone: any text gives 8 to 15 digits or MessageInputError, and the result is stable', () => {
  const r = random(966);
  const alphabet = [...'0001234567899+-(). ', '\u00A0', '\u200E', '\u2069', '٠', '٥', '٩', '۰', '۶', 'x', '\n'];
  let accepted = 0;
  for (let run = 0; run < 60_000; run++) {
    const input = r.pick(['', '', '+', '00', '0', '+966', '+39 ', '+225 (0)', '213']) + r.string(alphabet, 14);
    const options = r.pick(PHONE_OPTIONS);
    const label = `${JSON.stringify(input)} ${JSON.stringify(options)}`;
    let digits: string;
    try {
      digits = normalizePhone(input, options);
    } catch (err) {
      assert.ok(err instanceof MessageInputError, `${label}: ${String(err)}`);
      continue;
    }
    accepted++;
    assert.match(digits, /^[1-9][0-9]{7,14}$/, label);
    assert.equal(normalizePhone(digits), digits, `${label}: digits alone are taken as they are`);
    if (input.startsWith('+')) assert.equal(normalizePhone(`+${digits}`), digits, `${label}: also with the plus sign`);
  }
  assert.ok(accepted > 5000, `only ${accepted} inputs were accepted`);
});

test('normalizePhone: spacing, separators, direction marks and digit scripts do not change the number', () => {
  const r = random(213);
  const numbers = ['+966501234567', '+213550123456', '+390612345678', '+2250712345678', '00201012345678', '0501234567', '550123456'];
  const separators = ['', '', '', ' ', '-', '.', '\u00A0', '\u200E', '\u202A', '\u2068'];
  const digit = (d: string): string => r.pick([d, String.fromCharCode(0x660 + Number(d)), String.fromCharCode(0x6f0 + Number(d))]);
  const options = { defaultCountryCode: '966', nationalNumberLength: 9 };
  for (let run = 0; run < 10_000; run++) {
    const number = r.pick(numbers);
    const written = [...number].map((c) => (c === '+' ? c : digit(c)) + r.pick(separators)).join('');
    assert.equal(normalizePhone(written, options), normalizePhone(number, options), JSON.stringify(written));
  }
});

// ---- Arabic -----------------------------------------------------------------------------------

const MARKS = ['\u064B', '\u064E', '\u0650', '\u0651', '\u0652', '\u0670', '\u0640', '\u200C', '\u200D', '\u200F', '\u061C'];
const TEXT = [
  ...'ابتثجحخدذرزسشصضطظعغفقكلمنهويءأإآٱىةؤئیکگپ', ...'aZ09é', ...'٠٩۵', ' ', '  ', '\n', '،', '؟', '!', '-', '😀', '\uD83D', ...MARKS
];

test('normalizeArabic: normalizing twice changes nothing, and marks never matter', () => {
  const r = random(1446);
  for (let run = 0; run < 30_000; run++) {
    const text = r.string(TEXT, 24);
    const once = normalizeArabic(text);
    const label = JSON.stringify(text);
    assert.equal(normalizeArabic(once), once, label);
    assert.equal(once, once.trim(), label);
    assert.ok(!/ {2}/.test(once) && !MARKS.some((mark) => once.includes(mark)), label);
    const marked = Array.from(text, (c) => (/[\u0621-\u064A]/.test(c) ? c + r.string(MARKS, 2) : c)).join('');
    assert.equal(normalizeArabic(marked), once, `${label} with marks`);
  }
});

const WORDS = ['سعر', 'السعر', 'كم', 'ساعات', 'العمل', 'لبن', 'اللبن', 'ال', 'و', 'لل', 'الم', 'vip', 'عرض'];
const PREFIXES = ['', '', '', 'و', 'ف', 'ب', 'ل', 'ال', 'لل', 'وال', 'بال', 'فلل', 'ك', 'ي', 'بب', 'الو'];
const MODES = ['word', 'exact', 'prefix'] as const;
/** How a word is read: as written, or with one letter, or two, in place of three or more, as in "لل" before "لبن". */
const READINGS: ((word: string) => string)[] = [
  (word) => word,
  (word) => word.replace(/(.)\1{2,}/g, (run, letter: string) => (run === word || /^[وفب]*ا?ل{3,}ه$/.test(word) ? letter + letter : letter)),
  (word) => word.replace(/(.)\1{2,}/g, '$1$1')
];

test('matchKeywords and createKeywordRouter agree with a plain word-by-word comparison', () => {
  const r = random(99);
  const sentence = (max: number): string[] => Array.from({ length: 1 + r.int(max) }, () => r.pick(PREFIXES) + r.pick(WORDS));
  let matches = 0;
  for (let run = 0; run < 10_000; run++) {
    const words = sentence(5);
    const from = r.int(words.length);
    const keyword = (): string => (r.next() < 0.3 ? words.slice(from, from + 1 + r.int(2)) : sentence(2)).join(' ');
    const text = words.join(r.pick([' ', '  ', '، ', '\n']));
    const rules: KeywordRule[] = Array.from({ length: 1 + r.int(3) }, (_, i) => ({
      id: `rule-${i}`,
      keywords: Array.from({ length: 1 + r.int(2) }, keyword),
      match: r.pick(MODES)
    }));
    const starts = (mode: (typeof MODES)[number], length: number): number[] =>
      mode === 'word' ? words.map((_, i) => i) : mode === 'prefix' || length === words.length ? [0] : [];
    const expected = rules.find((rule) =>
      rule.keywords.some((phrase) => {
        const wanted = phrase.split(' ');
        return READINGS.some((read) =>
          starts(rule.match ?? 'word', wanted.length).some((at) => wanted.every((word, i) => at + i < words.length && read(words[at + i] ?? '') === read(word)))
        );
      })
    );
    const label = `${JSON.stringify(text)} ${JSON.stringify(rules)}`;
    assert.equal(matchKeywords(text, rules)?.rule.id, expected?.id, label);
    assert.deepEqual(createKeywordRouter(rules)(text), matchKeywords(text, rules), label);
    if (expected) matches++;
    // Allowing attached letters can add matches, never remove them.
    const attached = rules.map((rule) => ({ ...rule, attachedLetters: true }));
    if (expected) assert.ok(matchKeywords(text, attached), label);
    assert.deepEqual(createKeywordRouter(attached)(text), matchKeywords(text, attached), label);
  }
  assert.ok(matches > 2000 && matches < 8000, `${matches} sentences matched`);
});
