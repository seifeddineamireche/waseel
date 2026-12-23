import { test } from 'node:test';
import assert from 'node:assert/strict';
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

test('isWithinServiceWindow: a webhook timestamp string is epoch seconds', () => {
  const seconds = String(T0 / 1000);
  assert.equal(isWithinServiceWindow(seconds, T0 + 1000), true);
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
});

test('invalid dates throw MessageInputError', () => {
  assert.throws(() => serviceWindowEndsAt('not a date'), MessageInputError);
  assert.throws(() => serviceWindowEndsAt(''), MessageInputError);
  assert.throws(() => serviceWindowEndsAt(Number.NaN), MessageInputError);
  assert.throws(() => serviceWindowEndsAt(new Date('x')), MessageInputError);
  assert.throws(() => isWithinServiceWindow('nope'), MessageInputError);
  // 13 digits is milliseconds, not a webhook timestamp in seconds.
  assert.throws(() => serviceWindowEndsAt(String(T0)), MessageInputError);
  // The sender's number instead of the time of the message: the window would never close.
  for (const phone of ['966501234567', '16505551234']) assert.throws(() => isWithinServiceWindow(phone), MessageInputError);
  assert.throws(() => isWithinServiceWindow(T0, Number.NaN), MessageInputError);
});
