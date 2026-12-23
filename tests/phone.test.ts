import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizePhone } from '../src/phone.js';
import { ConfigurationError, MessageInputError } from '../src/errors.js';

test('normalizePhone: plus sign with spaces', () => {
  assert.equal(normalizePhone('+966 50 123 4567'), '966501234567');
});

test('normalizePhone: 00 international prefix', () => {
  assert.equal(normalizePhone('00966501234567'), '966501234567');
});

test('normalizePhone: the dashes of web pages and word processors', () => {
  for (const dash of ['\u2010', '\u2011', '\u2013', '\u2014', '\uFF0D']) {
    assert.equal(normalizePhone(`+966 50${dash}123${dash}4567`), '966501234567', dash);
  }
});

test('normalizePhone: dashes', () => {
  assert.equal(normalizePhone('966-50-123-4567'), '966501234567');
});

test('normalizePhone: parentheses and dots', () => {
  assert.equal(normalizePhone('(966) 50.123.4567'), '966501234567');
});

test('normalizePhone: Arabic-Indic digits', () => {
  assert.equal(normalizePhone('+٩٦٦ ٥٠ ١٢٣ ٤٥٦٧'), '966501234567');
});

test('normalizePhone: Persian digits', () => {
  assert.equal(normalizePhone('۰۰۹۶۶۵۰۱۲۳۴۵۶۷'), '966501234567');
});

test('normalizePhone: invisible characters from pasted text are ignored', () => {
  assert.equal(normalizePhone('\u200E+966 50 123 4567\u200F'), '966501234567');
  // Zero-width space, byte order mark and soft hyphen.
  assert.equal(normalizePhone('\uFEFF+966\u200B50\u00AD1234567'), '966501234567');
});

test('normalizePhone: national number with defaultCountryCode drops the leading 0', () => {
  assert.equal(normalizePhone('0501234567', { defaultCountryCode: '966' }), '966501234567');
});

test('normalizePhone: national number without defaultCountryCode throws', () => {
  assert.throws(() => normalizePhone('0501234567'), MessageInputError);
});

test('normalizePhone: defaultCountryCode is not applied to international numbers', () => {
  assert.equal(normalizePhone('+971 50 123 4567', { defaultCountryCode: '966' }), '971501234567');
});

test('normalizePhone: length boundaries 8 and 15 accepted, 7 and 16 refused', () => {
  assert.equal(normalizePhone('12345678'), '12345678');
  assert.equal(normalizePhone('123456789012345'), '123456789012345');
  assert.throws(() => normalizePhone('1234567'), MessageInputError);
  assert.throws(() => normalizePhone('1234567890123456'), MessageInputError);
});

test('normalizePhone: letters, empty input and a plus in the middle are refused', () => {
  assert.throws(() => normalizePhone('966abc501234567'), MessageInputError);
  assert.throws(() => normalizePhone('   '), MessageInputError);
  assert.throws(() => normalizePhone('966+501234567'), MessageInputError);
});

test('normalizePhone: a number starting with 0 after the plus is refused', () => {
  assert.throws(() => normalizePhone('+0501234567'), MessageInputError);
});

test('normalizePhone: a bracketed trunk 0 after the country code is dropped', () => {
  assert.equal(normalizePhone('+966 (0) 50 123 4567'), '966501234567');
});

test('normalizePhone: a plus sign inside brackets', () => {
  assert.equal(normalizePhone('(+966) 50 123 4567'), '966501234567');
  assert.equal(normalizePhone('( +213) 0550 12 34 56'), '213550123456');
  assert.throws(() => normalizePhone('(966+) 50 123 4567'), MessageInputError);
});

test('normalizePhone: a very long input is refused at once', () => {
  // Each "(0)" removed used to uncover the next one: 100 KB of this took 20 seconds.
  const nested = `+${'('.repeat(30_000)}${'0)'.repeat(30_000)}`;
  const start = performance.now();
  assert.throws(() => normalizePhone(nested), (err: unknown) => {
    assert.ok(err instanceof MessageInputError);
    assert.match(err.message, /too long/);
    return true;
  });
  assert.ok(performance.now() - start < 1000);
  assert.equal(normalizePhone('\u202A+966 (0) 50 123 4567\u202C'.padEnd(255)), '966501234567', 'padded, as a database can return it');
});

