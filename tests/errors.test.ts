import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  ConfigurationError,
  MessageInputError,
  WaseelError,
  WebhookVerificationError,
  WhatsAppApiError
} from '../src/errors.js';

test('WaseelError: is an Error and carries its own class name', () => {
  const err = new WaseelError('boom');
  assert.ok(err instanceof Error);
  assert.equal(err.name, 'WaseelError');
  assert.equal(err.message, 'boom');
});

test('the names are written out, because a minifier renames classes', () => {
  const source = readFileSync(new URL('../src/errors.js', import.meta.url), 'utf8');
  for (const name of ['WaseelError', 'ConfigurationError', 'MessageInputError', 'WhatsAppApiError', 'WebhookVerificationError']) {
    assert.ok(source.includes(`name = '${name}'`), name);
  }
});

test('WaseelError: keeps the cause', () => {
  const cause = new Error('inner');
  const err = new WaseelError('outer', { cause });
  assert.equal(err.cause, cause);
});

test('ConfigurationError: name and instanceof chain', () => {
  const err = new ConfigurationError('accessToken is required');
  assert.equal(err.name, 'ConfigurationError');
  assert.ok(err instanceof ConfigurationError);
  assert.ok(err instanceof WaseelError);
  assert.ok(err instanceof Error);
  assert.ok(!(err instanceof MessageInputError));
});

test('WebhookVerificationError: name and instanceof chain', () => {
  const err = new WebhookVerificationError('bad signature');
  assert.equal(err.name, 'WebhookVerificationError');
  assert.ok(err instanceof WaseelError);
  assert.ok(!(err instanceof ConfigurationError));
  assert.ok(!(err instanceof WhatsAppApiError));
});

test('MessageInputError: lists the issues in the message and in the field', () => {
  const err = new MessageInputError(['text is empty', 'too many buttons']);
  assert.equal(err.name, 'MessageInputError');
  assert.deepEqual(err.issues, ['text is empty', 'too many buttons']);
  assert.equal(err.message, 'Invalid message: text is empty; too many buttons');
  assert.ok(err instanceof WaseelError);
});

test('WhatsAppApiError: fields from the details', () => {
  const body = { error: { code: 131030 } };
  const err = new WhatsAppApiError(400, 'Recipient not in allowed list', {
    code: 131030,
    subcode: 2494073,
    fbtraceId: 'AbC123',
    details: 'Recipient phone number not in allowed list',
    body
  });
  assert.equal(err.name, 'WhatsAppApiError');
  assert.equal(err.status, 400);
  assert.equal(err.message, 'Recipient not in allowed list');
  assert.equal(err.code, 131030);
  assert.equal(err.subcode, 2494073);
  assert.equal(err.fbtraceId, 'AbC123');
  assert.equal(err.details, 'Recipient phone number not in allowed list');
  assert.equal(err.body, body);
  assert.ok(err instanceof WaseelError);
});

test('WhatsAppApiError: details are optional and default to undefined', () => {
  const err = new WhatsAppApiError(0, 'request failed: fetch failed');
  assert.equal(err.status, 0);
  assert.equal(err.code, undefined);
  assert.equal(err.subcode, undefined);
  assert.equal(err.fbtraceId, undefined);
  assert.equal(err.details, undefined);
  assert.equal(err.body, undefined);
});

test('WhatsAppApiError: keeps the cause', () => {
  const cause = new TypeError('fetch failed');
  const err = new WhatsAppApiError(0, 'request failed', {}, { cause });
  assert.equal(err.cause, cause);
});
