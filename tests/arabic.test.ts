import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createKeywordRouter, matchKeywords, normalizeArabic, type KeywordRule } from '../src/arabic.js';
import { ConfigurationError } from '../src/errors.js';

test('normalizeArabic: removes diacritics', () => {
  assert.equal(normalizeArabic('مَرْحَبًا'), 'مرحبا');
});

test('normalizeArabic: removes tatweel', () => {
  assert.equal(normalizeArabic('السـلام'), 'السلام');
});

test('normalizeArabic: folds alef variants', () => {
  assert.equal(normalizeArabic('أحمد إبراهيم آمن ٱسم'), 'احمد ابراهيم امن اسم');
});

test('normalizeArabic: folds ى ة ؤ ئ', () => {
  assert.equal(normalizeArabic('على'), 'علي');
  assert.equal(normalizeArabic('مدرسة'), 'مدرسه');
  assert.equal(normalizeArabic('مؤسسة'), 'موسسه');
  assert.equal(normalizeArabic('رئيس'), 'رييس');
});

test('normalizeArabic: Arabic-Indic and Persian digits become 0-9', () => {
  assert.equal(normalizeArabic('طلب ٠١٢٣٤٥٦٧٨٩ و ۰۱۲۳۴۵۶۷۸۹'), 'طلب 0123456789 و 0123456789');
});

test('normalizeArabic: lower-cases Latin letters', () => {
  assert.equal(normalizeArabic('Hello WORLD'), 'hello world');
});

test('normalizeArabic: Arabic and Latin punctuation become spaces', () => {
  assert.equal(normalizeArabic('مرحبا، كيف؟ حالك؛ ok!'), 'مرحبا كيف حالك ok');
});

test('normalizeArabic: collapses whitespace and trims', () => {
  assert.equal(normalizeArabic('  a \n\t b   '), 'a b');
  assert.equal(normalizeArabic(''), '');
});

test('normalizeArabic: zero-width characters do not split words', () => {
  assert.equal(normalizeArabic('سع\u200Bر'), 'سعر');
});

test("word mode: 'سعر' matches the whole word", () => {
  const hit = matchKeywords('كم سعر المنتج؟', [{ id: 'price', keywords: ['سعر'] }]);
  assert.equal(hit?.rule.id, 'price');
  assert.equal(hit?.keyword, 'سعر');
});

test("word mode: 'سعر' does not match inside 'اسعار' or 'السعر'", () => {
  const rules: KeywordRule[] = [{ id: 'price', keywords: ['سعر'] }];
  assert.equal(matchKeywords('ما هي اسعار المنتجات', rules), undefined);
  assert.equal(matchKeywords('ما هو السعر', rules), undefined);
  assert.equal(matchKeywords('مسعر', rules), undefined);
});

test('word mode: the rule can list each form it wants', () => {
  const rules: KeywordRule[] = [{ id: 'price', keywords: ['سعر', 'السعر', 'اسعار'] }];
  assert.equal(matchKeywords('ما هي اسعار المنتجات', rules)?.keyword, 'اسعار');
});

test('word mode: matches regardless of diacritics and alef spelling', () => {
  const rules: KeywordRule[] = [{ id: 'hi', keywords: ['أهلاً'] }];
  assert.equal(matchKeywords('اهلا بك', rules)?.rule.id, 'hi');
});

test('word mode: a phrase matches only as whole words', () => {
  const rules: KeywordRule[] = [{ id: 'status', keywords: ['حالة الطلب'] }];
  assert.equal(matchKeywords('ما هي حالة الطلب؟', rules)?.rule.id, 'status');
  assert.equal(matchKeywords('ما هي حالة الطلبات', rules), undefined);
});

test('word mode: Latin keyword uses Unicode-aware boundaries', () => {
  const rules: KeywordRule[] = [{ id: 'price', keywords: ['price'] }];
  assert.equal(matchKeywords('What is the Price?', rules)?.rule.id, 'price');
  assert.equal(matchKeywords('priceless', rules), undefined);
  assert.equal(matchKeywords('reprice', rules), undefined);
});

