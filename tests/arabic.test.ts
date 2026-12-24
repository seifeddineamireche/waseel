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

test('normalizeArabic: folds the letters that Urdu and Kurdish keyboards type for ه and ك', () => {
  const route = createKeywordRouter([{ id: 'city', keywords: ['مكة'] }, { id: 'today', keywords: ['هذا اليوم'] }]);
  for (const text of ['مکہ', 'مکۃ', 'مڪة', 'مكە', 'مكۀ', 'مكۂ']) assert.equal(route(text)?.rule.id, 'city', text);
  for (const text of ['ہذا الیوم', 'ەذا اليوم', 'ھذا اليوم']) assert.equal(route(text)?.rule.id, 'today', text);
  // Presentation forms, as in text copied from a PDF, become these letters first.
  assert.equal(normalizeArabic('\uFBA6\uFBA4\uFBAA'), normalizeArabic('ههه'));
});

test('normalizeArabic: folds the Persian ی and ک that some keyboards type', () => {
  assert.equal(normalizeArabic('فی کم'), normalizeArabic('في كم'));
  const route = createKeywordRouter([{ id: 'price', keywords: ['كم'] }]);
  assert.equal(route('کم السعر')?.rule.id, 'price');
});

test('normalizeArabic: Arabic-Indic and Persian digits become 0-9', () => {
  assert.equal(normalizeArabic('طلب ٠١٢٣٤٥٦٧٨٩ و ۰۱۲۳۴۵۶۷۸۹'), 'طلب 0123456789 و 0123456789');
});

/** The rule that answers `text`, with one rule for each keyword. */
const found = (text: string, keywords: string[], options: Partial<KeywordRule> = {}): string | undefined => {
  const rules = keywords.map((keyword) => ({ id: keyword, keywords: [keyword], ...options }));
  const match = matchKeywords(text, rules);
  assert.deepEqual(createKeywordRouter(rules)(text), match, text);
  return match?.rule.id;
};

test('a keyword is found when the customer repeats a letter for emphasis', () => {
  const keywords = ['السعر', 'بكام', 'شحال', 'قداش', 'توصيل', 'ضاع', 'رئيس', 'ههه'];
  for (const [text, keyword] of [
    ['السعررر؟', 'السعر'],
    ['الســـعـرّررر', 'السعر'],
    ['بكاااام', 'بكام'],
    ['شحااااال الكشف', 'شحال'],
    ['قدااااش الدواء', 'قداش'],
    ['فيه توصييييل؟', 'توصيل'],
    ['الطرد متاعي ضاااااع', 'ضاع'],
    ['رئييييس', 'رئيس'],
    ['ههههههه', 'ههه']
  ] as const) assert.equal(found(text, keywords), keyword, text);
  assert.equal(found('والسعررر', ['سعر'], { attachedLetters: true }), 'سعر');
  assert.equal(found('السعررر', ['السعر'], { match: 'exact' }), 'السعر');
  assert.equal(found('السعررر بكم', ['السعر'], { match: 'prefix' }), 'السعر');
});

test('a letter that a word has twice is found once more when it is repeated', () => {
  for (const [text, keyword] of [['ممممتاز', 'ممتاز'], ['كيف تتتبع الطلب', 'تتبع'], ['ملاييين', 'ملايين'], ['ان شاء اللللله', 'الله'], ['يا اللللهههه', 'الله']] as const) {
    assert.equal(found(text, [keyword]), keyword, text);
  }
});

test('a repeated ل before a last ه or ة is found in every word, and not only in "الله"', () => {
  for (const [text, keyword] of [['عندي مشكلللة', 'مشكلة'], ['جميلللله', 'جميلة'], ['وين الرسالللة؟', 'الرسالة'], ['كللللهم', 'كلهم'], ['عبداللللله', 'عبدالله']] as const) {
    assert.equal(found(text, [keyword]), keyword, text);
  }
});

test('matchKeywords: a rule that cannot work is an error, and not a wrong answer', () => {
  // Read letter by letter, the first one would match any "و".
  const rule = { id: 'delivery', keywords: 'توصيل' as unknown as string[] };
  assert.throws(() => matchKeywords('انا و انت', [rule]), { name: 'ConfigurationError', message: /rule 0: keywords must be an array/ });
  assert.throws(() => matchKeywords('x', [{ id: 'a', keywords: ['x'], match: 'contains' as never }]), { name: 'ConfigurationError', message: /rule 0: unknown match mode "contains"/ });
});