test('normalizePhone: bad defaultCountryCode throws ConfigurationError', () => {
  // The number 39 would drop the 0 that belongs to an Italian landline.
  for (const bad of ['+966', '0', '1234', '', 39 as unknown as string]) {
    assert.throws(() => normalizePhone('0501234567', { defaultCountryCode: bad }), ConfigurationError, String(bad));
  }
});

test('normalizePhone: Hungary dials 06 before a national number, not 0', () => {
  for (const input of ['06 20 123 4567', '+36 06 20 123 4567', '+36 20 123 4567', '020 123 4567']) {
    assert.equal(normalizePhone(input, { defaultCountryCode: '36' }), '36201234567', input);
  }
  const hu = { defaultCountryCode: '36', nationalNumberLength: [8, 9] };
  assert.equal(normalizePhone('06 1 234 5678', hu), '3612345678');
  assert.equal(normalizePhone('06 20 123 4567', hu), '36201234567');
});

test('normalizePhone: the 8 dialled before national numbers in Russia, Kazakhstan, Belarus and Turkmenistan', () => {
  const ru = { defaultCountryCode: '7', nationalNumberLength: 10 };
  // Without the option 8 495 ... reads as a number in Vietnam (84).
  for (const input of ['8 (495) 123-45-67', '495 123 45 67', '+7 495 123-45-67', '74951234567']) {
    assert.equal(normalizePhone(input, ru), '74951234567', input);
  }
  assert.equal(normalizePhone('84951234567', { defaultCountryCode: '7' }), '84951234567');
  assert.equal(normalizePhone('8 029 492-84-06', { defaultCountryCode: '375', nationalNumberLength: 9 }), '375294928406');
  assert.equal(normalizePhone('8 65 12 34 56', { defaultCountryCode: '993', nationalNumberLength: 8 }), '99365123456');
  // Elsewhere an 8 in front has no such meaning.
  assert.equal(normalizePhone('8613812345678', { defaultCountryCode: '213', nationalNumberLength: 12 }), '8613812345678');
});

test('normalizePhone: a trunk 0 left after the country code is dropped', () => {
  const cases: [string, string][] = [
    ['+213 0550123456', '213550123456'],
    ['00213 0550 12 34 56', '213550123456'],
    ['+٢١٣ ٠٥٥٠ ١٢ ٣٤ ٥٦', '213550123456'],
    ['+966 050 123 4567', '966501234567'],
    ['+44 07911 123456', '447911123456'],
    ['+20 010 1234 5678', '201012345678'],
    ['+91 09876543210', '919876543210'],
    ['+966 (0) 050 123 4567', '966501234567']
  ];
  for (const [input, expected] of cases) assert.equal(normalizePhone(input), expected, input);
});

test('normalizePhone: a 0 that is part of the number is kept', () => {
  const cases: [string, string][] = [
    ['+39 06 1234 5678', '390612345678'],
    ['+39 (0)6 1234 5678', '390612345678'],
    ['+225 07 12 34 56 78', '2250712345678'],
    ['+225 (0)7 12 34 56 78', '2250712345678'],
    ['+229 01 97 12 34 56', '2290197123456'],
    ['+226 07 12 34 56', '22607123456'],
    ['+242 06 612 3456', '242066123456'],
    ['+378 0549 123456', '3780549123456']
  ];
  for (const [input, expected] of cases) assert.equal(normalizePhone(input), expected, input);
});

test('normalizePhone: after the country code, only a single 0 is ever dropped', () => {
  // Some countries have toll-free numbers that start with 00 (Uruguay, Japan), and Rwanda has landlines with 06.
  assert.equal(normalizePhone('+598 0004 123456'), '5980004123456');
  assert.equal(normalizePhone('+250 06 123456'), '25006123456');
  assert.equal(normalizePhone('06 123456', { defaultCountryCode: '250' }), '25006123456');
  assert.equal(normalizePhone('+250 0788 123 456'), '250788123456');
});

test('normalizePhone: a bracketed 0 is kept only where the number can start with it', () => {
  const cases: [string, string][] = [
    ['+226 (0)7 12 34 56', '22607123456'],
    ['+226 (0)70 12 34 56', '22670123456'],
    ['+225 (0)27 20 30 40 50', '2252720304050'],
    ['+229 (0)1 97 12 34 56', '2290197123456'],
    ['+242 (0)6 612 3456', '242066123456'],
    ['+378 (0)549 123456', '3780549123456'],
    ['+378 (0)66 66 12 12', '37866661212'],
    ['+992 (0)92 777 0000', '992927770000']
  ];
  for (const [input, expected] of cases) assert.equal(normalizePhone(input), expected, input);
});

