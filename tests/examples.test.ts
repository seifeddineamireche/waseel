import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { connect } from 'node:net';
import { ServerProcess, VERIFY_TOKEN, until } from './server-process.js';
import { path, typeProblems } from './type-check.js';

const codeOf = (file: string): string => readFileSync(path(`examples/${file}`), 'utf8');
const code = codeOf('bot.js');
const env = Object.fromEntries(
  readFileSync(path('examples/env.example'), 'utf8')
    .split(/\r?\n/)
    .filter((line) => /^\w+=/.test(line))
    .map((line) => [line.slice(0, line.indexOf('=')), line.slice(line.indexOf('=') + 1)])
);

test('the examples pass the type checker', () => {
  assert.deepEqual(typeProblems(new Map(['bot.js', 'try.js'].map((file) => [path(`examples/${file}`), codeOf(file)]))), []);
});

test('examples/env.example names every variable that the examples read, and holds no value', () => {
  const read = (file: string): string[] =>
    [...new Set([...codeOf(file).matchAll(/env\('(\w+)'\)|process\.env\.(\w+)/g)].map((match) => match[1] ?? match[2] ?? ''))].sort();
  assert.deepEqual(read('bot.js'), Object.keys(env).sort());
  assert.deepEqual(read('try.js'), Object.keys(env).filter((name) => name !== 'SUPPORT_PHONE').sort());
  assert.deepEqual(Object.values(env).filter((value) => value !== ''), ['3000'], 'only the port');
});

let bot: ServerProcess;
before(async () => {
  bot = new ServerProcess(code, { PORT: '0', SUPPORT_PHONE: '+213 550 12 34 56' });
  await bot.start();
});
after(() => bot?.stop());

let count = 0;
/** Delivers one message of a customer, and gives what the bot sends back. */
async function say(message: object, from: object = { from: '213550000002', from_user_id: 'DZ.2' }): Promise<Record<string, unknown>> {
  const before = bot.sent.length;
  count += 1;
  const timestamp = String(Math.floor(Date.now() / 1000));
  assert.equal(await bot.deliver({ messages: [{ id: `wamid.${count}`, timestamp, ...from, ...message }] }), 200);
  await until(() => bot.sent.length > before);
  assert.equal(bot.sent.length, before + 1, `one answer. The bot wrote: ${bot.logged}`);
  return bot.sent.at(-1)!;
}
const text = (body: string): object => ({ type: 'text', text: { body } });
const tap = (kind: 'button_reply' | 'list_reply', id: string): object => ({ type: 'interactive', interactive: { type: kind, [kind]: { id, title: 'x' } } });
const location = { type: 'location', location: { latitude: 36.7538, longitude: 3.0588 } };

interface Interactive {
  type: string;
  body: { text: string };
  action: { buttons?: { reply: { id: string } }[]; sections?: { rows: { id: string }[] }[] };
}

test('the example bot: from the first message to the order', async () => {
  const welcome = await say(text('السلام عليكم'));
  const { action } = welcome.interactive as Interactive;
  assert.deepEqual(action.buttons?.map(({ reply }) => reply.id), ['menu', 'hours', 'support']);
  assert.equal((welcome.interactive as Interactive).body.text, 'أهلا! كيف نساعدك؟');
  assert.equal(welcome.to, '+213550000002');

  const menu = (await say(tap('button_reply', 'menu'))).interactive as Interactive;
  const dish = menu.action.sections?.[0]?.rows[0]?.id ?? '';
  const request = (await say(tap('list_reply', dish))).interactive as Interactive;
  assert.equal(request.type, 'location_request_message');
  assert.match(request.body.text, /طلبك الآن: كسكسي بالخضر، 600 دج/);
  // Another choice takes the place of the first one, and the bot says what the order is now.
  const changed = (await say(tap('list_reply', 'mhajeb'))).interactive as Interactive;
  assert.match(changed.body.text, /طلبك الآن: محاجب/);
  // The location of someone who has not ordered is not taken for this order.
  assert.equal(((await say(location, { from: '213550000003', from_user_id: 'DZ.3' })).interactive as Interactive).type, 'button');

  const done = await say(location);
  assert.match((done.text as { body: string }).body, /استلمنا طلبك: محاجب/);
  await until(() => /new order: \S+ محاجب/.test(bot.logged));
  assert.match(bot.logged, /new order: \S+ محاجب 36\.7538 3\.0588/);

  // A failure that Meta reports later names the order.
  const order = done.biz_opaque_callback_data as string;
  const failed = { id: 'wamid.OUT', status: 'failed', timestamp: '1750000000', biz_opaque_callback_data: order, errors: [{ code: 131026, title: 'x' }] };
  assert.equal(await bot.deliver({ statuses: [failed] }), 200);
  await until(() => bot.logged.includes(`not delivered: ${order}`));
  assert.ok(bot.logged.includes(`not delivered: ${order}`));

  // The order is closed, so another location starts from the beginning.
  assert.equal(((await say(location)).interactive as Interactive).type, 'button');
});

