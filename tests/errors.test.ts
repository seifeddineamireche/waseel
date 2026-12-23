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

test('the names stay when a minifier renames the classes', async () => {
  const source = readFileSync(new URL('../src/errors.js', import.meta.url), 'utf8');
  const renamed = source.replace(/\b([A-Z]\w+)Error\b(?!')/g, '$1');
  const classes = (await import(`data:text/javascript,${encodeURIComponent(renamed)}`)) as Record<string, new (value: never) => Error>;
  for (const name of ['Waseel', 'Configuration', 'MessageInput', 'WhatsAppApi', 'WebhookVerification']) {
    const Renamed = classes[name];
    assert.ok(Renamed, name);
    assert.equal(new Renamed([] as never).name, `${name}Error`);
  }
});

test('a class that extends an error has its own name', () => {
  class QuotaError extends WhatsAppApiError {}
  const err = new QuotaError(429, 'slow down');
  assert.equal(err.name, 'QuotaError');
  assert.equal(String(err), 'QuotaError: slow down');
  assert.ok(err instanceof WhatsAppApiError);

  class OrderError extends MessageInputError {
    override get name(): string {
      return 'order error';
    }
  }
  assert.equal(String(new OrderError(['no items'])), 'order error: Invalid message: no items');
});

test('the getter of a name can use the fields of its class, which exist only after the constructor', () => {
  class StepError extends MessageInputError {
    readonly #step: string;
    constructor(step: string, issues: string[]) {
      super(issues);
      this.#step = step;
    }
    override get name(): string {
      return `${this.#step} (${this.issues.length})`;
    }
  }
  class PaymentError extends StepError {}
  for (const err of [new StepError('payment', ['no card']), new PaymentError('payment', ['no card'])]) {
    assert.equal(String(err), 'payment (1): Invalid message: no card');
    assert.ok(err instanceof MessageInputError);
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

test('WaseelError: a copy of the name "Error" on the prototype, as vitest makes in spy mode, is not a name', () => {
  class SpiedError extends WaseelError {}
  Object.defineProperty(SpiedError.prototype, 'name', { value: 'Error', writable: true, configurable: true });
  assert.equal(new SpiedError('x').name, 'SpiedError');
});
