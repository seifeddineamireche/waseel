import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { connect } from 'node:net';
import { join } from 'node:path';
import ts from 'typescript';
import { ServerProcess, VERIFY_TOKEN, signed, until } from './server-process.js';
import { ROOT, path, typeProblems } from './type-check.js';

// The README examples are code people copy, so they are type-checked and the server is run.

function examples(file: string): string[] {
  const text = readFileSync(join(ROOT, file), 'utf8').replace(/\r\n/g, '\n');
  return [...text.matchAll(/^```ts\n([\s\S]*?)^```$/gm)].map((match) => match[1] ?? '');
}

function serverExample(file: string): string {
  const found = examples(file).filter((code) => code.includes('createServer('));
  assert.equal(found.length, 1, `${file} should have one server example`);
  return found[0] ?? '';
}

test('README examples pass the type checker', () => {
  const files = new Map(
    ['README.md', 'README.ar.md'].flatMap((file) => examples(file).map((code, i) => [path(`${file}-example-${i}.ts`), code] as const))
  );
  assert.ok(files.size >= 6);
  // What an example takes from the ones before it, or from the text around it.
  files.set(
    path('readme-context.d.ts'),
    `import type { IncomingMessage, WhatsAppClient } from 'waseel';
declare global {
  const client: WhatsAppClient;
  const to: string;
  const message: IncomingMessage;
  const incomingMessageId: string;
}`
  );
  assert.deepEqual(typeProblems(files), []);
});

test('README.ar.md has the same examples as README.md, apart from the comments', () => {
  // Printed and not compiled, because the types count too.
  const printer = ts.createPrinter({ removeComments: true });
  const codeOf = (file: string): string[] =>
    examples(file).map((code) => printer.printFile(ts.createSourceFile('example.ts', code, ts.ScriptTarget.ES2022)));
  assert.deepEqual(codeOf('README.ar.md'), codeOf('README.md'));
});

test('the links of both READMEs lead to a section or a file that exists', () => {
  for (const file of ['README.md', 'README.ar.md']) {
    const text = readFileSync(join(ROOT, file), 'utf8');
    // How GitHub makes the address of a section from its title.
    const sections = [...text.matchAll(/^#{2,} (.+)$/gm)].map(([, title = '']) => title.toLowerCase().replace(/[^\p{L}\p{M}\p{N}_\- ]/gu, '').replace(/ /g, '-'));
    const links = [...text.matchAll(/\]\(([^)\s]+)\)/g)].map(([, link = '']) => link).filter((link) => !link.startsWith('https://'));
    assert.ok(links.length >= 8, file);
    const broken = links.filter((link) => (link.startsWith('#') ? !sections.includes(link.slice(1)) : !existsSync(join(ROOT, link))));
    assert.deepEqual(broken, [], file);
  }
});

let server: ServerProcess;

before(async () => {
  // The example as printed, except: the built library, a free port, and no real network.
  const code = serverExample('README.md').replace(
    /\.listen\(3000\);\s*$/,
    ".listen(0, '127.0.0.1', function () { process.send(this.address().port); });\n"
  );
  assert.ok(code.includes('process.send'), 'the example should end with .listen(3000);');
  server = new ServerProcess(code);
  await server.start();
});

after(() => server?.stop());

/** Writes raw bytes and waits until the server closes the connection, or closes it after `closeAfterMs`. */
function raw(bytes: string | Buffer, closeAfterMs: number): Promise<{ answer: string; closedByServer: boolean }> {
  return new Promise((resolve) => {
    let received = '';
    let closedByServer = true;
    const socket = connect(server.port, '127.0.0.1', () => socket.write(bytes));
    const timer = setTimeout(() => {
      closedByServer = false;
      socket.destroy();
    }, closeAfterMs);
    socket.on('data', (chunk) => (received += chunk.toString('latin1')));
    socket.on('error', () => {});
    socket.on('close', () => {
      clearTimeout(timer);
      resolve({ answer: received, closedByServer });
    });
  });
}

async function assertStillServing(): Promise<void> {
  assert.equal((await server.request('GET', '/')).status, 404);
  assert.equal(server.child.exitCode, null);
}

const text = ({ text, ...message }: { from?: string; from_user_id?: string; group_id?: string; id: string; text: string }): object => ({
  ...message,
  timestamp: '1750000000',
  type: 'text',
  text: { body: text }
});