test('the example bot: understands how customers write', async () => {
  for (const wish of ['القائمة من فضلك', 'واش عندكم اليوم؟', 'بكم السعر', 'والأسعار', 'Menu!']) {
    assert.equal(((await say(text(wish))).interactive as Interactive).type, 'list', wish);
  }
  for (const wish of ['وقتاش تفتحو؟', 'وقتاش تفتحوا']) assert.match(((await say(text(wish))).text as { body: string }).body, /نفتح/, wish);
  for (const wish of ['حاب نهدر مع الموظف', 'السعر غلط، نحب نهدر مع موظف']) {
    const [card] = (await say(text(wish))).contacts as { phones: object[] }[];
    assert.deepEqual(card?.phones, [{ phone: '+213 550 12 34 56', wa_id: '213550123456' }], wish);
  }
  for (const wish of ['ماشي مشكل', 'شكرا على المساعدة']) assert.equal(((await say(text(wish))).interactive as Interactive).type, 'button', wish);
});

test('the example bot: answers a customer without a visible number, and one refused answer does not stop the next', async () => {
  assert.equal((await say(text('مرحبا'), { from_user_id: 'DZ.13491208655302741918' })).recipient, 'DZ.13491208655302741918');
  const refused = { from: '213550000001', from_user_id: 'DZ.1' };
  await say(text('مرحبا'), refused);
  await until(() => bot.logged.includes('HTTP 500'));
  assert.match(bot.logged, /HTTP 500/);
  await say(text('مرحبا'), refused);

  // The reason why an order was not confirmed comes with the number of the order, and whether Meta refused the message.
  for (const [from, result] of [
    [refused, 'no clear answer, it may have arrived: ORDER HTTP 500'],
    [{ from: '213550000030' }, 'not delivered: ORDER Not in the allowed list']
  ] as const) {
    await say(tap('list_reply', 'chorba'), from);
    const order = String((await say(location, from)).biz_opaque_callback_data);
    const lines = new RegExp(`new order: ${order} شوربة فريك[^]*${result.replace('ORDER', order)}`);
    await until(() => lines.test(bot.logged));
    assert.match(bot.logged, lines);
  }
});

test('the example bot: takes the location that answers its question, and no older or much later one', async () => {
  const from = { from: '213550000007' };
  const hoursFromNow = (hours: number): object => ({ timestamp: String(Math.floor(Date.now() / 1000) + hours * 60 * 60) });
  const isOrder = (sent: Record<string, unknown>): boolean => /استلمنا طلبك: محاجب/.test((sent.text as { body: string } | undefined)?.body ?? '');
  // After an outage Meta delivers what came in hours ago. The bot asks for the location only now.
  await say({ ...tap('list_reply', 'mhajeb'), ...hoursFromNow(-4) }, from);
  assert.ok(isOrder(await say(location, from)));
  await say(tap('list_reply', 'mhajeb'), from);
  assert.ok(!isOrder(await say({ ...location, ...hoursFromNow(-1) }, from)), 'sent before the dish was chosen');
  assert.ok(!isOrder(await say({ ...location, ...hoursFromNow(4) }, from)));
  assert.ok(isOrder(await say({ ...location, ...hoursFromNow(2) }, from)));
});