test('"الله" is found when its ا is repeated too, also joined to another word', () => {
  for (const [text, keyword] of [
    ['يا ااااللللله', 'الله'],
    ['وااااللللله ما وصل', 'والله'],
    ['ياااالللله', 'يالله'],
    ['انشاااااللللله', 'انشالله'],
    ['إنشااااءاللللله', 'إنشاءالله'],
    ['ماشااااءالللله', 'ماشاءالله'],
    ['عبداااالللله', 'عبدالله']
  ] as const) {
    assert.equal(found(text, [keyword]), keyword, text);
    assert.equal(found(text, ['آلة'], { attachedLetters: true }), undefined, text);
  }
  // Without the ا it is another word.
  for (const [text, keyword] of [['فلللة للبيع', 'فلة'], ['بلللة', 'بلة'], ['وللللله', 'ولله'], ['الحمد لللللله', 'لله']] as const) assert.equal(found(text, [keyword]), keyword, text);
});

test('a keyword with a number of its own is found beside a repeated letter', () => {
  assert.equal(found('عندكم فيتاميييين ب12؟', ['فيتامين ب12']), 'فيتامين ب12');
  assert.equal(found('ايفووون15', ['ايفون15']), 'ايفون15');
  assert.equal(found('ايفووون15', ['ايفون']), 'ايفون');
});

test('three equal letters that are not emphasis do not make another word', () => {
  // ئ and ؤ are letters of their own beside ي and و: "شيئين" is two things, and "شين" is ugly.
  for (const [text, other] of [['أبغى شيئين', 'شين'], ['أكياس بيئية', 'بيه'], ['مرئيين', 'مرين'], ['يؤوون', 'يون']] as const) {
    assert.equal(found(text, [other]), undefined, text);
    assert.equal(found(other, [text]), undefined, text);
  }
  assert.equal(found('أريد شيئين', ['شيئين']), 'شيئين');
  // An attached letter in front of a word that starts with the same letter twice.
  assert.equal(found('اربط بووكومرس وووكومرس', ['ووكومرس'], { attachedLetters: true }), 'ووكومرس');
  assert.equal(found('مهتم بببغاء', ['ببغاء'], { attachedLetters: true }), 'ببغاء');
  // "الله" with one ل more is not "آلة" (machine), and the هـ of a Hijri year is not a laugh.
  for (const text of ['ان شاء اللله', 'واللللله', 'فباللللله', 'يا اللللهههه', 'الللهم']) assert.equal(found(text, ['آلة'], { attachedLetters: true }), undefined, text);
  for (const text of ['1448هـ', '1448 هـ']) assert.equal(found(text, ['ههه']), undefined, text);
  // Latin letters and digits: XXL and XXXL are two sizes, and 5000 is not 50.
  assert.equal(found('مقاس XXXL', ['xl', 'XXL']), undefined);
  assert.equal(found('5000', ['50', '500']), undefined);
});

test('a keyword is found when a number is written against it', () => {
  for (const text of ['كاين مقاس42؟', 'مقاس٤٢', 'مقاس 42']) assert.equal(found(text, ['بيتزا', 'مقاس']), 'مقاس', text);
  for (const text of ['3بيتزا', '۳بيتزا كبيرة']) assert.equal(found(text, ['بيتزا', 'مقاس']), 'بيتزا', text);
  assert.equal(found('مقاس42', ['مقاس 42'], { match: 'exact' }), 'مقاس 42');
  // In Arabizi a digit is a letter.
  assert.equal(found('ch7al', ['al', '7', 'ch']), undefined);
  // A keyword with its own number stays one word: "ب 12 دينار" is a price, and no vitamin.
  assert.equal(found('عندكم فيتامين ب12؟', ['ب12']), 'ب12');
  assert.equal(found('نعم ب 12 دينار', ['ب12']), undefined);
  // An attached letter in front of a number.
  assert.equal(found('ل4 أشخاص', ['4 أشخاص'], { match: 'exact', attachedLetters: true }), '4 أشخاص');
  assert.equal(found('ب5 دولار فقط', ['5 دولار'], { match: 'prefix', attachedLetters: true }), '5 دولار');
});