test('word mode: Latin keyword with an accent is not matched inside a longer word', () => {
  const rules: KeywordRule[] = [{ id: 'cafe', keywords: ['café'] }];
  assert.equal(matchKeywords('un café!', rules)?.rule.id, 'cafe');
  assert.equal(matchKeywords('cafés', rules), undefined);
});

test('word mode: Latin letters next to Arabic letters stay in the same word', () => {
  const rules: KeywordRule[] = [{ id: 'vip', keywords: ['vip'] }];
  assert.equal(matchKeywords('عميلvip', rules), undefined);
  assert.equal(matchKeywords('عميل vip', rules)?.rule.id, 'vip');
});

test('exact mode: the whole message must equal the keyword', () => {
  const rules: KeywordRule[] = [{ id: 'hi', keywords: ['مرحبا'], match: 'exact' }];
  assert.equal(matchKeywords('مَرحبا!', rules)?.rule.id, 'hi');
  assert.equal(matchKeywords('مرحبا بك', rules), undefined);
});

test('prefix mode: the message starts with the keyword as whole words', () => {
  const rules: KeywordRule[] = [{ id: 'order', keywords: ['طلب رقم'], match: 'prefix' }];
  assert.equal(matchKeywords('طلب رقم ١٢٣', rules)?.rule.id, 'order');
  assert.equal(matchKeywords('طلب رقم', rules)?.rule.id, 'order');
  assert.equal(matchKeywords('اريد طلب رقم 5', rules), undefined);
  assert.equal(matchKeywords('طلب رقمي', rules), undefined);
});

test('matchKeywords: the first matching rule in order wins', () => {
  const rules: KeywordRule[] = [
    { id: 'a', keywords: ['شحن'] },
    { id: 'b', keywords: ['شحن', 'توصيل'] }
  ];
  assert.equal(matchKeywords('كم يستغرق شحن الطلب', rules)?.rule.id, 'a');
  assert.equal(matchKeywords('توصيل', rules)?.rule.id, 'b');
});

test('matchKeywords: empty text and no rules give undefined', () => {
  assert.equal(matchKeywords('', [{ id: 'a', keywords: ['x'] }]), undefined);
  assert.equal(matchKeywords('x', []), undefined);
});

test('createKeywordRouter: matches like matchKeywords', () => {
  const route = createKeywordRouter([
    { id: 'price', keywords: ['سعر'] },
    { id: 'hi', keywords: ['hello'], match: 'exact' }
  ]);
  assert.equal(route('كم السعر؟'), undefined);
  assert.equal(route('كم سعر هذا')?.rule.id, 'price');
  assert.equal(route('Hello')?.rule.id, 'hi');
  assert.equal(route('hello there'), undefined);
});

test('createKeywordRouter: rejects an empty id and a duplicate id', () => {
  assert.throws(() => createKeywordRouter([{ id: '  ', keywords: ['x'] }]), ConfigurationError);
  assert.throws(
    () =>
      createKeywordRouter([
        { id: 'a', keywords: ['x'] },
        { id: 'a', keywords: ['y'] }
      ]),
    ConfigurationError
  );
});

test('createKeywordRouter: rejects an empty keyword list', () => {
  assert.throws(() => createKeywordRouter([{ id: 'a', keywords: [] }]), ConfigurationError);
});

test('createKeywordRouter: rejects a keyword that is empty after normalization', () => {
  assert.throws(() => createKeywordRouter([{ id: 'a', keywords: ['؟؟ !'] }]), ConfigurationError);
  assert.throws(() => createKeywordRouter([{ id: 'a', keywords: ['ok', ''] }]), ConfigurationError);
});

test('createKeywordRouter: rejects an unknown match mode', () => {
  const bad = { id: 'a', keywords: ['x'], match: 'fuzzy' } as unknown as KeywordRule;
  assert.throws(() => createKeywordRouter([bad]), ConfigurationError);
});

test('createKeywordRouter: the error lists every problem', () => {
  assert.throws(
    () =>
      createKeywordRouter([
        { id: '', keywords: ['x'] },
        { id: 'b', keywords: [] }
      ]),
    (err: unknown) =>
      err instanceof ConfigurationError && err.message.includes('rule 0') && err.message.includes('rule 1')
  );
});
