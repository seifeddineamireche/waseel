import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { fork, type ChildProcess } from 'node:child_process';
import { createHmac } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { connect } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

// The README examples are code people copy, so they are type-checked and the server is run.
const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const LIBRARY = new URL('../src/index.js', import.meta.url).href;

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
  const path = (name: string): string => join(ROOT, name).replace(/\\/g, '/');
  const files = new Map(examples('README.md').map((code, i) => [path(`readme-example-${i}.ts`), code]));
  assert.ok(files.size >= 3);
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
  const options: ts.CompilerOptions = {
    // What `tsc --init` turns on in a new project.
    strict: true,
    noUncheckedIndexedAccess: true,
    exactOptionalPropertyTypes: true,
    verbatimModuleSyntax: true,
    isolatedModules: true,
    moduleDetection: ts.ModuleDetectionKind.Force, // an example without imports is a module too
    noEmit: true,
    skipLibCheck: true,
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.NodeNext,
    moduleResolution: ts.ModuleResolutionKind.NodeNext,
    lib: ['lib.es2022.d.ts'],
    types: ['node'],
    typeRoots: [join(ROOT, 'node_modules/@types')],
    paths: { waseel: [join(ROOT, 'src/index.ts').replace(/\\/g, '/')] }
  };
  const host = ts.createCompilerHost(options);
  const { getSourceFile, fileExists, readFile } = host;
  host.getSourceFile = (name, version, ...rest) => {
    const code = files.get(name);
    return code === undefined ? getSourceFile(name, version, ...rest) : ts.createSourceFile(name, code, version);
  };
  host.fileExists = (name) => files.has(name) || fileExists(name);
  host.readFile = (name) => files.get(name) ?? readFile(name);
  const program = ts.createProgram([...files.keys()], options, host);
  const problems = ts.getPreEmitDiagnostics(program).map((d) => ts.flattenDiagnosticMessageText(d.messageText, '\n'));
  assert.deepEqual(problems, []);
});

const SECRET = 'readme-app-secret';
const VERIFY_TOKEN = 'readme-verify-token';
let dir: string;
let server: ChildProcess;
let port = 0;
const replies: { to: string }[] = [];
let logged = '';

before(async () => {
  // The example as printed, except: the built library, a free port, and no real network.
  const code = serverExample('README.md')
    .replace("from 'waseel'", `from ${JSON.stringify(LIBRARY)}`)
    .replace(/\.listen\(3000\);\s*$/, ".listen(0, '127.0.0.1', function () { process.send(this.address().port); });\n");
  assert.ok(code.includes('process.send'), 'the example should end with .listen(3000);');
  // A test run that is stopped must not leave the server behind.
  const fakeFetch = `process.on('disconnect', () => process.exit());
globalThis.fetch = async (_url, init) => {
  const body = JSON.parse(init.body);
  const to = body.to ?? body.recipient;
  process.send({ to });
  return Response.json(to.endsWith('1') ? {} : { messages: [{ id: 'wamid.OUT' }] }, { status: to.endsWith('1') ? 500 : 200 });
};\n`;
  const { outputText } = ts.transpileModule(code, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext }
  });
  dir = mkdtempSync(join(tmpdir(), 'waseel-readme-'));
  const file = join(dir, 'server.mjs');
  writeFileSync(file, outputText.replace(/^const client/m, `${fakeFetch}const client`));
  server = fork(file, {
    env: {
      ...process.env,
      WHATSAPP_TOKEN: 'test-token',
      WHATSAPP_PHONE_NUMBER_ID: '106540352242922',
      WHATSAPP_VERIFY_TOKEN: VERIFY_TOKEN,
      WHATSAPP_APP_SECRET: SECRET
    },
    execArgv: ['--max-old-space-size=64'], // so that memory an attacker can take shows up here
    stdio: ['ignore', 'ignore', 'pipe', 'ipc']
  });
  server.stderr?.on('data', (chunk) => (logged += String(chunk)));
  port = await new Promise<number>((resolve, reject) => {
    server.once('exit', (exitCode) => reject(new Error(`the example stopped at start with code ${exitCode}`)));
    server.on('message', (message) => {
      if (typeof message === 'number') resolve(message);
      else replies.push(message as { to: string });
    });
  });
});

after(() => {
  server?.kill();
  if (dir) rmSync(dir, { recursive: true, force: true });
});