test('the example bot: a choice that Meta delivers late does not replace a newer one', async () => {
  const from = { from: '213550000008' };
  const now = Math.floor(Date.now() / 1000);
  const at = (seconds: number): object => ({ timestamp: String(now + seconds) });
  await say({ ...tap('list_reply', 'mhajeb'), ...at(-60) }, from);
  const sent = bot.sent.length;
  await bot.deliver({ messages: [{ id: 'wamid.LATE', ...from, ...tap('list_reply', 'chorba'), ...at(-120) }] });
  const done = await say({ ...location, ...at(0) }, from);
  assert.match((done.text as { body: string }).body, /استلمنا طلبك: محاجب/);
  assert.equal(bot.sent.length, sent + 1);
});

test('the example bot: a choice that Meta delivers late does not open an order again that is closed', async () => {
  const from = { from: '213550000010' };
  const now = Math.floor(Date.now() / 1000);
  const at = (seconds: number): object => ({ timestamp: String(now + seconds) });
  await say({ ...tap('list_reply', 'mhajeb'), ...at(-60) }, from);
  assert.match(((await say({ ...location, ...at(-30) }, from)).text as { body: string }).body, /استلمنا طلبك: محاجب/);
  const sent = bot.sent.length;
  await bot.deliver({ messages: [{ id: 'wamid.LATE2', ...from, ...tap('list_reply', 'chorba'), ...at(-120) }] });
  // The next answer shows that the late choice was read, and that no order is open.
  const next = await say({ ...location, ...at(0) }, from);
  assert.equal(next.type, 'interactive');
  assert.equal(bot.sent.length, sent + 1);
  // A new choice opens a new order.
  await say({ ...tap('list_reply', 'chorba'), ...at(1) }, from);
  assert.match(((await say({ ...location, ...at(2) }, from)).text as { body: string }).body, /استلمنا طلبك: شوربة فريك/);
});

test('the example bot: takes an order also when the clock of the server is far behind', async () => {
  const from = { from: '213550000009' };
  const later = { timestamp: String(Math.floor(Date.now() / 1000) + 30 * 60 * 60) };
  await say({ ...tap('list_reply', 'mhajeb'), ...later }, from);
  assert.match(((await say({ ...location, ...later }, from)).text as { body: string } | undefined)?.body ?? '', /استلمنا طلبك: محاجب/);
});

test('the example bot: serves one customer in order, and nobody waits for the answer to another', async () => {
  const [slow, other] = ['213550000005', '213550000006'];
  const timestamp = String(Math.floor(Date.now() / 1000));
  const before = bot.sent.length;
  const messages = [
    { id: 'wamid.S1', timestamp, from: slow, ...text('القائمة') },
    { id: 'wamid.S2', timestamp, from: slow, ...text('وقتاش تفتحو') },
    { id: 'wamid.O1', timestamp, from: other, ...text('وقتاش تفتحو') }
  ];
  assert.equal(await bot.deliver({ messages }), 200);
  await until(() => bot.sent.length >= before + 3);
  const sent = bot.sent.slice(before).map(({ to, type }) => `${to} ${type}`);
  assert.deepEqual(sent, [`+${other} text`, `+${slow} interactive`, `+${slow} text`]);
});

test('the example bot: greets once when many messages come together', async () => {
  const from = '213550000004';
  const timestamp = String(Math.floor(Date.now() / 1000));
  const before = bot.sent.length;
  const photos = Array.from({ length: 30 }, (_, i) => ({ id: `wamid.PHOTO${i}`, timestamp, from, type: 'image', image: { id: String(i) } }));
  const menu = { id: 'wamid.MENU', timestamp, from, ...text('القائمة') };
  assert.equal(await bot.deliver({ messages: [...photos.slice(0, 15), menu, ...photos.slice(15)] }), 200);
  await until(() => bot.sent.length >= before + 2);
  await say(text('وقتاش تفتحو'), { from }); // answered after all the others
  const kinds = bot.sent.slice(before).map((message) => (message.interactive as Interactive | undefined)?.type ?? message.type);
  assert.deepEqual(kinds, ['list', 'button', 'text']);
});

