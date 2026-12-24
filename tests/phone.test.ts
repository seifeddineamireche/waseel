import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizePhone } from '../src/phone.js';
import { ConfigurationError, MessageInputError } from '../src/errors.js';

test('normalizePhone: plus sign with spaces', () => {
  assert.equal(normalizePhone('+966 50 123 4567'), '966501234567');
});

test('normalizePhone: 00 international prefix', () => {
  assert.equal(normalizePhone('00966501234567'), '966501234567');
  assert.equal(normalizePhone('(00 966) 50 123 4567'), '966501234567');
  assert.equal(normalizePhone('00966500123456'), '966500123456', 'another 00 in the number stays');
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

test('normalizePhone: a number that a spreadsheet saved as a decimal is refused, because its .0 would add a digit', () => {
  const saudi = { defaultCountryCode: '966', nationalNumberLength: 9 };
  for (const input of [
    '966501234567.0', '+966501234567.0', '501234567.0', '501234567.00', ' ٩٦٦٥٠١٢٣٤٥٦٧.٠ ',
    '501234567.0000', '966 50 123 4567.0', '+966-50-123-4567.0'
  ]) {
    assert.throws(() => normalizePhone(input, saudi), /phone number ends in \.0/, input);
  }
  // Dots that people write between the groups of a number.
  assert.equal(normalizePhone('+33 1.23.45.67.00'), '33123456700');
  assert.equal(normalizePhone('01 23 45 67.00', { defaultCountryCode: '33' }), '33123456700');
  assert.equal(normalizePhone('966.501.234.500'), '966501234500');
  assert.equal(normalizePhone('+352 26.12.34.0'), '3522612340');
  assert.equal(normalizePhone('+49 89 1234567.01'), '4989123456701');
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

test('normalizePhone: a plus after the number, as people type it in right-to-left text, counts as one in front', () => {
  for (const input of ['966501234567+', '٩٦٦٥٠١٢٣٤٥٦٧+', '966 50 123 4567 +', '(966) 050 123 4567+', '\u200F966501234567+\u200F']) {
    assert.equal(normalizePhone(input), '966501234567', input);
    assert.equal(normalizePhone(input, { defaultCountryCode: '213', nationalNumberLength: 12 }), '966501234567', input);
  }
  assert.throws(() => normalizePhone('0501234567+', { defaultCountryCode: '966' }), /must not start with 0/);
});

test('normalizePhone: + and 00 together, as a form that puts a + in front gives them', () => {
  for (const input of ['+00966501234567', '+ 00 966 50 123 4567', '(+00966) 050 123 4567']) assert.equal(normalizePhone(input), '966501234567', input);
});

test('normalizePhone: a plus in the middle is named as the problem', () => {
  for (const input of ['966+501234567', '(966+) 50 123 4567', '00+966501234567', '++966501234567', '+966501234567+', '+966501234567 +966507654321']) {
    assert.throws(() => normalizePhone(input), /has a \+ in the wrong place/, input);
  }
  assert.throws(() => normalizePhone('+966x501234567'), /characters other than digits/);
});

test('normalizePhone: 011, 0011 and 001, which some countries dial before a foreign number, are refused and not read as country code 1', () => {
  const cases: [string, string?][] = [
    ['0011 966 50 123 4567'],
    ['0011 966 50 123 4567', '61'],
    ['001 966 50 123 4567', '65'],
    ['011 966 50 123 4567', '1'],
    ['011 964 770 123 4567', '1'],
    ['011 33 6 12 34 56 78', '1'],
    ['0011 298 211234'], // 11 digits as well, but no area code starts with a 1
    ['001 212 555 012'] // a digit is missing
  ];
  for (const [input, defaultCountryCode] of cases) {
    assert.throws(() => normalizePhone(input, { defaultCountryCode }), /country code 1 has 10 digits after it.* not with 011, 0011 or 001/, input);
  }
  assert.equal(normalizePhone('001 212 555 0123'), '12125550123');
  assert.equal(normalizePhone('0 212 555 0123', { defaultCountryCode: '1' }), '12125550123');
  assert.equal(normalizePhone('00 1 (0) 212 555 0123'), '12125550123');
});

test('normalizePhone: a 0 before the default country code is refused, because one more 0 or a + was meant', () => {
  const cases: [string, string][] = [
    ['0966501234567', '966'],
    ['0 213 550 12 34 56', '213'],
    ['0201012345678', '20'],
    ['096512345678', '965'],
    ['096170123456', '961']
  ];
  for (const [input, defaultCountryCode] of cases) {
    assert.throws(() => normalizePhone(input, { defaultCountryCode }), new RegExp(`write \\+ or 00 before country code ${defaultCountryCode}`), input);
  }
  // National numbers can start with the digits of their own country code.
  assert.equal(normalizePhone('0 9198765432', { defaultCountryCode: '91' }), '919198765432');
  assert.equal(normalizePhone('0491 1234567', { defaultCountryCode: '49' }), '494911234567');
  assert.equal(normalizePhone('055 99912 3456', { defaultCountryCode: '55' }), '5555999123456');
});

test('normalizePhone: each refusal says what is wrong', () => {
  const cases: [unknown, RegExp][] = [
    [undefined, /must be a string/],
    [966501234567, /must be a string/],
    ['', /is empty/],
    [' \u200B ', /is empty/],
    ['966abc501234567', /characters other than digits/],
    ['0501234567', /leading 0 is national: write it with \+/],
    ['+0501234567', /must not start with 0/],
    ['1234567', /8 to 15 digits, got 7/],
    ['1234567890123456', /8 to 15 digits, got 16/]
  ];
  for (const [input, message] of cases) {
    assert.throws(() => normalizePhone(input as string), (err: unknown) => {
      assert.ok(err instanceof MessageInputError, String(input));
      assert.match(err.message, message);
      return true;
    });
  }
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
  assert.equal(normalizePhone('+966501234567'.padEnd(200, '-')), '966501234567');
  assert.throws(() => normalizePhone('+966501234567'.padEnd(201, '-')), /too long/);
});

test('normalizePhone: a country code in place of the options is an error, because it would be ignored', () => {
  assert.throws(() => normalizePhone('501234567', '966' as never), { name: 'ConfigurationError', message: /the options must be an object, such as \{ defaultCountryCode: '966' \}/ });
  for (const country of ['+966', 'SA', 'dz']) assert.throws(() => normalizePhone('501234567', country as never), { name: 'ConfigurationError' }, country);
  // What a caller of its own gives there is no option: the index in map(), or the earlier value in a setter of Mongoose.
  assert.deepEqual(['+966501234567', '+213550123456'].map(normalizePhone as (input: string) => string), ['966501234567', '213550123456']);
  for (const other of ['966501234567', '+213 550 12 34 56', 'phone', '', null]) assert.equal(normalizePhone('+213550123456', other as never), '213550123456', String(other));
});

test('normalizePhone: bad defaultCountryCode throws ConfigurationError', () => {
  // The number 39 would drop the 0 that belongs to an Italian landline.
  for (const bad of ['+966', '0', '1234', '', 39 as unknown as string]) {
    assert.throws(() => normalizePhone('0501234567', { defaultCountryCode: bad }), ConfigurationError, String(bad));
    assert.throws(() => normalizePhone('0501234567', { defaultCountryCode: bad }), /defaultCountryCode must be a string of 1 to 3 digits/);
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

test('normalizePhone: the 8 dialled before national numbers in Russia, Kazakhstan, Belarus, Lithuania and Turkmenistan', () => {
  const ru = { defaultCountryCode: '7', nationalNumberLength: 10 };
  // Without the option 8 495 ... reads as a number in Vietnam (84).
  for (const input of ['8 (495) 123-45-67', '495 123 45 67', '+7 495 123-45-67', '74951234567']) {
    assert.equal(normalizePhone(input, ru), '74951234567', input);
  }
  assert.equal(normalizePhone('84951234567', { defaultCountryCode: '7' }), '84951234567');
  assert.equal(normalizePhone('8 029 492-84-06', { defaultCountryCode: '375', nationalNumberLength: 9 }), '375294928406');
  assert.equal(normalizePhone('8 65 12 34 56', { defaultCountryCode: '993', nationalNumberLength: 8 }), '99365123456');
  // Lithuania dials 0 now. Older lists have an 8, which would read as China (86) or Hong Kong (852).
  for (const input of ['8 612 34567', '(8 612) 34567', '0 612 34567', '612 34567']) {
    assert.equal(normalizePhone(input, { defaultCountryCode: '370', nationalNumberLength: 8 }), '37061234567', input);
  }
  assert.equal(normalizePhone('(8 5) 212 3456', { defaultCountryCode: '370', nationalNumberLength: 8 }), '37052123456');
  // Elsewhere an 8 in front has no such meaning.
  assert.equal(normalizePhone('8613812345678', { defaultCountryCode: '213', nationalNumberLength: 12 }), '8613812345678');
});

test('normalizePhone: the 8 left after the country code is dropped where the number is one digit too long with it', () => {
  const cases: [string, string][] = [
    ['+7 8 912 345-67-89', '79123456789'],
    ['+7 (8701) 123 45 67', '77011234567'],
    ['007 8 912 345 67 89', '79123456789'],
    ['+375 8 029 491-19-11', '375294911911'],
    ['+370 8 612 34567', '37061234567'],
    ['+993 8 65 123456', '99365123456'],
    // Numbers that start with an 8 of their own.
    ['+7 800 555 35 35', '78005553535'],
    ['+375 800 100 00 00', '3758001000000'],
    ['+370 800 12345', '37080012345']
  ];
  for (const [input, expected] of cases) assert.equal(normalizePhone(input), expected, input);
  assert.equal(normalizePhone('7 8 912 345-67-89', { defaultCountryCode: '7', nationalNumberLength: 10 }), '79123456789');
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
    ['+375 (029) 491-19-11', '375294911911'],
    ['+966 (0) 050 123 4567', '966501234567']
  ];
  for (const [input, expected] of cases) assert.equal(normalizePhone(input), expected, input);
});

test('normalizePhone: the trunk 0 of the Arab countries that dial one, and of other common destinations', () => {
  const national: [string, string][] = [
    ['20', '010 1234 5678'],
    ['212', '0612 345678'],
    ['213', '0550 12 34 56'],
    ['218', '091 234 5678'],
    ['249', '091 123 1234'],
    ['961', '03 123 456'],
    ['962', '079 012 3456'],
    ['963', '0944 567 890'],
    ['964', '0791 234 5678'],
    ['966', '050 123 4567'],
    ['967', '0712 345 678'],
    ['970', '0599 123 456'],
    ['971', '050 123 4567'],
    ['33', '06 12 34 56 78'],
    ['44', '07911 123456'],
    ['49', '0151 23456789'],
    ['90', '0501 234 56 78'],
    ['234', '0802 123 4567'],
    ['380', '050 123 4567']
  ];
  for (const [code, number] of national) {
    const expected = code + number.replaceAll(' ', '').slice(1);
    assert.equal(normalizePhone(number, { defaultCountryCode: code }), expected, number);
    assert.equal(normalizePhone(`+${code} ${number}`), expected, `+${code} ${number}`);
    assert.equal(normalizePhone(`+${code} (0) ${number.slice(1)}`), expected, `+${code} (0) ${number.slice(1)}`);
  }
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
    ['+378 (0)66 60 54 98', '37866605498'],
    ['+992 (0)92 777 0000', '992927770000'],
    ['+992 (0)7 123 45 67', '992071234567'],
    // Both the bracketed 0 and the one that belongs to the number.
    ['+225 (0)05 12 34 56 78', '2250512345678'],
    ['+226 (0)07 12 34 56', '22607123456'],
    ['+229 (0)01 97 12 34 56', '2290197123456'],
    ['+242 (0)06 612 3456', '242066123456'],
    ['+992 (0)07 123 45 67', '992071234567']
  ];
  for (const [input, expected] of cases) assert.equal(normalizePhone(input), expected, input);
});

test('normalizePhone: a bracketed 0 before an Italian 3 could be a landline or a mobile, so it is refused', () => {
  for (const input of ['+39 (0) 347 1234567', '+39 (0) 347 0612345']) {
    assert.throws(() => normalizePhone(input), (err: unknown) => {
      assert.ok(err instanceof MessageInputError);
      assert.match(err.message, /ambiguous/);
      return true;
    });
  }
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

test('normalizePhone: with nationalNumberLength, a trunk 0 after the default country code is dropped without a plus too', () => {
  const cases: [string, string, number[], string][] = [
    ['966 0501234567', '966', [9], '966501234567'],
    ['2130550123456', '213', [8, 9], '213550123456'],
    ['213-021-23-45-67', '213', [8, 9], '21321234567'],
    ['36 06 20 123 4567', '36', [8, 9], '36201234567'], // Hungary dials 06, not 0.
    ['241 06 04 60 68', '241', [7, 8], '24106046068'] // Gabon has numbers that start with a 0.
  ];
  for (const [input, defaultCountryCode, nationalNumberLength, digits] of cases) {
    assert.equal(normalizePhone(input, { defaultCountryCode, nationalNumberLength }), digits, input);
  }
  // Not the length of a national number, and the code of another country: 49012345 can be a landline of Adrar without its 0.
  for (const input of ['966 050123456', '966 05012345678', '49012345', '490301234567']) {
    assert.throws(() => normalizePhone(input, { defaultCountryCode: '966', nationalNumberLength: 9 }), /has a 0 after country code/, input);
  }
});

test('normalizePhone: a number that is national or starts with the default country code, both with a right length, is refused', () => {
  // Indonesian mobile numbers have 9 to 12 digits after the 0, and 62 is the country code.
  const indonesia = { defaultCountryCode: '62', nationalNumberLength: [9, 10, 11, 12] };
  for (const input of ['62812345678', '620812345678']) {
    assert.throws(() => normalizePhone(input, indonesia), /national, or start with country code 62: write it with \+/, input);
  }
  assert.equal(normalizePhone('81234567890', indonesia), '6281234567890');
  assert.equal(normalizePhone('6281234567890', indonesia), '6281234567890'); // 13 digits: only the second reading fits
  assert.equal(normalizePhone('0812345678', indonesia), '62812345678');
  assert.equal(normalizePhone('+62812345678', indonesia), '62812345678');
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
  // The last one has a 0 that no number in Algeria starts with. Still, a wa_id from Meta is not ours to judge.
  for (const waId of ['966501234567', '16505551234', '5215512345678', '2250712345678', '390612345678', '2130550123456']) {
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
    assert.throws(
      () => normalizePhone('+213550123456', { defaultCountryCode: '213', nationalNumberLength: bad }),
      /nationalNumberLength must be a whole number from 4 to 14/
    );
  }
  assert.equal(normalizePhone('+213550123456', { defaultCountryCode: '213', nationalNumberLength: [4, 14] }), '213550123456');
});
