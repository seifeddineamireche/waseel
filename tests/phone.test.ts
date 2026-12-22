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

test('normalizePhone: direction marks from pasted text are ignored', () => {
  assert.equal(normalizePhone('\u200E+966 50 123 4567\u200F'), '966501234567');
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

test('normalizePhone: bad defaultCountryCode throws ConfigurationError', () => {
  assert.throws(() => normalizePhone('0501234567', { defaultCountryCode: '+966' }), ConfigurationError);
});