test('README server: a malformed request target does not stop it', async () => {
  for (const target of ['//', '*%', '*:99999', '//webhook?hub.mode=subscribe', 'http://[/webhook']) {
    await raw(`GET ${target} HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n`, 500);
  }
  await assertStillServing();
});

test('README server: a connection closed in the middle of the body does not stop it', async () => {
  await raw('POST /webhook HTTP/1.1\r\nHost: localhost\r\nContent-Length: 1000\r\n\r\n{"object":', 100);
  await assertStillServing();
});

test('README server: a body over the limit is refused, and the connection is closed', async () => {
  const { answer, closedByServer } = await raw(
    Buffer.concat([
      Buffer.from('POST /webhook HTTP/1.1\r\nHost: localhost\r\nContent-Length: 104857600\r\n\r\n'),
      Buffer.alloc(5 * 1024 * 1024)
    ]),
    5000
  );
  assert.ok(closedByServer, 'the connection was left open');
  // The system may drop the answer when the connection closes while the body is still being sent.
  if (answer !== '') assert.match(answer, /^HTTP\/1\.1 413 /);
  await assertStillServing();
});

test('README server: an unsigned body sent one byte at a time does not use up the memory', async () => {
  const { answer } = await raw(
    Buffer.concat([
      Buffer.from('POST /webhook HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\nTransfer-Encoding: chunked\r\n\r\n'),
      Buffer.alloc(6 * 1024 * 1024, '1\r\na\r\n'),
      Buffer.from('0\r\n\r\n')
    ]),
    60_000
  );
  assert.match(answer, /^HTTP\/1\.1 401 /);
  await assertStillServing();
});

test('README server: a large webhook, which arrives in many pieces, is read whole', async () => {
  const names = Array.from({ length: 5000 }, (_, i) => ({ profile: { name: `زبون ${i}` }, wa_id: String(966500000000 + i) }));
  assert.equal(await server.deliver({ contacts: names }), 200);
});

test('README server: answers the verification request, and refuses a wrong token or signature', async () => {
  const query = (token: string) => `/webhook?hub.mode=subscribe&hub.challenge=1158201444&hub.verify_token=${token}`;
  assert.deepEqual(await server.request('GET', query(VERIFY_TOKEN)), { status: 200, text: '1158201444' });
  assert.equal((await server.request('GET', query('wrong'))).status, 401);
  await until(() => server.logged.includes('verify token does not match'));
  assert.match(server.logged, /verify token does not match/);
  const [body] = signed({ messages: [] });
  assert.equal((await server.request('POST', '/webhook', body)).status, 401);
  assert.equal((await server.request('POST', '/webhook', body, { 'X-Hub-Signature-256': `sha256=${'0'.repeat(64)}` })).status, 401);
});

test('README server: one failed reply does not stop the next, and a repeated webhook is answered once', async () => {
  const messages = [
    text({ from: '966500000001', id: 'wamid.FAILS', text: 'ساعات العمل؟' }),
    text({ from: '966500000002', id: 'wamid.WORKS', text: 'متى تفتحون' }),
    text({ from: '966500000003', id: 'wamid.OTHER', text: 'شكرا' }),
    text({ from: '966500000004', id: 'wamid.GROUP', text: 'ساعات العمل', group_id: 'Y2FwaV9ncm91cDox' })
  ];
  const expected = ['+966500000001', '+966500000002'];
  const recipients = (): unknown[] => server.sent.map(({ to, recipient }) => to ?? recipient);
  assert.equal(await server.deliver({ messages }), 200);
  await until(() => server.sent.length >= 2);
  assert.deepEqual(recipients(), expected);

  assert.equal(await server.deliver({ messages }), 200);
  // A last message, from a user without a visible number, shows that the repeated webhook has been worked through.
  const userId = 'SA.13491208655302741918';
  assert.equal(await server.deliver({ messages: [text({ from_user_id: userId, id: 'wamid.LAST', text: 'ساعات العمل' })] }), 200);
  await until(() => server.sent.length >= 3);
  await assertStillServing();
  assert.deepEqual(recipients(), [...expected, userId]);
});

test('README server: says when a message failed after it was accepted', async () => {
  const failed = { id: 'wamid.OUT', status: 'failed', timestamp: '1750000000', errors: [{ code: 131047, title: 'Re-engagement message' }] };
  assert.equal(await server.deliver({ statuses: [failed] }), 200);
  await until(() => server.logged.includes('131047'));
  assert.match(server.logged, /wamid\.OUT[^]*131047/);
});
