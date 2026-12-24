import { fork, type ChildProcess } from 'node:child_process';
import { createHmac } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { Agent, request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import ts from 'typescript';

export const SECRET = 'example-app-secret';
export const VERIFY_TOKEN = 'example-verify-token';

// In place of the Graph API: it reports what was sent, fails for a recipient that ends in 1, refuses one that ends
// in 30, and takes its time with a list for one that ends in 5. It takes any upload, and has one file to download.
// A stopped test run leaves no server and no folder behind.
const PRELUDE = `import { rmSync as removeFolder } from 'node:fs';
import { format as formatLine } from 'node:util';
removeFolder(new URL('.', import.meta.url), { recursive: true, force: true }); // the program is in memory now
process.on('disconnect', () => process.exit());
process.channel.unref();
// What is sent and what is logged come over one channel, because between two the order would not be sure.
console.log = console.error = (...args) => process.send(formatLine(...args) + '\\n');
globalThis.fetch = async (url, init) => {
  if (String(url).endsWith('/media')) return Response.json({ id: 'MEDIA' });
  if (init.method === 'GET') return new Response('a photo', { headers: { 'Content-Type': 'image/jpeg' } });
  const body = JSON.parse(init.body);
  const to = body.to ?? body.recipient ?? ''; // a read mark has none
  if (to.endsWith('5') && body.interactive?.type === 'list') await new Promise((resolve) => setTimeout(resolve, 300));
  process.send(body);
  if (to.endsWith('1')) return Response.json({}, { status: 500 });
  if (to.endsWith('30')) return Response.json({ error: { message: 'Not in the allowed list', code: 131030 } }, { status: 400 });
  return Response.json({ messages: [{ id: 'wamid.OUT' }], success: true });
};
`;

type Message = Record<string, unknown>;

/** A server example that runs in its own process, without a real network. */
export class ServerProcess {
  /** The messages that the example sent. */
  readonly sent: Message[] = [];
  /** What it wrote to the console. */
  logged = '';
  port = 0;
  readonly #folder = mkdtempSync(join(tmpdir(), 'waseel-example-'));
  readonly child: ChildProcess;

  /** `code` gives its port with process.send(), or logs "listening on port N". */
  constructor(code: string, env: Record<string, string> = {}, args: string[] = []) {
    const library = JSON.stringify(new URL('../src/index.js', import.meta.url).href);
    const { outputText } = ts.transpileModule(code.replace("from 'waseel'", `from ${library}`), {
      compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext }
    });
    const file = join(this.#folder, 'server.mjs');
    writeFileSync(file, PRELUDE + outputText);
    this.child = fork(file, args, {
      env: {
        ...process.env,
        WHATSAPP_TOKEN: 'test-token',
        WHATSAPP_PHONE_NUMBER_ID: '106540352242922',
        WHATSAPP_VERIFY_TOKEN: VERIFY_TOKEN,
        WHATSAPP_APP_SECRET: SECRET,
        ...env
      },
      execArgv: ['--max-old-space-size=64'], // so that memory an attacker can take shows up here
      stdio: ['ignore', 'ignore', 'pipe', 'ipc']
    });
  }

  async start(): Promise<void> {
    this.port = await new Promise<number>((resolve, reject) => {
      setTimeout(() => reject(new Error(`the example gave no port within 30 seconds: ${this.logged}`)), 30_000).unref();
      const log = (chunk: unknown): void => {
        this.logged += String(chunk);
        const [, port] = /listening on port (\d+)/.exec(this.logged) ?? [];
        if (port !== undefined) resolve(Number(port));
      };
      this.child.stderr?.on('data', log); // an error that stops the example
      // 'close' and not 'exit', which can come before the last lines of the console.
      this.child.once('close', (code) => reject(new Error(`the example stopped at start with code ${code}: ${this.logged}`)));
      this.child.on('message', (message) => {
        if (typeof message === 'number') resolve(message);
        else if (typeof message === 'string') log(message);
        else this.sent.push(message as Message);
      });
    });
  }

  stop(): void {
    this.child.kill();
    rmSync(this.#folder, { recursive: true, force: true });
  }

  request(method: string, path: string, body?: string | Buffer, headers: Record<string, string> = {}): Promise<{ status: number; text: string }> {
    return new Promise((resolve, reject) => {
      // An agent of its own does not send this to the proxy of NODE_USE_ENV_PROXY.
      const req = request({ host: '127.0.0.1', port: this.port, method, path, headers, timeout: 5000, agent: new Agent() }, (res) => {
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

  /** Delivers a signed webhook as Meta does. `value` has the messages, contacts or statuses. */
  async deliver(value: object): Promise<number> {
    return (await this.request('POST', '/webhook', ...signed(value))).status;
  }
}

/** The body of a webhook, and the header with its signature. */
export function signed(value: object): [body: string, headers: Record<string, string>] {
  const metadata = { display_phone_number: '15550783881', phone_number_id: '106540352242922' };
  const change = { field: 'messages', value: { messaging_product: 'whatsapp', metadata, ...value } };
  const body = JSON.stringify({ object: 'whatsapp_business_account', entry: [{ id: '1', changes: [change] }] });
  return [body, { 'X-Hub-Signature-256': `sha256=${createHmac('sha256', SECRET).update(body).digest('hex')}` }];
}

export async function until(done: () => boolean): Promise<void> {
  for (let i = 0; i < 250 && !done(); i++) await new Promise((resolve) => setTimeout(resolve, 20));
}