test('normalizeArabic: a hamza on the line stays, because without it a word can become another', () => {
  // "رديء" (bad) would match "ردي عليا" (answer me), and "سيء" (bad) would match "سي محمد" (Mr).
  const complaint: KeywordRule[] = [{ id: 'complaint', keywords: ['رديء', 'سيء'] }];
  for (const text of ['ردي عليا من فضلك', 'صباح الخير سي محمد']) assert.equal(matchKeywords(text, complaint), undefined, text);
  assert.equal(matchKeywords('المنتج رديء جدا', complaint)?.rule.id, 'complaint');
});

test('normalizeArabic: lower-cases Latin letters', () => {
  assert.equal(normalizeArabic('Hello WORLD'), 'hello world');
});

test('normalizeArabic: Arabic and Latin punctuation become spaces', () => {
  assert.equal(normalizeArabic('مرحبا، كيف؟ حالك؛ ok!'), 'مرحبا كيف حالك ok');
  assert.equal(normalizeArabic('نعم،السعر'), 'نعم السعر', 'also with no space after the mark');
});

test('normalizeArabic: collapses whitespace and trims', () => {
  assert.equal(normalizeArabic('  a \n\t b   '), 'a b');
  assert.equal(normalizeArabic(''), '');
  // The text of a message that has none, from plain JavaScript.
  for (const missing of [undefined, null]) assert.equal(normalizeArabic(missing as unknown as string), '');
});

test('normalizeArabic: zero-width characters do not split words', () => {
  assert.equal(normalizeArabic('سع\u200Bر'), 'سعر');
});

test('normalizeArabic: an emoji leaves nothing behind, and 1️⃣ becomes 1', () => {
  for (const emoji of ['❤️', '☺️', '✔️', '🤷‍♂️', '👍🏽', '🇩🇿', '#️⃣', '😊']) {
    assert.equal(normalizeArabic(emoji), '', emoji);
    assert.equal(normalizeArabic(`شكرا ${emoji}`), 'شكرا', emoji);
  }
  assert.equal(normalizeArabic('1️⃣ ٢️⃣'), '1 2');
  const route = createKeywordRouter([
    { id: 'yes', keywords: ['نعم'], match: 'exact' },
    { id: 'first', keywords: ['1'] }
  ]);
  assert.equal(route('نعم ❤️')?.rule.id, 'yes');
  assert.equal(route('1️⃣')?.rule.id, 'first');
  // A keyword that is only such an emoji would match every message with another one.
  assert.throws(() => createKeywordRouter([{ id: 'heart', keywords: ['❤️'] }]), ConfigurationError);
});

test('normalizeArabic: Quranic marks, isolated diacritics and accents without a letter', () => {
  assert.equal(normalizeArabic('ٱلرَّحۡمَٰنِ'), 'الرحمن');
  assert.equal(normalizeArabic('لَهُۥ مُحَمَّدٌ ؐ'), 'له محمد');
  assert.equal(normalizeArabic('مﹶرحبﹰا'), 'مرحبا');
  assert.equal(normalizeArabic('l´adresse merci´'), 'l adresse merci');
  assert.equal(normalizeArabic('΅'), '', 'two marks without a letter');
  assert.equal(normalizeArabic('Café'), 'café', 'accents that belong to a letter stay');
});