test('the example bot: does not answer a repeated webhook, a group, a reaction, an old message or another bot', async () => {
  const now = String(Math.floor(Date.now() / 1000));
  const from = '213550000003';
  const before = bot.sent.length;
  const hello = { id: 'wamid.HELLO', timestamp: now, from, ...text('مرحبا') };
  const messages = [
    hello,
    hello,
    { ...hello, id: 'wamid.GROUP', group_id: 'Y2FwaV9ncm91cDox' },
    { id: 'wamid.REACTION', timestamp: now, from, type: 'reaction', reaction: { message_id: 'wamid.OUT', emoji: '👍' } },
    { ...hello, id: 'wamid.OLD', timestamp: String(Number(now) - 24 * 60 * 60) },
    // As when a business that uses the API writes to this number, which could be the same bot.
    { id: 'wamid.BOT', timestamp: now, from, type: 'unsupported', errors: [{ code: 131051 }], unsupported: { type: 'interactive' } }
  ];
  assert.equal(await bot.deliver({ messages }), 200);
  await until(() => bot.sent.length > before);
  assert.equal(await bot.deliver({ messages: [hello] }), 200);
  const otherNumber = { display_phone_number: '15550783882', phone_number_id: '106540352242923' };
  assert.equal(await bot.deliver({ metadata: otherNumber, messages: [{ ...hello, id: 'wamid.OTHER' }] }), 200);
  // Answered after the others, because one customer is served in order. Meta cannot show the first message to a
  // number that is also in the WhatsApp Business app.
  await say({ type: 'unsupported', errors: [{ code: 131060 }] }, { from });
  assert.equal(bot.sent.length, before + 2);
  assert.match(bot.logged, /ignored a message to the phone number id 106540352242923\n/, 'or a wrong id in .env would leave no trace');
  assert.match(bot.logged, /too old to answer without a template: wamid\.OLD\n/, 'or nobody would know that this customer wrote');
});

test('the example bot: verifies the webhook, and refuses a wrong token or signature', async () => {
  const query = (token: string): string => `/webhook?hub.mode=subscribe&hub.challenge=1158201444&hub.verify_token=${token}`;
  assert.deepEqual(await bot.request('GET', query(VERIFY_TOKEN)), { status: 200, text: '1158201444' });
  assert.equal((await bot.request('GET', query('wrong'))).status, 401);
  assert.equal((await bot.request('POST', '/webhook', '{}')).status, 401);
  assert.equal(await bot.deliver({ contacts: Array(5000).fill({ profile: { name: 'زبون' }, wa_id: '213550000009' }) }), 200, 'in many pieces');
  assert.equal((await bot.request('GET', '*%')).status, 500, 'not a valid address');
  assert.equal((await bot.request('GET', '/other')).status, 404);
});

test('the example bot: says at start which variable is missing or wrong', async () => {
  const cases = [
    { phone: '', message: /SUPPORT_PHONE is not set: see examples\/env\.example/ },
    { phone: '0550 12 34 56', message: /SUPPORT_PHONE needs a plus sign and the country code/ },
    { phone: '+213 550', message: /phone number must have 8 to 15 digits/ }
  ];
  for (const { phone, message } of cases) {
    const wrong = new ServerProcess(code, { PORT: '0', SUPPORT_PHONE: phone });
    try {
      await assert.rejects(wrong.start(), message);
    } finally {
      wrong.stop();
    }
  }
});

test('the example bot: an order that did not reach the kitchen stays open', async () => {
  // As when somebody puts a call here that can fail.
  const line = "console.log('new order:'";
  const failing = code.replace(line, `if (!globalThis.wasDown) throw (globalThis.wasDown = true, new Error('the kitchen is down'));\n    ${line}`);
  assert.notEqual(failing, code);
  const other = new ServerProcess(failing, { PORT: '0', SUPPORT_PHONE: '+213550123456' });
  try {
    await other.start();
    const customer = { from: '213550000002', timestamp: String(Math.floor(Date.now() / 1000)) };
    assert.equal(await other.deliver({ messages: [{ id: 'wamid.1', ...customer, ...tap('list_reply', 'chorba') }, { id: 'wamid.2', ...customer, ...location }] }), 200);
    await until(() => other.logged.includes('the kitchen is down'));
    assert.equal(await other.deliver({ messages: [{ id: 'wamid.3', ...customer, ...location }] }), 200);
    await until(() => other.sent.length > 1);
    assert.match(other.logged, /the kitchen is down\nnew order: \S+ شوربة فريك/);
    assert.match((other.sent[1]?.text as { body: string }).body, /استلمنا طلبك: شوربة فريك/);
  } finally {
    other.stop();
  }
});