function send(method: string, path: string, body?: string | Buffer, headers: Record<string, string> = {}): Promise<{ status: number; text: string }> {
  return new Promise((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port, method, path, headers, timeout: 5000 }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (chunk: Buffer) => chunks.push(chunk));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, text: Buffer.concat(chunks).toString('utf8') }));
      res.on('error', reject);
    });
    req.on('error', reject);
    req.on('timeout', () => req.destroy(new Error('no answer within 5 seconds')));
    req.end(body);
  });
}

/** Writes raw bytes and waits until the server closes the connection, or closes it after `closeAfterMs`. */
function raw(bytes: string | Buffer, closeAfterMs: number): Promise<{ answer: string; closedByServer: boolean }> {
  return new Promise((resolve) => {
    let received = '';
    let closedByServer = true;
    const socket = connect(port, '127.0.0.1', () => socket.write(bytes));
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
  assert.equal((await send('GET', '/')).status, 404);
  assert.equal(server.exitCode, null);
}

async function until(done: () => boolean): Promise<void> {
  for (let i = 0; i < 100 && !done(); i++) await new Promise((resolve) => setTimeout(resolve, 20));
}

function signed(messages: { from?: string; from_user_id?: string; id: string; text: string }[], more: object = {}): [string, Record<string, string>] {
  const body = JSON.stringify({
    object: 'whatsapp_business_account',
    entry: [
      {
        id: '1',
        changes: [
          {
            field: 'messages',
            value: {
              messaging_product: 'whatsapp',
              metadata: { display_phone_number: '15550783881', phone_number_id: '106540352242922' },
              messages: messages.map(({ text, ...m }) => ({ ...m, timestamp: '1750000000', type: 'text', text: { body: text } })),
              ...more
            }
          }
        ]
      }
    ]
  });
  return [body, { 'X-Hub-Signature-256': `sha256=${createHmac('sha256', SECRET).update(body).digest('hex')}` }];
}

test('README server: a malformed request target does not stop it', async () => {
  for (const target of ['//', '*', '//webhook?hub.mode=subscribe', 'http://[/webhook']) {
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

test('README server: answers the verification request, and refuses a wrong token or signature', async () => {
  const query = (token: string) => `/webhook?hub.mode=subscribe&hub.challenge=1158201444&hub.verify_token=${token}`;
  assert.deepEqual(await send('GET', query(VERIFY_TOKEN)), { status: 200, text: '1158201444' });
  assert.equal((await send('GET', query('wrong'))).status, 401);
  await until(() => logged.includes('verify token does not match'));
  assert.match(logged, /verify token does not match/);
  const [body] = signed([]);
  assert.equal((await send('POST', '/webhook', body)).status, 401);
  assert.equal((await send('POST', '/webhook', body, { 'X-Hub-Signature-256': `sha256=${'0'.repeat(64)}` })).status, 401);
});

test('README server: one failed reply does not stop the next, and a repeated webhook is answered once', async () => {
  const [body, headers] = signed([
    { from: '966500000001', id: 'wamid.FAILS', text: 'ساعات العمل؟' },
    { from: '966500000002', id: 'wamid.WORKS', text: 'متى تفتحون' },
    { from: '966500000003', id: 'wamid.OTHER', text: 'شكرا' }
  ]);
  const expected = ['+966500000001', '+966500000002'];
  assert.equal((await send('POST', '/webhook', body, headers)).status, 200);
  await until(() => replies.length >= 2);
  assert.deepEqual(replies.map((reply) => reply.to), expected);

  assert.equal((await send('POST', '/webhook', body, headers)).status, 200);
  // A last message, from a user without a visible number, shows that the repeated webhook has been worked through.
  const last = { from_user_id: 'SA.13491208655302741918', id: 'wamid.LAST', text: 'ساعات العمل' };
  assert.equal((await send('POST', '/webhook', ...signed([last]))).status, 200);
  await until(() => replies.length >= 3);
  await assertStillServing();
  assert.deepEqual(replies.map((reply) => reply.to), [...expected, last.from_user_id]);
});

test('README server: says when a message failed after it was accepted', async () => {
  const failed = { id: 'wamid.OUT', status: 'failed', timestamp: '1750000000', errors: [{ code: 131047, title: 'Re-engagement message' }] };
  assert.equal((await send('POST', '/webhook', ...signed([], { statuses: [failed] }))).status, 200);
  await until(() => logged.includes('131047'));
  assert.match(logged, /wamid\.OUT[^]*131047/);
});
