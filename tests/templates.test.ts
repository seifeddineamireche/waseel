import { test } from 'node:test';
import assert from 'node:assert/strict';
import { WhatsAppClient, type WhatsAppClientOptions } from '../src/client.js';
import { MessageInputError } from '../src/errors.js';
import type { ListTemplatesOptions, TemplateInfo } from '../src/index.js';

const ACCOUNT = '102290129340398';
const BASE = 'https://graph.facebook.com/v27.0';
const FIELDS = 'id,name,language,status,category,parameter_format,quality_score,rejected_reason,correct_category,components';

/** A client whose requests are answered by `answers` in turn. */
function setup(answers: [body: unknown, status?: number][], extra: Partial<WhatsAppClientOptions> = {}): { client: WhatsAppClient; urls: URL[] } {
  const urls: URL[] = [];
  const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
    assert.equal(init?.method, 'GET');
    assert.equal(init?.body, undefined);
    assert.equal((init?.headers as Record<string, string>).Authorization, 'Bearer test-token-123');
    const answer = answers[urls.length];
    urls.push(new URL(String(url)));
    assert.ok(answer, `unexpected request ${String(url)}`);
    return new Response(JSON.stringify(answer[0]), { status: answer[1] ?? 200 });
  }) as typeof fetch;
  return { client: new WhatsAppClient({ accessToken: 'test-token-123', phoneNumberId: '1', fetch: fetchImpl, ...extra }), urls };
}

async function all(templates: AsyncIterable<TemplateInfo>): Promise<TemplateInfo[]> {
  const found: TemplateInfo[] = [];
  for await (const template of templates) found.push(template);
  return found;
}

// From the example of Meta's guide to managing templates, with the two fields that it does not ask for.
const reservation = {
  name: 'reservation_confirmation',
  parameter_format: 'NAMED',
  components: [
    { type: 'BODY', text: 'Your reservation for {{number_of_guests}} is confirmed.' },
    { type: 'FOOTER', text: 'Lucky Shrub Eatery: The Luckiest Eatery in Town!' }
  ],
  language: 'en_US',
  status: 'APPROVED',
  category: 'UTILITY',
  quality_score: { score: 'GREEN', date: 1751247548 },
  rejected_reason: 'NONE',
  correct_category: 'MARKETING',
  id: '1387372356726668'
};
const rejected = { name: 'sale', language: 'ar', status: 'REJECTED', category: 'MARKETING', rejected_reason: 'PROMOTIONAL', correct_category: '', id: '1166414785519855' };

test('listTemplates: exact request, and every field', async () => {
  const { client, urls } = setup([[{ data: [reservation, rejected], paging: { cursors: { before: 'QVFIU1', after: 'QVFIU2' } } }]]);
  assert.deepEqual(await all(client.listTemplates({ messagingAccountId: ACCOUNT })), [
    {
      id: '1387372356726668',
      name: 'reservation_confirmation',
      language: 'en_US',
      status: 'APPROVED',
      category: 'UTILITY',
      parameterFormat: 'NAMED',
      quality: 'GREEN',
      rejectedReason: undefined,
      correctCategory: 'MARKETING',
      components: reservation.components,
      raw: reservation
    },
    {
      id: '1166414785519855',
      name: 'sale',
      language: 'ar',
      status: 'REJECTED',
      category: 'MARKETING',
      parameterFormat: undefined,
      quality: undefined,
      rejectedReason: 'PROMOTIONAL',
      correctCategory: undefined,
      components: [],
      raw: rejected
    }
  ]);
  assert.equal(urls.length, 1, 'the page has no `next`, so it is the last one');
  assert.equal(urls[0]!.origin + urls[0]!.pathname, `${BASE}/${ACCOUNT}/message_templates`);
  assert.deepEqual([...urls[0]!.searchParams], [['fields', FIELDS]]);
});

test('listTemplates: reads every page, an empty one too, and only as far as the caller goes', async () => {
  const page = (id: string | undefined, after: string): [unknown] => [
    { data: id === undefined ? [] : [{ id }], paging: { cursors: { before: 'x', after }, next: `https://graph.facebook.com/next?after=${after}` } }
  ];
  const last: [unknown] = [{ data: [{ id: '3' }], paging: { cursors: { before: 'x', after: 'C' } } }];
  const { client, urls } = setup([page('1', 'A+/='), page(undefined, 'B'), last]);
  const templates = client.listTemplates({ messagingAccountId: ACCOUNT, status: 'APPROVED', pageSize: 1 });
  assert.deepEqual((await all(templates)).map(({ id }) => id), ['1', '3']);
  assert.deepEqual(urls.map((url) => url.searchParams.get('after')), [null, 'A+/=', 'B']);
  for (const url of urls) {
    assert.equal(url.searchParams.get('status'), 'approved', 'as in the guide');
    assert.equal(url.searchParams.get('limit'), '1');
    assert.equal(url.searchParams.get('fields'), FIELDS);
  }

  const first = setup([page('1', 'A')]);
  for await (const template of first.client.listTemplates({ messagingAccountId: ACCOUNT })) {
    assert.equal(template.id, '1');
    break;
  }
  assert.equal(first.urls.length, 1);
});