// Windows has no such signal: it ends the process at once.
test('the example bot: ends by itself when it is asked to stop', { skip: process.platform === 'win32' }, async () => {
  const quick = code.replace('closeAllConnections(), 5000)', 'closeAllConnections(), 200)');
  assert.notEqual(quick, code);
  const stopped = new ServerProcess(quick, { PORT: '0', SUPPORT_PHONE: '+213550123456' });
  try {
    await stopped.start();
    const silent = connect(stopped.port, '127.0.0.1').on('error', () => {}); // a client that never sends a request
    await new Promise((resolve) => silent.once('connect', resolve));
    const menu = { id: 'wamid.LAST', timestamp: String(Math.floor(Date.now() / 1000)), from: '213550000005', ...text('القائمة') };
    assert.equal(await stopped.deliver({ messages: [menu] }), 200);
    assert.equal(stopped.sent.length, 0, 'the webhook is answered before the work is done');
    const exit = new Promise((resolve) => stopped.child.once('exit', resolve));
    stopped.child.kill('SIGTERM');
    const late = new Promise((resolve) => setTimeout(resolve, 5000, 'still running after 5 seconds').unref());
    assert.equal(await Promise.race([exit, late]), 0);
    await until(() => stopped.sent.length > 0);
    assert.equal(stopped.sent.length, 1, 'the answer that had started was sent');
    silent.destroy();
  } finally {
    stopped.stop();
  }
});

test('examples/try.js: sends its messages to who writes the start word, and says what became of them', async () => {
  const trial = new ServerProcess(codeOf('try.js'), { PORT: '0' });
  try {
    await trial.start();
    const now = String(Math.floor(Date.now() / 1000));
    const from = '213550000002';
    const start = { id: 'wamid.1', timestamp: now, from, ...text(' Waseel ') };
    // A customer of the number, and a start word that Meta delivers only now.
    const customer = { ...start, id: 'wamid.C1', from: '213550000003', ...text('سلام') };
    const late = { ...start, id: 'wamid.C2', timestamp: String(Number(now) - 24 * 60 * 60) };
    assert.equal(await trial.deliver({ messages: [customer, late, start, start] }), 200);
    await until(() => trial.logged.includes('Now tap a button'));
    const kinds = trial.sent.map((sent) => (sent.interactive as Interactive | undefined)?.type ?? sent.type ?? sent.status);
    assert.deepEqual(kinds, ['read', 'reaction', 'text', 'button', 'list', 'cta_url', 'location', 'contacts', 'document', 'location_request_message']);
    assert.ok(trial.sent.every(({ to, message_id }) => to === `+${from}` || message_id === 'wamid.1'));
    assert.deepEqual(trial.sent[8]?.document, { id: 'MEDIA', caption: 'ملف مرفوع', filename: 'تجربة.txt' });
    assert.match(trial.logged, /ignored: a message from somebody[^]*ignored: waseel, written more than 24 hours ago by the clock of this computer\naccepted by Meta: read mark\naccepted by Meta: reaction\naccepted by Meta: text\n/);

    const failed = { id: 'wamid.B', status: 'failed', timestamp: now, biz_opaque_callback_data: 'buttons', errors: [{ code: 131026, title: 'Message undeliverable' }] };
    await trial.deliver({ statuses: [failed, { id: 'wamid.OUT', status: 'sent', timestamp: now }] });
    await until(() => trial.logged.includes('sent: '));
    assert.match(trial.logged, /failed: buttons [^]*131026[^]*Message undeliverable[^]*sent: the reaction, or a message/);

    const photo = { id: 'wamid.2', timestamp: now, from, type: 'image', image: { id: '7', mime_type: 'image/jpeg', url: 'https://lookaside.fbsbx.com/whatsapp_business/attachments/?mid=7' } };
    const answers = [{ ...photo, id: 'wamid.3', ...tap('button_reply', 'yes') }, { ...photo, id: 'wamid.4', ...location }, photo];
    await trial.deliver({ messages: answers });
    await until(() => trial.logged.includes('bytes'));
    assert.match(trial.logged, /received: a tap on x yes\nreceived: location 36\.7538 3\.0588\nreceived: image image\/jpeg 7 bytes\n/);
    assert.equal(trial.sent.length, kinds.length);
    // The start word starts it again, also when the clock of the computer is far behind.
    await trial.deliver({ messages: [{ ...start, id: 'wamid.5', timestamp: String(Number(now) + 30 * 60 * 60) }] });
    await until(() => trial.sent.length === 2 * kinds.length);
    assert.equal(trial.sent.length, 2 * kinds.length);
  } finally {
    trial.stop();
  }
});