test('normalizePhone: a bracketed 0 before an Italian 3 could be a landline or a mobile, so it is refused', () => {
  assert.throws(() => normalizePhone('+39 (0) 347 1234567'), (err: unknown) => {
    assert.ok(err instanceof MessageInputError);
    assert.match(err.message, /ambiguous/);
    return true;
  });
  assert.equal(normalizePhone('+39 347 1234567'), '393471234567');
});

test('normalizePhone: a bracketed 0 after digits marks a country code even without a plus', () => {
  assert.equal(normalizePhone('966 (0) 50 123 4567'), '966501234567');
  assert.equal(normalizePhone('966 (0) 50 123 4567', { defaultCountryCode: '213' }), '966501234567');
  assert.equal(normalizePhone('(0) 50 123 4567', { defaultCountryCode: '966' }), '966501234567');
});

test('normalizePhone: a national number keeps its 0 where the 0 is part of the number', () => {
  assert.equal(normalizePhone('06 1234 5678', { defaultCountryCode: '39' }), '390612345678');
  assert.equal(normalizePhone('07 12 34 56 78', { defaultCountryCode: '225' }), '2250712345678');
});

test('normalizePhone: nationalNumberLength accepts a national number written without its 0', () => {
  const dz = { defaultCountryCode: '213', nationalNumberLength: 9 };
  for (const input of ['550123456', '0550123456', '+213550123456', '213550123456', '00213550123456', '+213 0550123456']) {
    assert.equal(normalizePhone(input, dz), '213550123456', input);
  }
  // A 10-digit Indian number may itself start with 91: only the length tells the two apart.
  const india = { defaultCountryCode: '91', nationalNumberLength: 10 };
  assert.equal(normalizePhone('9198765432', india), '919198765432');
  assert.equal(normalizePhone('919198765432', india), '919198765432');
});

test('normalizePhone: nationalNumberLength takes several lengths and checks national numbers', () => {
  const dz = { defaultCountryCode: '213', nationalNumberLength: [8, 9] };
  assert.equal(normalizePhone('021 30 12 34', dz), '21321301234');
  assert.equal(normalizePhone('21301234', dz), '21321301234');
  assert.throws(() => normalizePhone('055012345', { defaultCountryCode: '213', nationalNumberLength: 9 }), /9 digits, got 8/);
  assert.throws(() => normalizePhone('05501234567', dz), /8 or 9 digits, got 10/);
  // A number from abroad is not measured against the national length.
  assert.equal(normalizePhone('+33612345678', dz), '33612345678');
});

test('normalizePhone: without nationalNumberLength, a national number read as an impossible international one is refused', () => {
  // 550123456 would be Brazil (55) and then 0123456, and no Brazilian number starts with 0.
  assert.throws(() => normalizePhone('550123456', { defaultCountryCode: '213' }), (err: unknown) => {
    assert.ok(err instanceof MessageInputError);
    assert.match(err.message, /nationalNumberLength/);
    assert.ok(!err.message.includes('550123456'), 'the error must not repeat the phone number');
    return true;
  });
  assert.throws(() => normalizePhone('2130550123456', { defaultCountryCode: '213' }), /country code 213/);
});

test('normalizePhone: digits only are taken as they are without defaultCountryCode, so a wa_id never changes', () => {
  for (const waId of ['966501234567', '16505551234', '5215512345678', '2250712345678', '390612345678']) {
    assert.equal(normalizePhone(waId), waId);
  }
});

test('normalizePhone: bad nationalNumberLength throws ConfigurationError', () => {
  assert.throws(() => normalizePhone('+213550123456', { nationalNumberLength: 9 }), /needs defaultCountryCode/);
  for (const bad of [0, 3, 15, 8.5, Number.NaN, [], [9, 0], '9' as unknown as number]) {
    assert.throws(
      () => normalizePhone('+213550123456', { defaultCountryCode: '213', nationalNumberLength: bad }),
      ConfigurationError,
      JSON.stringify(bad)
    );
  }
});
