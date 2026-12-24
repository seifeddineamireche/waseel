import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runInNewContext } from 'node:vm';
import { SERVICE_WINDOW_MS, isWithinServiceWindow, serviceWindowEndsAt } from '../src/window.js';
import { MessageInputError } from '../src/errors.js';

const T0 = 1_700_000_000_000;

test('SERVICE_WINDOW_MS is 24 hours', () => {
  assert.equal(SERVICE_WINDOW_MS, 86_400_000);
});

test('isWithinServiceWindow: one minute before the end is inside', () => {
  assert.equal(isWithinServiceWindow(T0, T0 + SERVICE_WINDOW_MS - 60_000), true);
});

test('isWithinServiceWindow: exactly 24 hours counts as closed', () => {
  assert.equal(isWithinServiceWindow(T0, T0 + SERVICE_WINDOW_MS), false);
  assert.equal(isWithinServiceWindow(T0, T0 + SERVICE_WINDOW_MS - 1), true);
});

test('isWithinServiceWindow: after 25 hours is closed', () => {
  assert.equal(isWithinServiceWindow(T0, T0 + 25 * 60 * 60 * 1000), false);
});

test('isWithinServiceWindow: a Date and now as a Date', () => {
  assert.equal(isWithinServiceWindow(new Date(T0), new Date(T0 + 1000)), true);
});

test('isWithinServiceWindow: a Date of another realm, as structuredClone gives in Jest', () => {
  const other = runInNewContext(`new Date(${T0})`) as Date;
  assert.ok(!(other instanceof Date));
  assert.equal(isWithinServiceWindow(other, T0 + 1000), true);
});

test('a number of epoch seconds is an error, and not a window that closed in 1970', () => {
  const seconds = T0 / 1000;
  for (const run of [() => isWithinServiceWindow(seconds, T0 + 1000), () => serviceWindowEndsAt(seconds)]) {
    assert.throws(run, { name: 'MessageInputError', message: /lastUserMessageAt is in seconds: multiply it by 1000/ });
  }
  assert.equal(isWithinServiceWindow(0, T0), false); // as some databases store "never"
});

test('isWithinServiceWindow: a webhook timestamp string is epoch seconds', () => {
  const seconds = String(T0 / 1000);
  assert.equal(isWithinServiceWindow(seconds, T0 + 1000), true);
  assert.equal(isWithinServiceWindow(` ${seconds}\n`, T0 + 1000), true);
  assert.equal(isWithinServiceWindow(seconds, T0 + SERVICE_WINDOW_MS + 1000), false);
});

test('isWithinServiceWindow: an ISO string', () => {
  const iso = new Date(T0).toISOString();
  assert.equal(isWithinServiceWindow(iso, T0 + 1000), true);
  assert.equal(isWithinServiceWindow(iso, T0 + SERVICE_WINDOW_MS), false);
});

test('isWithinServiceWindow: a last message in the future counts as inside', () => {
  assert.equal(isWithinServiceWindow(T0 + 5000, T0), true);
});

test('isWithinServiceWindow: a last message long after now is an error, and not a window that never closes', () => {
  const now = new Date(T0);
  for (const run of [
    () => isWithinServiceWindow(now, T0 - SERVICE_WINDOW_MS), // the other way round
    () => [now].filter(isWithinServiceWindow), // the index in place of now
    () => isWithinServiceWindow(now, SERVICE_WINDOW_MS), // a length of time in place of now
    () => isWithinServiceWindow(T0 * 1000, T0)
  ]) {
    assert.throws(run, { name: 'MessageInputError', message: /lastUserMessageAt is a day or more after now: give the time of the last message first, and then the current time, .* If you do, look at the values, and at the clock of this computer$/ });
  }
  assert.equal(isWithinServiceWindow(T0 + SERVICE_WINDOW_MS - 1, T0), true);
});

test('isWithinServiceWindow: now is read in the same forms as the last message', () => {
  const later = T0 + SERVICE_WINDOW_MS;
  for (const now of [new Date(later), later, new Date(later).toISOString(), String(later / 1000)]) {
    assert.equal(isWithinServiceWindow(T0, now), false);
    assert.equal(isWithinServiceWindow(T0 + 1000, now), true);
  }
});

test('isWithinServiceWindow: now defaults to the current time', () => {
  assert.equal(isWithinServiceWindow(Date.now() - 1000), true);
  assert.equal(isWithinServiceWindow(Date.now() - SERVICE_WINDOW_MS - 1000), false);
});

test('serviceWindowEndsAt: adds 24 hours for each input form', () => {
  const expected = T0 + SERVICE_WINDOW_MS;
  assert.equal(serviceWindowEndsAt(T0).getTime(), expected);
  assert.equal(serviceWindowEndsAt(new Date(T0)).getTime(), expected);
  assert.equal(serviceWindowEndsAt(String(T0 / 1000)).getTime(), expected);
  assert.equal(serviceWindowEndsAt(new Date(T0).toISOString()).getTime(), expected);
  assert.equal(serviceWindowEndsAt('2026-01-31').toISOString(), '2026-02-01T00:00:00.000Z');
});

test('invalid dates throw MessageInputError', () => {
  const LAST_DATE = 8.64e15; // The last time a Date can hold. The window would end after it.
  const invalid = [
    'not a date',
    '',
    Number.NaN,
    Number.POSITIVE_INFINITY,
    new Date('x'),
    LAST_DATE + 1,
    // A field that is missing from the caller's database.
    undefined as unknown as string,
    null as unknown as string,
    // 13 digits is milliseconds, not a webhook timestamp in seconds.
    String(T0),
    // The sender's number instead of the time of the message: the window would never close.
    '966501234567',
    '16505551234'
  ];
  for (const value of invalid) {
    assert.throws(() => serviceWindowEndsAt(value), /^MessageInputError: .*lastUserMessageAt is not a valid date/, String(value));
    assert.throws(() => isWithinServiceWindow(value), /^MessageInputError: .*lastUserMessageAt is not a valid date/, String(value));
  }
  assert.throws(() => serviceWindowEndsAt(LAST_DATE), /^MessageInputError: .*lastUserMessageAt is not a valid date/);
  assert.throws(() => isWithinServiceWindow(T0, Number.NaN), /^MessageInputError: .*now is not a valid date/);
});