test('listTemplates: a next page without a new cursor is an error, not the end and not an endless list', async () => {
  const answer = (cursors: unknown): [unknown] => [{ data: [{ id: '1' }], paging: { cursors, next: 'https://graph.facebook.com/next' } }];
  const message = 'the API answered without the cursor of the next page';
  for (const cursors of [undefined, {}, { after: '' }, { after: 5 }]) {
    const { client, urls } = setup([answer(cursors)]);
    const templates = client.listTemplates({ messagingAccountId: ACCOUNT });
    assert.equal(((await templates.next()).value as TemplateInfo).id, '1', 'the page itself is given');
    await assert.rejects(templates.next(), { name: 'WhatsAppApiError', message });
    assert.equal(urls.length, 1);
  }
  const { client, urls } = setup([answer({ after: 'A' }), answer({ after: 'A' })]);
  await assert.rejects(all(client.listTemplates({ messagingAccountId: ACCOUNT })), { message });
  assert.equal(urls.length, 2);
});

test('listTemplates: uses the account of the client unless another one is given', async () => {
  const { client, urls } = setup([[{ data: [] }], [{ data: [] }]], { messagingAccountId: '555' });
  await all(client.listTemplates());
  await all(client.listTemplates({ messagingAccountId: `${ACCOUNT}\n` })); // the client option may end in a line break too
  assert.deepEqual(urls.map((url) => url.pathname), ['/v27.0/555/message_templates', `/v27.0/${ACCOUNT}/message_templates`]);
});

test('listTemplates: odd entries are left out, and odd fields are undefined', async () => {
  const odd = { id: '7', name: 5, language: null, status: {}, quality_score: 'GREEN', rejected_reason: 1, correct_category: null, components: [null, 'x', { type: 'BODY' }] };
  const { client } = setup([[{ data: [null, 'x', {}, { id: 7 }, { id: '' }, odd], paging: 'x' }]]);
  const nothing = { name: undefined, language: undefined, status: undefined, category: undefined, parameterFormat: undefined, quality: undefined, correctCategory: undefined };
  assert.deepEqual(await all(client.listTemplates({ messagingAccountId: ACCOUNT })), [
    { id: '7', ...nothing, rejectedReason: undefined, components: [{ type: 'BODY' }], raw: odd }
  ]);
});

test('listTemplates: an answer without a list, and a refusal, are errors', async () => {
  for (const body of [{}, { data: {} }, [], null]) {
    const { client } = setup([[body]]);
    await assert.rejects(all(client.listTemplates({ messagingAccountId: ACCOUNT })), {
      name: 'WhatsAppApiError',
      message: 'the API answered without a list of templates'
    });
  }
  const { client } = setup([[{ error: { message: 'Insufficient permissions to access templates', code: 200 } }, 403]]);
  await assert.rejects(all(client.listTemplates({ messagingAccountId: ACCOUNT })), { status: 403, code: 200 });
});

test('listTemplates: every problem of the options is named, and nothing is sent', async () => {
  const { client, urls } = setup([]);
  const required = 'messagingAccountId is required, here or in the client options';
  const digits = 'messagingAccountId must be a string of digits';
  const pageSize = 'pageSize must be a whole number from 1';
  const cases: [unknown, string[]][] = [
    [undefined, [required]],
    [null, [required]],
    [{ status: '', pageSize: 0 }, [required, 'status must not be empty (leave it out instead)', pageSize]],
    [{ messagingAccountId: '../me', status: 5, pageSize: 1.5 }, [digits, 'status must be a string', pageSize]],
    [{ messagingAccountId: 102290129340398, pageSize: '5' }, [digits, pageSize]],
    [{ messagingAccountId: '1?x=' }, [digits]]
  ];
  for (const [opts, issues] of cases) {
    await assert.rejects(all(client.listTemplates(opts as ListTemplatesOptions)), (err: unknown) => {
      assert.ok(err instanceof MessageInputError, String(err));
      assert.deepEqual(err.issues, issues);
      return true;
    });
  }
  assert.equal(urls.length, 0);
});

test('getTemplate: exact request, the template, and errors', async () => {
  const { client, urls } = setup([[reservation], [{}], [{ error: { message: 'Template not found', code: 803 } }, 404]]);
  const template = await client.getTemplate(reservation.id);
  assert.deepEqual([template.id, template.status, template.quality, template.raw], [reservation.id, 'APPROVED', 'GREEN', reservation]);
  assert.equal(urls[0]!.origin + urls[0]!.pathname, `${BASE}/${reservation.id}`);
  assert.deepEqual([...urls[0]!.searchParams], [['fields', FIELDS]]);
  await assert.rejects(client.getTemplate('1'), { name: 'WhatsAppApiError', message: 'the API answered without the id of the template' });
  await assert.rejects(client.getTemplate('1'), { status: 404, code: 803 });
  for (const id of ['', '..', '1/2', '1?fields=x', 'reservation_confirmation', 5, undefined]) {
    await assert.rejects(client.getTemplate(id as string), { name: 'MessageInputError', issues: ['templateId must be a string of digits'] });
  }
  assert.equal(urls.length, 3);
});