test('normalizeArabic: a long run of diacritics does not block the process', () => {
  // Unicode normalization sorts the marks after a letter, which took 3 seconds for a text of this size.
  const word = `م${'\u0651'.repeat(32_768)}${'\u0650'.repeat(32_768)}رحبا`;
  const start = performance.now();
  assert.equal(normalizeArabic(`${word} ${word}`), 'مرحبا مرحبا');
  // These Japanese characters only become marks during normalization.
  normalizeArabic('\uFF9E\u0650\uFF9F\u0651'.repeat(32_768));
  assert.ok(performance.now() - start < 1000);
  assert.equal(normalizeArabic(`e\u0301 ${'x\u0323\u0301'}`), `\u00e9 ${'x\u0323\u0301'.normalize('NFKC')}`, 'normal accents are kept');
  assert.equal(normalizeArabic(`e${'\u0301'.repeat(40)}`), `\u00e9${'\u0301'.repeat(29)}`, 'and so are the first 30 of a run');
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
    { id: 'price', keywords: ['سعر'], match: undefined, attachedLetters: undefined },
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

test('createKeywordRouter: the error names every problem and its rule', () => {
  const rules = [
    { id: ' ', keywords: ['x'] },
    { id: 'a', keywords: [] },
    { id: 'b', keywords: ['y'] },
    { id: 'b', keywords: ['z'], match: 'fuzzy' },
    { id: 'c', keywords: ['ok', '؟!'], attachedLetters: 'yes' },
    { id: 'd' },
    null,
    'سعر',
    { id: 1, keywords: 'سعر' },
    { id: 'e', keywords: ['مرحبا', ['سلام', 'أهلا']] }
  ] as unknown as KeywordRule[];
  assert.throws(() => createKeywordRouter(rules), {
    name: 'ConfigurationError',
    message:
      'Invalid keyword rules: ' +
      [
        'rule 0: id is empty',
        'rule 1: keywords is empty',
        'rule 3: duplicate id "b"',
        'rule 3: unknown match mode "fuzzy"',
        'rule 4: attachedLetters must be true or false',
        'rule 4: keyword "؟!" is empty after normalization',
        'rule 5: keywords is empty',
        'rule 6: rule is not an object',
        'rule 7: rule is not an object',
        'rule 8: id must be a string',
        'rule 8: keywords must be an array',
        'rule 9: keywords[1] must be a string'
      ].join('; ')
  });
  assert.throws(() => createKeywordRouter({} as unknown as KeywordRule[]), /rules must be an array/);
});

test('a whole message in place of its text is an error, and not a message that nothing matches', () => {
  const rules = [{ id: 'price', keywords: ['سعر'] }];
  const message = { type: 'text', body: 'سعر' } as never;
  for (const run of [() => matchKeywords(message, rules), () => createKeywordRouter(rules)(message)]) {
    assert.throws(run, { name: 'MessageInputError', message: /text must be a string/ });
  }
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

const ATTACHED = (keyword: string, match?: KeywordRule['match']): KeywordRule[] => [
  { id: 'k', keywords: [keyword], attachedLetters: true, ...(match ? { match } : {}) }
];

test('attachedLetters: off by default, so an attached letter still hides the keyword', () => {
  const rules: KeywordRule[] = [{ id: 'k', keywords: ['السعر', 'سعر'] }];
  for (const text of ['والسعر؟', 'بالسعر', 'للسعر', 'بسعر']) assert.equal(matchKeywords(text, rules), undefined, text);
});

test('attachedLetters: a keyword with its article matches after و ف ب ل', () => {
  for (const text of ['السعر', 'والسعر؟', 'فالسعر', 'بالسعر', 'للسعر', 'وبالسعر', 'وللسعر', 'كم وَالسِّعر اليوم']) {
    assert.equal(matchKeywords(text, ATTACHED('السعر'))?.rule.id, 'k', text);
  }
  // The keyword is not shortened: without the article it is another word.
  assert.equal(matchKeywords('سعر', ATTACHED('السعر')), undefined);
});

test('attachedLetters: a keyword without the article also matches with it', () => {
  for (const text of ['سعر', 'السعر', 'بسعر', 'لسعر', 'وسعر', 'فسعر', 'وبسعر', 'والسعر', 'بالسعر', 'للسعر', 'وللسعر']) {
    assert.equal(matchKeywords(text, ATTACHED('سعر'))?.rule.id, 'k', text);
  }
});

test('attachedLetters: a keyword is still not matched inside another word', () => {
  for (const text of ['اسعار', 'مسعر', 'سعرها', 'السعرات', 'يسعر', 'ببسعر', 'اللسعر', 'الوسعر']) {
    assert.equal(matchKeywords(text, ATTACHED('سعر')), undefined, text);
  }
  for (const text of ['اللسعر', 'كللسعر', 'السعرات']) assert.equal(matchKeywords(text, ATTACHED('السعر')), undefined, text);
  assert.equal(matchKeywords('للأب', ATTACHED('كتاب')), undefined, 'a keyword without the article loses no letters');
});

test('attachedLetters: a keyword that is empty after normalization matches nothing', () => {
  for (const text of ['و', 'بال', 'للسعر']) assert.equal(matchKeywords(text, ATTACHED('؟!')), undefined, text);
});

test('attachedLetters: ل before a word that starts with ل', () => {
  assert.equal(matchKeywords('للبن', ATTACHED('اللبن'))?.rule.id, 'k');
  assert.equal(matchKeywords('وللبن', ATTACHED('اللبن'))?.rule.id, 'k');
  assert.equal(matchKeywords('للبن', ATTACHED('لبن'))?.rule.id, 'k');
  assert.equal(matchKeywords('الحمد لله', ATTACHED('الله'))?.rule.id, 'k');
});

test('attachedLetters: أل, إل and آل at the start of a keyword are not the article', () => {
  for (const [keyword, text] of [
    ['آلة', 'الحمد لله'],
    ['📞 آلة', 'الحمد لله'],
    ['آلي', 'للي'],
    ['ألعاب', 'للعاب'],
    ['ألعاب'.normalize('NFD'), 'للعاب'],
    ['ألم', 'للم'],
    // Typed without the hamza or the madda, as most people do.
    ['الة', 'الحمد لله'],
    ['الي', 'للي'],
    ['الة قهوة', 'لله قهوة']
  ] as const) {
    assert.equal(matchKeywords(text, ATTACHED(keyword)), undefined, keyword);
    assert.equal(createKeywordRouter(ATTACHED(keyword))(text), undefined, keyword);
  }
  for (const text of ['آلة', 'للآلة', 'بآلة', 'والآلة', 'الالة']) {
    assert.equal(matchKeywords(text, ATTACHED('آلة'))?.rule.id, 'k', text);
    assert.equal(matchKeywords(text, ATTACHED('الة'))?.rule.id, 'k', text);
  }
  assert.equal(matchKeywords('للأسعار', ATTACHED('الأسعار'))?.rule.id, 'k', 'a hamza after the article changes nothing');
});

test('attachedLetters: in a phrase only the first word can carry them', () => {
  assert.equal(matchKeywords('وساعات العمل؟', ATTACHED('ساعات العمل'))?.rule.id, 'k');
  assert.equal(matchKeywords('سؤال عن الساعات العمل', ATTACHED('ساعات العمل'))?.rule.id, 'k');
  assert.equal(matchKeywords('ساعات بالعمل', ATTACHED('ساعات العمل')), undefined);
  assert.equal(matchKeywords('وساعات', ATTACHED('ساعات العمل')), undefined);
  assert.equal(matchKeywords('ومتى يصل الطلب؟', ATTACHED('متى يصل الطلب'))?.rule.id, 'k');
  assert.equal(matchKeywords('ومتى يصل المنتج؟', ATTACHED('متى يصل الطلب')), undefined);
});

test('attachedLetters: exact and prefix modes keep their position rule', () => {
  assert.equal(matchKeywords('والسعر؟', ATTACHED('سعر', 'exact'))?.rule.id, 'k');
  assert.equal(matchKeywords('والسعر كم', ATTACHED('سعر', 'exact')), undefined);
  assert.equal(matchKeywords('والسعر كم', ATTACHED('سعر', 'prefix'))?.rule.id, 'k');
  assert.equal(matchKeywords('كم السعر', ATTACHED('سعر', 'prefix')), undefined);
});

test('attachedLetters: works in front of a Latin word, and on short keywords matches greetings too', () => {
  assert.equal(matchKeywords('باقة الـVIP', ATTACHED('vip'))?.rule.id, 'k');
  // Documented: this is why the option is a poor fit for a word as short as "كم".
  assert.equal(matchKeywords('بكم هذا', ATTACHED('كم'))?.rule.id, 'k');
  assert.equal(matchKeywords('مرحبا بكم', ATTACHED('كم'))?.rule.id, 'k');
  // The rules that the README advises instead.
  const route = createKeywordRouter([
    { id: 'price', keywords: ['سعر', 'أسعار'], attachedLetters: true },
    { id: 'how-much', keywords: ['كم'] },
    { id: 'for-how-much', keywords: ['بكم'], match: 'prefix' }
  ]);
  const expected = {
    'السلام عليكم كم سعر البيتزا': 'price',
    'والأسعار من فضلكم': 'price',
    'هلا كم الحساب': 'how-much',
    'بكم هذا؟': 'for-how-much',
    'مرحبا بكم': undefined,
    'السلام عليكم بكم هذا': undefined
  };
  for (const [text, id] of Object.entries(expected)) assert.equal(route(text)?.rule.id, id, text);
});

test('createKeywordRouter: attachedLetters works the same and must be a boolean', () => {
  const route = createKeywordRouter(ATTACHED('السعر'));
  assert.equal(route('وللسعر')?.keyword, 'السعر');
  assert.equal(route('الأسعار'), undefined);
  const bad = { id: 'a', keywords: ['x'], attachedLetters: 'yes' } as unknown as KeywordRule;
  assert.throws(() => createKeywordRouter([bad]), /attachedLetters must be true or false/);
});