test('examples/try.js: tells a refusal of Meta from no clear answer, and ignores another phone number', async () => {
  const trial = new ServerProcess(codeOf('try.js'), { PORT: '0' });
  try {
    await trial.start();
    const now = String(Math.floor(Date.now() / 1000));
    const message = { id: 'wamid.1', timestamp: now, from: '213550000001', ...text('waseel') };
    const other = { metadata: { display_phone_number: '1', phone_number_id: '42' } };
    await trial.deliver({ ...other, statuses: [{ id: 'wamid.X', status: 'read', timestamp: now }], messages: [message] });
    await until(() => trial.logged.includes('correct the id'));
    assert.match(trial.logged, /ignored: a message to the number with the id 42, which is not your WHATSAPP_PHONE_NUMBER_ID\./);
    assert.ok(!trial.logged.includes('read:'), 'a status of another number');
    await trial.deliver({ messages: [message] });
    await until(() => trial.logged.includes('write waseel again'));
    assert.equal(trial.logged.match(/NO CLEAR ANSWER: [a-z ]+ - .*HTTP 500/g)?.length, 9, trial.logged);
    await trial.deliver({ messages: [{ ...message, id: 'wamid.2', from: '213550000030' }] });
    await until(() => trial.logged.split('write waseel again').length > 2);
    assert.equal(trial.logged.match(/REFUSED: [a-z ]+ - .*Not in the allowed list/g)?.length, 9, trial.logged);
    assert.ok(!trial.logged.includes('Now tap'));
  } finally {
    trial.stop();
  }
});

test('examples/try.js with a phone number: only sends, without a webhook and what belongs to it, and ends', async () => {
  /** What the program sent and wrote until it ended by itself. */
  const run = async (...args: string[]): Promise<ServerProcess> => {
    const trial = new ServerProcess(codeOf('try.js'), { PORT: '0', WHATSAPP_APP_SECRET: '', WHATSAPP_VERIFY_TOKEN: '' }, args);
    try {
      await assert.rejects(trial.start(), /the example stopped at start/);
      return trial;
    } finally {
      trial.stop();
    }
  };
  // The shell gives a number with spaces as several arguments.
  const [good, refused, national, without] = await Promise.all([run('+213', '550 00', '00 02'), run('+213550000030'), run('0550000002'), run()]);
  const kinds = good.sent.map((sent) => (sent.interactive as Interactive | undefined)?.type ?? sent.type);
  assert.deepEqual(kinds, ['text', 'button', 'list', 'cta_url', 'location', 'contacts', 'document', 'location_request_message'], good.logged);
  assert.ok(good.sent.every(({ to, context }) => to === '+213550000002' && context === undefined));
  assert.match(good.logged, /^Sending to \+213550000002\. If that is not your number, [^]*\naccepted by Meta: location request\nNow look at your phone\. If nothing arrives, write any message to the number/);
  assert.ok(!good.logged.includes('REFUSED'), good.logged);
  assert.equal(good.child.exitCode, 0);

  assert.equal(refused.logged.match(/REFUSED: [a-z ]+ - .*Not in the allowed list/g)?.length, 8, refused.logged);
  assert.match(refused.logged, /Settle the reason above, then start this program again\.\n$/);

  assert.match(national.logged, /a number with a leading 0 is national: write it with \+ and its country code/);
  assert.equal(national.child.exitCode, 1);
  assert.match(without.logged, /WHATSAPP_APP_SECRET is not set: see examples\/env\.example/);
  assert.equal(national.sent.length + without.sent.length, 0);
});
