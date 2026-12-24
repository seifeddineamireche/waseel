# waseel

[![CI](https://github.com/seifeddineamireche/waseel/actions/workflows/ci.yml/badge.svg)](https://github.com/seifeddineamireche/waseel/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

[English](README.md)

مكتبة TypeScript للتعامل مع **واجهة WhatsApp Cloud API الرسمية** (Meta Graph API). ترسل الرسائل، وتتحقق من الـ webhooks وتقرؤها، وتوحّد أرقام الهواتف، وتطابق الكلمات المفتاحية العربية لبوتات بسيطة. لا تحتاج وقت التشغيل إلى أي حزمة أخرى، ولا تستعمل إلا `fetch` ووحدات تأتي مع Node.js.

> **غير رسمية.** لم تصنع Meta ولا WhatsApp هذه المكتبة، ولا تعتمدها ولا تدعمها أي منهما. لا تستعمل المكتبة إلا Cloud API الرسمية، ولا تستعمل WhatsApp Web ولا أي بروتوكول مأخوذ بالهندسة العكسية. كُتبت من وثائق Meta العامة، و**لم تُجرَّب بعد على حساب WhatsApp Business حقيقي** (انظر [الحدود](#الحدود)). جرّبها أولًا برقم الاختبار الذي تعطيك إياه Meta.

## التثبيت

المكتبة ليست على npm بعد. إلى أن يصدر أول إصدار، ابنِها من المصدر (Node.js 20 أو أحدث):

```sh
git clone https://github.com/seifeddineamireche/waseel.git
cd waseel
npm ci
npm run build
```

ثم أضفها إلى مشروعك بمسار النسخة التي عندك:

```sh
npm install ../waseel
```

هذا الأمر يصنع رابطًا إلى النسخة فقط، فيعمل على حاسوبك ولا يعمل على خادم أو في حاوية. ولهذين شغّل `npm pack` داخل النسخة، وانسخ الملف `waseel-0.1.0.tgz` الذي ينتج عنه إلى مشروعك، وأضفه إلى git، ثم شغّل <code dir="ltr">npm install ./waseel-0.1.0.tgz</code>.

بعد أول إصدار يكفي `npm install waseel`.

المكتبة وحدة ES. ففي مشروع جديد ضع <code dir="ltr">"type": "module"</code> في ملف `package.json` واستعمل `import`. أما مشروع CommonJS الموجود فيبقى كما هو: حمّل المكتبة فيه بـ <code dir="ltr">await import('waseel')</code> داخل دالة async، أو بـ <code dir="ltr">require('waseel')</code> ابتداءً من Node.js 20.19 أو 22.12. وفي TypeScript ثبّت <code dir="ltr">@types/node</code> أيضًا، واكتب <code dir="ltr">"node"</code> ضمن `types` في `tsconfig.json`. وإذا كان TypeScript يُخرج CommonJS فاجعل `module` هو `nodenext`، حتى لا يتحول <code dir="ltr">import()</code> إلى <code dir="ltr">require()</code>. أما عبارة `import` في أول الملف فتتحول إليه مع ذلك، فتحتاج هي أيضًا إلى Node.js 20.19 أو 22.12، وإلى TypeScript 5.8 أو أحدث.

## ما تحتاجه من Meta

تحتاج إلى تطبيق على منصة مطوّري Meta أُنشئ لحالة استخدام WhatsApp. ودليل Meta لذلك هو [Get started with the Cloud API](https://developers.facebook.com/documentation/business-messaging/whatsapp/get-started). وهذا مختصره:

<div dir="rtl">

| القيمة | من أين تأتي |
| --- | --- |
| رمز الوصول (access token) | في لوحة التطبيق زر، في قسم API Setup، يولّد رمزًا مؤقتًا تنتهي صلاحيته سريعًا. وللإنتاج أنشئ [مستخدم نظام](https://developers.facebook.com/documentation/business-messaging/whatsapp/access-tokens) في Business Settings، وأسند إليه تطبيقك وحساب WhatsApp وحساب المراسلة (Messaging account)، ثم ولّد رمزًا بصلاحية `whatsapp_business_messaging` (ويذكر الدليل أيضًا `whatsapp_business_management` و`business_management`). وتختار هناك متى تنتهي صلاحيته، فسجّل التاريخ عندك. |
| معرّف رقم الهاتف (phone number id) | يظهر في قسم API Setup عندما تختار رقم الإرسال، وليس هو رقم الهاتف نفسه. وتجده أيضًا في الحقل `metadata.phone_number_id` في webhooks الرسائل. رقم الاختبار الذي تعطيك إياه Meta جاهز للاستعمال. أما رقمك أنت فيجب أن [تسجّله](https://developers.facebook.com/documentation/business-messaging/whatsapp/business-phone-numbers/registration) أولًا بطلب واحد إلى الـ API، لا ترسله لوحة التطبيق ولا هذه المكتبة. وقبل ذلك ترفض Meta كل إرسال برمز الخطأ `133010`. |
| المفتاح السري للتطبيق (app secret) | في لوحة التطبيق، في App settings ثم Basic. به يُوقَّع كل webhook في الترويسة `X-Hub-Signature-256`. انظر [Webhooks getting started](https://developers.facebook.com/docs/graph-api/webhooks/getting-started). |
| رمز التحقق (verify token) | نص تختاره بنفسك وتكتبه لاحقًا، بعد أن يعمل خادمك، في إعدادات الـ webhook في التطبيق. وتعيده Meta في طلب التحقق لتتأكد أنت من أنه النص نفسه. |

</div>

تقسم Meta حساب WhatsApp Business السابق (WABA) إلى [حسابين](https://developers.facebook.com/documentation/business-messaging/whatsapp/account-model-evolution). ففي حساب WhatsApp رقم هاتفك، وفي حساب المراسلة (Messaging account) قوالبك والفوترة واشتراكات الـ webhook، وله المعرّف السابق نفسه. ويحتاج مستخدم النظام إلى الوصول إليهما معًا. وتتقاضى Meta [مقابلًا عن الرسائل](#نافذة-24-ساعة-والقوالب)، فأضف طريقة دفع إلى حساب المراسلة قبل أن ترسل قوالب من رقم لك، وقبل أن يزداد عدد مستعملي البوت.

تتغير لوحة Meta مع الوقت، فاتبع صفحاتها الحالية إذا اختلف اسم ما. واحفظ القيم الأربع كلها على خادمك، خارج المستودع.

## بداية سريعة

الأمثلة مكتوبة بلغة TypeScript. في ملف <code dir="ltr">.js</code> احذف الأنواع وعلامة <code dir="ltr">!</code> التي بعد `process.env`. وتجد بوتًا كاملًا بلغة JavaScript في [`examples/bot.js`](examples/bot.js).

ضع القيم الأربع في ملف <code dir="ltr">.env</code> بالأسماء `WHATSAPP_TOKEN` و`WHATSAPP_PHONE_NUMBER_ID` و`WHATSAPP_APP_SECRET` و`WHATSAPP_VERIFY_TOKEN`، وشغّل تطبيقك بالأمر `node --env-file=.env app.js` (Node.js 20.6 أو أحدث).

قبل أن ترسل أول نص، اكتب أي رسالة من هاتفك إلى رقمك التجاري. فلا توصل Meta نصًا إلا خلال 24 ساعة من آخر رسالة أرسلها المستخدم إليك: انظر [نافذة 24 ساعة](#نافذة-24-ساعة-والقوالب). ومع رقم الاختبار الذي تعطيك إياه Meta أضف هاتفك أيضًا إلى المستلمين في قسم API Setup.

أرسل نصًا:

```ts
import { WhatsAppClient, MessageInputError, WhatsAppApiError } from 'waseel';

const client = new WhatsAppClient({
  accessToken: process.env.WHATSAPP_TOKEN!,
  phoneNumberId: process.env.WHATSAPP_PHONE_NUMBER_ID!
});

try {
  // رقم دولي كامل، ولا بأس بالمسافات والشرطات والأقواس كما هنا
  // +966 50 123-4567
  const sent = await client.sendText('+966501234567', 'مرحبا');
  console.log(sent.messageId);
} catch (err) {
  if (err instanceof MessageInputError) console.error(err.issues);
  else if (err instanceof WhatsAppApiError) console.error(err.status, err.code, err.message);
  else throw err;
}
```

استقبل الـ webhooks بـ `node:http`. يُحسب التوقيع على البايتات الخام، فاقرأ جسم الطلب كما يصل، ولا تحلّله قبل ذلك:

```ts
import { createServer } from 'node:http';
import {
  WhatsAppClient,
  WebhookVerificationError,
  createKeywordRouter,
  readRawBody,
  verifySubscription,
  verifyWebhook,
  type IncomingMessage
} from 'waseel';

const client = new WhatsAppClient({
  accessToken: process.env.WHATSAPP_TOKEN!,
  phoneNumberId: process.env.WHATSAPP_PHONE_NUMBER_ID!
});

const route = createKeywordRouter([
  { id: 'hours', keywords: ['ساعات العمل', 'متى تفتحون'] },
  { id: 'price', keywords: ['سعر', 'أسعار'], attachedLetters: true }, // فالكلمتان "السعر" و"والأسعار" تطابقان أيضًا
  { id: 'how-much', keywords: ['كم'] } // كلمة كاملة، فالتحية "مرحبا بكم" لا تطابقها
]);

const seen = new Set<string>(); // استعمل في الإنتاج مخزنًا مشتركًا تنتهي صلاحية ما فيه

async function handleMessage(message: IncomingMessage): Promise<void> {
  const to = message.from ?? message.userId; // من له اسم مستخدم يمكنه أن يخفي رقمه
  if (message.type !== 'text' || !to || message.groupId) return;
  const hit = route(message.body);
  if (hit?.rule.id === 'hours') await client.sendText(to, 'نفتح من 9 إلى 5');
}

createServer(async (req, res) => {
  // أبقِ كل شيء داخل الكتلة التالية: الخطأ الذي يفلت من هذه الدالة يوقف البرنامج كله
  try {
    const url = new URL(`http://localhost${req.url}`);
    if (url.pathname !== '/webhook') return void res.writeHead(404).end();

    if (req.method === 'GET') {
      // طلب التحقق، ويصل عندما تحفظ العنوان في لوحة التطبيق
      const challenge = verifySubscription(url.searchParams, process.env.WHATSAPP_VERIFY_TOKEN!);
      return void res.writeHead(200, { 'Content-Type': 'text/plain' }).end(challenge);
    }

    const body = await readRawBody(req); // تتوقف عند 4 ميغابايت، لأن أي شخص يستطيع أن يطلب هذا العنوان
    const events = verifyWebhook({ body, headers: req.headers }, process.env.WHATSAPP_APP_SECRET!);
    res.writeHead(200).end(); // أجب بسرعة، ثم اعمل

    // الرسالة التي قُبلت قد تفشل لاحقًا، ولا تعرف ذلك إلا من هنا
    for (const { id, status, errors } of events.statuses) if (status === 'failed') console.error(id, errors);
    for (const { code, title, details } of events.errors) console.error(code, title, details);

    for (const message of events.messages) {
      if (seen.has(message.id)) continue; // قد يصل الطلب نفسه أكثر من مرة
      seen.add(message.id);
      // فشل رد واحد يجب ألا يوقف البقية
      await handleMessage(message).catch((err) => console.error(err instanceof Error ? err.message : err));
    }
  } catch (err) {
    console.error(err instanceof Error ? err.message : err); // يذكر أيضًا أن المفتاح السري أو رمز التحقق خاطئ
    if (!res.headersSent) res.writeHead(err instanceof WebhookVerificationError ? 401 : 500, { Connection: 'close' }).end();
  }
}).listen(3000);
```

لا تتصل Meta إلا بعنوان HTTPS عام، فإذا كنت تعمل على حاسوبك فضع نفقًا (tunnel) أمام المنفذ 3000. شغّل الخادم أولًا. ثم اكتب ذلك العنوان وفي آخره <code dir="ltr">/webhook</code>، ومعه رمز التحقق، في إعدادات الـ webhook في التطبيق، واشترك في الحقل `messages`: انظر [استقبال الـ webhooks](#استقبال-الـ-webhooks). ولتجرّب المثال اكتب "متى تفتحون؟" إلى رقم التطبيق: لا يجيب إلا عن هذه القاعدة، ويسكت عن غيرها. وإذا لم يصل أي webhook فانظر أيضًا إلى وضع التطبيق: يكون التطبيق الجديد في [وضع التطوير](https://developers.facebook.com/documentation/development/build-and-test/app-modes)، و[لا ترسل إليه Meta كل الـ webhooks](https://developers.facebook.com/documentation/business-messaging/whatsapp/webhooks/overview#troubleshooting) إلى أن تنشره أنت.

لترى المزيد على هاتفك، أوقف خادمك وشغّل [`examples/try.js`](examples/try.js) داخل نسخة من المستودع، بالقيم الأربع نفسها وعنوان الـ webhook نفسه. ثم اكتب `waseel` إلى الرقم من هاتفك: يرسل إليك رسائل من معظم الأنواع (دون القوالب، لأن Meta يجب أن توافق على القالب أولًا)، ويطبع ما قبلته Meta وما وصل إلى هاتفك وما ترسله أنت. وقبل أن يكون لديك webhook، اكتب أي رسالة إلى الرقم، ثم أضف رقم هاتفك إلى الأمر، مثل `node --env-file=.env examples/try.js +966501234567`: يرسل الرسائل فقط، ويكفيه رمز الوصول ومعرّف رقم الهاتف.

تجد بوتًا كاملًا لمطعم، يعرض قائمة الطعام ويستلم طلبات الزبائن ويسألهم عن موقع التوصيل، في [`examples/bot.js`](examples/bot.js).

أبقِ في خادمك على `try`: الخطأ الذي يفلت من دالة async يوقف البرنامج. وأبقِ على حد أقصى لحجم الجسم: أي شخص يستطيع أن يطلب هذا العنوان، لأن التوقيع لا يُفحص إلا بعد قراءة الجسم. وبعد أن تجيب بـ 200 لا تعتمد على أن تعيد Meta إرسال الـ webhook: سلّم العمل إلى طابور (queue) إذا كنت لا تحتمل ضياع رسالة.

في `message.from` رقم هاتف المرسل، ويقبله `sendText` كما هو. وقد يغيب إذا كان للمستخدم اسم مستخدم في WhatsApp، فأرسل عندها إلى `message.userId` كما في المثال. وللتعرّف على الشخص استعمل `message.userId` أيضًا كما تنصح Meta، فهو موجود مع رقم الهاتف وبدونه. ويتغير عندما يغيّر الشخص رقمه، فتعطيك رسالة من نوع `system` القيمة `newUserId`، ومعها `previousUserId` إذا كانت Meta تعرفها، فحدّث ما خزّنته. والرقم الجديد في `newWaId`. فإذا غاب فاحذف الرقم الذي خزّنته وأرسل إلى `newUserId`، لأن الرقم القديم قد يصير لشخص آخر. والرسالة التي لها `groupId` كُتبت في مجموعة، و`from` هو من كتبها، فالرد على `from` يصل إليه وحده.

يرسل كل `client` من رقم هاتف واحد. وإذا كان لتطبيقك عدة أرقام فإن الـ webhooks الخاصة بها كلها تصل إلى هذا العنوان افتراضيًا، بعد أن [يشترك](#استقبال-الـ-webhooks) التطبيق في حساب المراسلة لكل منها. ويخبرك `message.phoneNumberId` بالرقم الذي كتب إليه المستخدم، فأجب بالـ `client` الخاص بذلك الرقم.

وإذا كان خادمك يخدم عدة تطبيقات في Meta فأعطِ كل تطبيق عنوان webhook خاصًا به، حتى تعرف أي مفتاح سري وأي رمز تحقق تستعمل. وبعد <code dir="ltr">verifyWebhook()</code> استعمل فقط الرسائل والحالات التي يكون `phoneNumberId` فيها رقمًا من أرقام ذلك التطبيق، لأن من يملك المفتاح السري لتطبيق يستطيع أن يوقّع webhook يذكر رقم تطبيق آخر.

## إرسال الرسائل

```ts
const to = '+966501234567';

await client.sendText(to, 'Your order has shipped', { previewUrl: false });
await client.sendButtons(to, {
  body: 'Confirm your appointment?',
  buttons: [{ id: 'yes:1042', title: 'Yes' }, { id: 'no:1042', title: 'No' }]
});
await client.sendList(to, {
  body: 'Choose a branch',
  buttonText: 'Branches',
  sections: [{ title: 'Riyadh', rows: [{ id: 'olaya', title: 'Olaya', description: 'Open until 11 pm' }] }]
});
await client.sendTemplate(to, {
  name: 'order_confirmation',
  language: 'ar',
  components: [{ type: 'body', parameters: [{ type: 'text', text: '1042' }] }]
});
await client.sendMedia(to, { type: 'image', link: 'https://example.com/receipts/1042.png', caption: 'Receipt' });
await client.sendLocation(to, { latitude: 24.7136, longitude: 46.6753, name: 'Olaya branch' });
await client.sendUrlButton(to, { body: 'Book your visit online', buttonText: 'Book now', url: 'https://example.com/book' });
await client.sendLocationRequest(to, { body: 'Where should we deliver?' });
await client.sendContacts(to, {
  contacts: [{ formattedName: 'Sara, support', phones: [{ phone: '+966 50 123 4567', waId: '966501234567' }] }]
});

// معرّف رسالة وصلتك، وتأخذه منها هكذا
// incomingMessageId = message.id
await client.sendReaction(to, incomingMessageId, '👍');
await client.markAsRead(incomingMessageId, { typingIndicator: true });
```

- الدوال هي:
  - النص والقوالب والأزرار: `sendText` و`sendTemplate` و`sendButtons` (من زر واحد إلى 3 أزرار رد) و`sendList` و`sendUrlButton` (زر واحد يفتح صفحة ويب). وتقبل الثلاث الأخيرة أيضًا نصًا في `header` ونصًا في `footer`. ويمكن أن يكون `header` في `sendButtons` ملفًا بدل النص: <code dir="ltr">{ type: 'image', id }</code> أو <code dir="ltr">{ type: 'image', link }</code>، ومثله مع `video` و`document`. أما في `sendUrlButton` فيحتاج هذا الملف إلى `link`، ولا يُقبل `id`؛
  - الملفات: `sendMedia` لصورة `image` أو فيديو `video` أو صوت `audio` أو مستند `document` أو ملصق `sticker`، بمعرّف [ملف مرفوع](#الملفات) في `id` أو برابط عام في `link`. تحتفظ Meta بنسخة من ملف الرابط 10 دقائق، فإذا تغيّر الملف فأرسله برابط جديد. ومع `voice: true` يُرسل الملف الصوتي رسالة صوتية، ويجب أن يكون Ogg بترميز OPUS؛
  - الموقع: `sendLocation`، و`sendLocationRequest` التي تطلب موقع المستخدم. والجواب رسالة واردة من نوع `location`؛
  - رقم الهاتف: `sendContactRequest` تطلب رقم الهاتف من المستخدم الذي له اسم مستخدم. والجواب رسالة واردة من نوع `contacts`، فيها بطاقة حقلها `origin` يساوي `contact_request`؛
  - جهات الاتصال: `sendContacts`، والمطلوب فيها `formattedName` فقط. الهاتف الذي معه `waId` يظهر معه زر لمراسلة صاحبه، والذي ليس معه يظهر معه زر لدعوته إلى WhatsApp؛
  - التفاعل والقراءة: `sendReaction`، و`markAsRead` التي لا ترجع شيئًا. وتَعُدّ Meta عندها الرسائل السابقة في المحادثة مقروءة أيضًا، إلا في المجموعات.
- قد يضغط المستخدم زرًا أو صفًا من القائمة في رسالة قديمة أيضًا. فضع رقم الطلب في `id` كما في المثال (256 حرفًا على الأكثر للزر، و200 للصف)، أو قارن `replyTo` في الجواب بقيمة `messageId` للرسالة التي أرسلتها. أما أزرار الرد السريع في القالب فليس لها `id`: أضف لكل زر منها <code dir="ltr">{ type: 'button', sub_type: 'quick_reply', index: 0, parameters: [{ type: 'payload', payload: 'confirm:1042' }] }</code> إلى `components`، وضع في `index` موضعه بين كل أزرار القالب، بدءًا من 0. وعندما يضغط المستخدم الزر يرجع إليك هذا النص في `payload` لرسالة من النوع `button`. وإذا لم تضف ذلك فلا يكون في `payload` إلا نص الزر. ولا يرجع `callbackData` مع الجواب، بل مع الحالات فقط.
- كل إرسال يرجع <code dir="ltr">{ messageId, waId, raw }</code>، ومع بعض القوالب `messageStatus` أيضًا، وهي تخبرك إن كانت Meta قد أخّرت الرسالة لتقيّم أولًا قالبًا جديدًا أو حملة كبيرة. قارن `messageId` مع `id` في `events.statuses` لتتابع التوصيل.
- توجد ثلاثة خيارات لكل رسالة إلا التفاعل. تأخذها `sendText` و`sendTemplate` في الوسيط الثالث، وتأخذها كل الدوال الأخرى داخل كائن المدخلات:
  - الخيار `replyTo`: معرّف رسالة سابقة لتكون رسالتك ردًا عليها. ولا يُظهر WhatsApp الرسالة المقتبسة فوق القالب؛
  - الخيار `callbackData`: نص خاص بك، مثل رقم الطلب. وتعيده كل حالة من حالات الرسالة في `callbackData`. وأقصاه 512 حرفًا. وقد تصل حالة قبل أن يعطيك الإرسال `messageId`، فإذا كنت تخزّن الحالات فاحفظ مفتاحًا خاصًا بك أولًا وأرسله هنا. واستعمل مفتاحًا جديدًا لكل رسالة، حتى عندما تعيد إرسال رسالة (مثل `1042:2`)، وإلا فلن تميّز حالات الرسالتين؛
  - الخيار `identityKeyHash`: لرسالة لا يجوز أن يستلمها إلا الشخص الذي تعرفه، مثل كشف حساب. ويحتاج إلى [فحص تغيّر الهوية](https://developers.facebook.com/documentation/business-messaging/whatsapp/business-phone-numbers/phone-numbers#identity-change-check) عند Meta، وأنت تفعّله لرقمك. وبعدها تأتي مع الرسائل الواردة والحالات قيمة `identityKeyHash`: خزّنها عندما تتأكد من هوية المستخدم. فإذا تغيّرت هويته بعد ذلك لم توصل Meta الرسالة، ووصلت حالة `failed` برمز الخطأ `137000`. وتحقّق عندها بطريقة غير WhatsApp ممن صار الرقم عنده. ثم أرسل من جديد بلا `identityKeyHash`، وخزّن القيمة الجديدة التي تأتي بها الحالة. وإذا جاءتك رسالة أو حالة بقيمة تختلف عن القيمة التي خزّنتها، فلا تخزّن الجديدة قبل أن تتحقق بالطريقة نفسها: فقد يكون الرقم صار لشخص غريب.
- إذا أردت أن ترسل ما استلمته إلى شخص آخر، فمرّر الحقول واحدًا واحدًا، مثل <code dir="ltr">{ latitude, longitude }</code>، ولا تمرّر الرسالة نفسها: فقيمتا `replyTo` و`identityKeyHash` فيها تخصّان المحادثة التي جاءت منها.
- المستلم `to` رقم هاتف أو معرّف مستخدم:
  - رقم الهاتف يمر على <code dir="ltr">normalizePhone()</code> بلا دولة افتراضية، فمرّر أرقامًا دولية كاملة. ويُرسل بعلامة الجمع، لأن Meta تضع مفتاح دولة رقمك التجاري أمام الرقم الذي لا علامة له؛
  - معرّف المستخدم، مثل `US.13491208655302741918`، هو `userId` في رسالة واردة، أو `recipientUserId` في عنصر من `events.statuses`. ويكون في النتيجة عندها `userId` بدل `waId`. ولا يعمل إلا من أرقام الشركة التي وصل إليها، ولا مع قوالب المصادقة، فترفضها Meta برمز الخطأ `131062`.
- مكوّنات القالب `components` في `sendTemplate` فيها قيم متغيراته: في المثال أعلاه تحل `1042` محل <code dir="ltr">{{1}}</code> في النص. والمتغير الذي له اسم، مثل <code dir="ltr">{{first_name}}</code>، يحتاج إلى اسمه أيضًا: <code dir="ltr">{ type: 'text', parameter_name: 'first_name', text: 'Sara' }</code>. وإذا كان الرابط الذي يفتحه الزر ينتهي بمتغير فرمّز قيمة المتغير بنفسك (`encodeURIComponent`)، إلا كلمة المرور لمرة واحدة. وأنواع هذه المكوّنات معرّفة لكل قالب توثقه Meta، مثل القسائم والشرائح (carousel) وكلمات المرور لمرة واحدة.
- الحدود التي توثقها Meta تُفحص قبل إرسال أي شيء: النص 4096 حرفًا، وعنوان الزر 20، والقائمة 10 صفوف على الأكثر، والتعليق 1024، وغيرها. ويسرد `MessageInputError` كل المشاكل دفعة واحدة. والجدول الكامل في `MESSAGE_LIMITS`. ويُرسل شيئان كما هما، لأن المكتبة لا تستطيع الحكم عليهما:
  - مكوّنات القالب `components`، لأن حدودها تتبع النص المعتمد؛
  - صيغة ملف الوسائط: انظر [الأنواع المدعومة](https://developers.facebook.com/documentation/business-messaging/whatsapp/business-phone-numbers/media#supported-media-types) عند Meta.
- الإصدار الافتراضي من Graph API هو `DEFAULT_GRAPH_API_VERSION`. وللالتزام بإصدار آخر حدّده في `apiVersion`. وتتخلى المكتبة عن الطلب بعد 30 ثانية، أو بعد `timeoutMs` التي تحددها. ويمكنك أن تمرّر `fetch` خاصة بك، من أجل proxy مثلًا. ويجب أن تستعمل الـ `signal` الذي تستلمه، وإلا فلا أثر لـ `timeoutMs`، وأن تلتزم بـ <code dir="ltr">redirect: 'manual'</code>، وإلا فقد تنقل إعادة التوجيه رمز الوصول إلى خادم آخر. وحتى لو زدت `timeoutMs` تتخلى `fetch` التي في Node عن الاتصال بعد 10 ثوانٍ، وإذا كانت للخادم عدة عناوين تركت كل عنوان بعد ربع ثانية إلى الذي يليه. فإذا فشل الإرسال فورًا مع `ETIMEDOUT` فالاتصال يحتاج إلى وقت أطول: استدعِ <code dir="ltr">setDefaultAutoSelectFamilyAttemptTimeout(2000)</code> من `node:net` عند بدء برنامجك.
- ترفض Meta الرسائل السريعة أكثر من اللازم: برمز الخطأ `130429` فوق طاقة رقمك (80 رسالة في الثانية افتراضيًا، والرسائل الواردة محسوبة منها)، وبرمز الخطأ `131056` فوق رسالة كل 6 ثوانٍ إلى المستخدم نفسه، بعد 45 رسالة متتابعة على الأكثر. والخيار `maxRetries` عند إنشاء الـ `client` (من 0 إلى 5، ومعطّل افتراضيًا) يعيد إرسال الرسالة المرفوضة بعد ثانية إلى ثانيتين، ثم 4 إلى 8، ثم 16 إلى 32 وهكذا، [كما تنصح Meta](https://developers.facebook.com/documentation/business-messaging/whatsapp/about-the-platform#rate-limits). وقبل أن تفعّله اعلم أن:
  - الرسالة التي تفشل لأي سبب آخر لا يُعاد إرسالها أبدًا، لأن إعادتها بعد انتهاء المهلة أو خطأ في الخادم قد توصلها إلى الزبون مرتين؛
  - الرفض قد يصل لاحقًا أيضًا، في حالة `failed` برموز الخطأ نفسها. وهذا تعالجه أنت؛
  - الإرسال مع القيمة 5 قد يبقى معلّقًا 11 دقيقة ونصف الدقيقة، زيادة على مدة الطلبات. فأجب عن الـ webhook قبل أن ترسل، ولا تجعل زبائن آخرين ينتظرون ذلك الإرسال. والرسالة المنتظِرة في الذاكرة فقط، وتضيع إذا توقف البرنامج؛
  - رسالة ترسلها لاحقًا قد تخرج قبل رسالة تنتظر، إلا إذا انتظرت كل إرسال إلى المستخدم قبل الذي يليه. وتُعاد `markAsRead` بالطريقة نفسها.
- تحدّ Meta أيضًا من عدد الأشخاص المختلفين الذين تستطيع أن تراسلهم خارج نافذة 24 ساعة، خلال أي 24 ساعة: 250 لمحفظة أعمال جديدة (business portfolio)، ثم 2,000 فأكثر، لكل أرقامها معًا. انظر [حدود المراسلة](https://developers.facebook.com/documentation/business-messaging/whatsapp/messaging-limits) عند Meta قبل أن ترسل حملة.
- [لا تضمن Meta](https://developers.facebook.com/documentation/business-messaging/whatsapp/messages/send-messages#delivery-sequence-of-multiple-messages) أن تصل الرسائل بالترتيب الذي أرسلتها به. فإذا كان الترتيب مهمًا فانتظر حالة `delivered` أو `read` لكل رسالة قبل أن ترسل التي تليها.
- إذا كان رمز الوصول صالحًا لأكثر من حساب مراسلة لهذا الرقم، فضع `messagingAccountId` في خيارات الـ `client` حتى [تحاسب Meta الحساب الصحيح](https://developers.facebook.com/documentation/business-messaging/whatsapp/account-model-evolution/messaging). وفي غير ذلك اتركه.
- لا يرجع الـ `client` نتيجة مزيفة أبدًا: الجواب 2xx الذي ليس فيه معرّف رسالة يرمي `WhatsAppApiError`. ورمز الوصول في حقل خاص، ولا يظهر أبدًا في الأخطاء ولا النتائج ولا <code dir="ltr">JSON.stringify(client)</code>، حتى لو اقتبسه الجواب.

### الملفات

```ts
import { readFile, writeFile } from 'node:fs/promises';

// ارفع الملف مرة وأرسله مرات: يبقى محفوظًا 30 يومًا
const { id } = await client.uploadMedia({
  data: await readFile('menu.pdf'),
  mimeType: 'application/pdf',
  filename: 'menu.pdf'
});
await client.sendMedia(to, { type: 'document', id, filename: 'menu.pdf', caption: 'قائمة الطعام' });

// نزّل ما أرسله لك مستخدم. الرسالة هنا إحدى الرسائل الواردة
if (message.type === 'image') {
  const { data, mimeType } = await client.downloadMedia(message);
  if (mimeType === 'image/jpeg') await writeFile(`${message.mediaId}.jpg`, data);
}
```

- تأخذ `downloadMedia` رسالة واردة فيها صورة أو فيديو أو صوت أو مستند أو ملصق، أو معرّف ملف تابع لرقم الهاتف الذي يرسل منه الـ `client`. وتحتفظ Meta بالملفات الواردة 7 أيام. ويعمل رابط الملف الذي في الرسالة 5 دقائق، وبعدها تطلب المكتبة رابطًا جديدًا. وقد تكون في `mimeType` معاملات: الرسالة الصوتية `audio/ogg; codecs=opus`.
- إذا فعّلت عند Meta إعداد [No Storage](https://developers.facebook.com/documentation/business-messaging/whatsapp/no-storage)، فإنها تحتفظ بالملفات الواردة ساعة واحدة فقط، وبالمرفوعة أيضًا، لأن المكتبة لا ترسل `ttl_minutes` التي تطيل هذه المدة.
- يُحفظ الملف في الذاكرة. ويُرفض أثناء وصوله بخطأ `WhatsAppApiError` إذا كان أكبر من `maxBytes`. والقيمة الافتراضية 100 ميغابايت، وهي أكبر حجم تمرّره Meta إليك. وإذا أرسل مستخدم ملفًا أكبر وصلك في الـ webhook رمز الخطأ `131052` بدلًا من الملف، فتستطيع أن تخبره. ابحث عن هذا الرمز في `errors` من رسالة نوعها `unsupported` وفي `events.errors`. وإذا وضعت قيمة أصغر في `maxBytes` وأردت أن تخبر المستخدم، فقارنها أولًا بـ `fileSize` من <code dir="ltr">getMedia(id)</code>، لأن هذا الخطأ بلا `code`.
- نوع الملف الوارد ومحتواه واسمه في `filename` كلها من اختيار المرسل. فلا تستعمل `filename` أبدًا مسارًا على خادمك.
- يذهب رمز الوصول مع كل تنزيل، ولذلك لا تتصل المكتبة إلا بـ `lookaside.fbsbx.com`، وهو مضيف الوسائط في وثائق Meta، وبمضيف `baseUrl` إذا حددته أنت. وترمي لأي ملف في مكان آخر، حتى على الـ Graph API نفسها، `ConfigurationError` يذكر اسم المضيف. فإن كنت تثق به فأضفه إلى `mediaHosts` في خيارات الـ `client`. ويجب أن يستعمل https.
- الرفع الذي يتجاوز الحجم الذي تسمح به Meta لنوعه يُرفض قبل أن يبدأ: 5 ميغابايت للصورة، و16 للصوت والفيديو، و100 لغيرها.
- ترجع <code dir="ltr">getMedia(id)</code> رابط الملف ونوعه وحجمه، وتحذفه <code dir="ltr">deleteMedia(id)</code>. وقد يحتاج ملف كبير على اتصال بطيء إلى أكثر من المهلة المعتادة، وهي 30 ثانية: مرّر <code dir="ltr">{ timeoutMs }</code> بعد الملف أو الرسالة. ومع ذلك تتخلى `fetch` التي في Node عن كل رفع يزيد على 5 دقائق. فإذا احتجت إلى أكثر فأعط الـ `client` دالة `fetch` بلا هذا الحد، مثل التي في حزمة undici على npm، وفي خيارها `dispatcher` القيمة <code dir="ltr">new Agent({ headersTimeout: 0, bodyTimeout: 0 })</code>. وفي TypeScript تحتاج إلى تحويل النوع: `fetch: ((url: string, init: object) => undiciFetch(url, { ...init, dispatcher })) as unknown as typeof fetch`.

## استقبال الـ webhooks

يجب أن يكون عنوان الـ webhook عامًا، وأن يستعمل HTTPS بشهادة صالحة غير موقّعة ذاتيًا (انظر [Create a webhook endpoint](https://developers.facebook.com/documentation/business-messaging/whatsapp/webhooks/create-webhook-endpoint) عند Meta). وتطلبه Meta بطريقتين:
- بـ GET للتحقق منه، كلما حفظت العنوان أو رمز التحقق؛
- بـ POST لكل حدث في حقول الـ webhook التي تشترك فيها. اشترك في `messages`: هو الذي يأتي بالرسائل الواردة وبحالات الرسائل التي ترسلها. وبدونه ينجح التحقق ثم لا يصل شيء. ولا يصل شيء أيضًا من رقم لم يشترك تطبيقك في حساب المراسلة الخاص به. على الـ Graph API يعرض <code dir="ltr">GET /&lt;Messaging account id&gt;/subscribed_apps</code> التطبيقات المشتركة، و`POST` إلى العنوان نفسه [يضيف تطبيقك](https://developers.facebook.com/documentation/business-messaging/whatsapp/solution-providers/manage-webhooks).

وهذه الدوال تقوم بالعمل:

- الدالة **<code dir="ltr">verifySubscription(query, verifyToken)</code>** تفحص `hub.mode` و`hub.verify_token` في زمن ثابت، وترجع `hub.challenge` لتجيب به.
- الدالة **<code dir="ltr">readRawBody(req, maxBytes?)</code>** تقرأ جسم الطلب في خادم `node:http`، كما في المثال أعلاه. وإذا زاد الجسم على 4 ميغابايت، أو على قيمة `maxBytes` التي تعطيها، رمت `WebhookVerificationError` ولم تقرأ الباقي. أجب عندها بالترويسة <code dir="ltr">Connection: close</code> كما في المثال، وإلا استطاع المرسل أن يبقي الاتصال مفتوحًا. أما مع أطر العمل فاستعمل طريقتها: انظر `body` أدناه.
- الدالة **<code dir="ltr">verifyWebhook({ body, headers }, appSecret)</code>** تفحص `X-Hub-Signature-256`، وهي <code dir="ltr">sha256=</code> يليها HMAC-SHA256 للجسم الخام، ومفتاحه هو المفتاح السري للتطبيق. وتفحصها **قبل** أن تحلّل أي شيء. والتوقيع الخاطئ أو الناقص يرمي `WebhookVerificationError`.
  - الدالة <code dir="ltr">verifySignature(rawBody, signatureHeader, appSecret)</code> تقوم بهذا الفحص وحده. والترويسة هي <code dir="ltr">req.headers['x-hub-signature-256']</code> في Node وExpress، أو <code dir="ltr">request.headers.get('x-hub-signature-256')</code> من طلب Fetch. ولا ترمي هذه الدالة خطأ إذا كان التوقيع خاطئًا، بل ترجع `true` أو `false`، وعليك أن ترفض الطلب إذا رجعت `false`.
  - القراءة وحدها في <code dir="ltr">parseWebhook(payload)</code>: ترجع الرسائل والحالات من جسم سبق أن تحققت منه. أعطها الكائن الذي ترجعه `JSON.parse`، لا الجسم الخام.
- يجب أن يكون `body` هو النص أو البايتات الخام، وقد يصل حجم الـ webhook إلى 3 ميغابايت. ومعظم أطر العمل تحلل الـ JSON قبل أن يصل إلى كودك، وترفض ما يزيد على 100 كيلوبايت أو 1 ميغابايت، ما لم تغيّر ذلك:
  - مع Express استعمل على هذا المسار <code dir="ltr">express.raw({ type: 'application/json', limit: '4mb' })</code> وليس <code dir="ltr">express.json()</code>، وعرّف المسار قبل أي <code dir="ltr">app.use(express.json())</code>.
  - مع NestJS أنشئ التطبيق بالخيار <code dir="ltr">{ rawBody: true }</code>، واستدعِ <code dir="ltr">app.useBodyParser('json', { limit: '4mb' })</code>، ومرّر `req.rawBody`.
  - مع Fastify استدعِ في الـ plugin الذي فيه هذا المسار <code dir="ltr">addContentTypeParser('application/json', { parseAs: 'buffer', bodyLimit: 4 * 1024 * 1024 }, (_req, body, done) => done(null, body))</code>.
  - مع AWS Lambda مرّر <code dir="ltr">Buffer.from(event.body ?? '', event.isBase64Encoded ? 'base64' : 'utf8')</code>.
- يقبل `headers` و`query` كائنات عادية مثل `req.headers` و`req.query` في Express، أو `Headers` و`URLSearchParams` من طلب Fetch.
- رمز التحقق الفارغ أو المفتاح السري الفارغ يرمي `ConfigurationError`. فلا ينجح الفحص افتراضيًا أبدًا.
- **الرسائل:** في `events.messages` اتحاد أنواع (union) على `type`، فيحصر TypeScript كل حالة:
  - نص `text`؛
  - صورة `image` أو فيديو `video` أو صوت `audio` أو مستند `document` أو ملصق `sticker`؛
  - موقع `location` أو جهات اتصال `contacts`؛
  - تفاعلية `interactive` (رد زر أو اختيار من قائمة، في `reply`)؛
  - زر `button` (رد سريع في قالب)؛
  - تفاعل بإيموجي `reaction` أو طلب شراء `order` أو رسالة نظام `system`؛
  - نوع `unsupported`، لما هو مجهول أو مشوّه. والكائن الخام في `raw`، والأسباب التي تذكرها Meta في `errors`. وهذا لا يرمي خطأ أبدًا.
- **من أين جاءت الرسالة:** يمكن أن يكون في أي منها أيضًا `replyTo` (معرّف الرسالة السابقة التي ردّ المستخدم عليها) و`groupId` و`forwarded` و`referral` (إعلان Click to WhatsApp، ومعه معرّف النقرة) و`referredProduct` (منتج من الكتالوج).
- **الحالات:** في `events.statuses` القيم `sent` و`delivered` و`read` و`played` (رسالة صوتية) و`failed`، أو أي نص آخر كما هو. ومع كل حالة `errors` و`conversation` و`pricing` عندما ترسلها Meta. ولا تأتي `pricing` إلا مع بعض حالات الرسالة. وتحاسب Meta على الرسالة التي قيمة `pricing.type` فيها `regular`، و[فقط إذا وصلت](https://developers.facebook.com/documentation/business-messaging/whatsapp/pricing). فلحساب تكلفة الرسائل احسب كل `id` من هذه مرة واحدة (وفي المجموعة مرة لكل مشارك)، وفقط بعد أن تأتي `delivered` أو `read`. وقد تصل الحالات متأخرة أو بغير ترتيب: احتفظ لكل رسالة بأبعدها تقدمًا، ولا تضع `sent` متأخرة مكان `failed`، وتوقّع `read` بلا `delivered`. ونادرًا ما تأتي لرسالة واحدة [`delivered` و`failed` معًا](https://developers.facebook.com/documentation/business-messaging/whatsapp/support#conflicting-message-delivery-status): معنى ذلك أنها وصلت إلى جهاز واحد على الأقل من أجهزة المستخدم. وفي `events.errors` الأخطاء التي على مستوى الـ webhook.
- **ما تُرك:** العناصر التي لا يمكن استعمالها، مثل عنصر بلا معرّف أو بتاريخ خاطئ، تُذكر في `events.skipped` بدل أن يتوقف التحليل.
- **التكرار:** قد يصل الـ webhook أكثر من مرة، وتعيد Meta المحاولة إلى 7 أيام. احذف المكرر من الرسائل بـ `id`، ومن الحالات بـ `id` مع `status`، ومعهما المشارك في الرسالة المرسلة إلى مجموعة (`participantUserId`، أو `participantId` إذا غاب). وقد تصل الرسائل أيضًا متأخرة أو بغير ترتيب: رتّب المحادثة بـ `timestamp`، واحتفظ لنافذة 24 ساعة بأحدث `timestamp` من الزبون. أجب بـ 200 بسرعة ثم اعمل بعدها. وقد توقف منصات الـ serverless كودك فور الإجابة: فضع العمل فيها في طابور قبل الإجابة، أو أنهِه قبلها، أو سلّمه إلى ما توفره المنصة لذلك، مثل `waitUntil` في Vercel.
- **حقول الـ webhook الأخرى:** لا يُحلَّل إلا الحقل `messages`. فإذا اشتركت في غيره، مثل `message_template_status_update` أو `user_preferences`، كانت النتائج فارغة: ارفض الطلب ما لم ترجع <code dir="ltr">verifySignature()</code> القيمة `true`، واقرأ الجسم بنفسك. وافعل مثل ذلك مع ما قد تضعه Meta بجانب الرسائل في هذا الحقل: `user_actions` (ما يفعله الناس برسالة تسويقية، مثل [النقرات](https://developers.facebook.com/documentation/business-messaging/whatsapp/marketing-messages/track-click-events) و[زيارات صفحة الوصول](https://developers.facebook.com/documentation/business-messaging/whatsapp/marketing-messages/track-landing-page-views)، ويحدده `action_type`) و`conversation_context` ([ملخص للمحادثة](https://developers.facebook.com/documentation/business-messaging/whatsapp/conversation-routing/conversation-context)).

## نافذة 24 ساعة والقوالب

لا تسمح Meta بالرسائل الحرة (غير القوالب) إلا خلال 24 ساعة من آخر رسالة أو مكالمة من الزبون إليك. وخارج هذه النافذة يجب أن ترسل قالبًا معتمدًا بـ [<code dir="ltr">sendTemplate()</code>](#إرسال-الرسائل). تُنشأ القوالب وتُعتمد في WhatsApp Manager عند Meta وليس بهذه المكتبة، لكن المكتبة تستطيع [قراءتها](#قراءة-قوالبك). انظر [وثائق الرسائل](https://developers.facebook.com/documentation/business-messaging/whatsapp/messages/send-messages#customer-service-windows) عند Meta.

تتقاضى Meta مقابلًا عن الرسائل داخل النافذة أيضًا. لكل رقم هاتف [1,000 رسالة مجانية في الشهر](https://developers.facebook.com/documentation/business-messaging/whatsapp/pricing#free-tier-of-monthly-service-messages)، ولا تُحسب فيها القوالب. وبعدها لا توصل Meta هذه الرسائل إلا إذا كانت في حساب المراسلة طريقة دفع، فأضفها قبل أن يكثر عمل البوت. أما القوالب فتحتاج إليها من أول قالب، إلا إذا أرسلتها من [رقم الاختبار](https://developers.facebook.com/documentation/business-messaging/whatsapp/about-the-platform#test-resources) الذي تعطيك إياه Meta: وأي مشكلة في الدفع تعطي رمز الخطأ `131042`.

تخبرك <code dir="ltr">isWithinServiceWindow(lastUserMessageAt, now?)</code> إن كانت النافذة ما زالت مفتوحة، وترجع <code dir="ltr">serviceWindowEndsAt(lastUserMessageAt)</code> وقت انتهائها (`Date`). وتأخذ الدالتان `Date` مثل `message.timestamp`، أو ميلي ثانية منذ 1970، أو نص ISO ينتهي بـ `Z` أو بفرق توقيت (وبدونه يُقرأ بتوقيت خادمك)، أو نص `timestamp` كما يأتي في الـ webhook (ثوانٍ منذ 1970). ولا تفرض المكتبة النافذة عند الإرسال. تبلّغ Meta عن رسالة خارجها برمز الخطأ `131047`، إما فورًا في `WhatsAppApiError` أو لاحقًا في حالة `failed` تصلك في الـ webhook.

### قراءة قوالبك

```ts
for await (const { name, language, status } of client.listTemplates({ messagingAccountId: '102290129340398' })) {
  console.log(name, language, status); // لا يُرسل إلا القالب المعتمد
}
```

- تمر `listTemplates` على كل الصفحات. ويحصرها `status` في القوالب ذات الحالة التي تحددها، مثل `APPROVED`. ولكل قالب أيضًا `category` و`correctCategory` (الفئة التي ترى Meta أنها الصحيحة للقالب، وهي `undefined` في معظم القوالب: فإذا وُجدت وكانت غير `category` فإن Meta [ستتخذ إجراءً](https://developers.facebook.com/documentation/business-messaging/whatsapp/templates/template-categorization#automatic-category-updates)، وغالبًا ما تحوّله إلى قالب تسويقي بسعر آخر) و`quality` و`rejectedReason` و`parameterFormat` و`components` (نص القالب، لا [القيم التي تعطيها لـ `sendTemplate`](#إرسال-الرسائل)). وتقرأ <code dir="ltr">getTemplate(id)</code> قالبًا واحدًا.
- القيمة `messagingAccountId` هي معرّف حساب المراسلة، وهو حساب WhatsApp Business السابق. ويظهر في قسم API Setup. وإذا لم تكتبه استُعمل الذي في خيارات الـ `client`.
- يحتاج رمز الوصول إلى صلاحية `whatsapp_business_management`، ويحتاج مستخدم النظام الذي ولّده إلى الوصول إلى حساب المراسلة. وبدونهما ترفض Meta الطلب، ويكون `code` في `WhatsAppApiError` هو `200`، وليس هذا حالة HTTP.
- تسمح Meta بـ 200 من هذه الطلبات في الساعة افتراضيًا، أو [5000](https://developers.facebook.com/documentation/business-messaging/whatsapp/about-the-platform#rate-limits) لحساب نشط له رقم هاتف مسجّل. وكل صفحة طلب واحد، فلا تسأل قبل كل رسالة.

## أرقام الهواتف والكلمات المفتاحية العربية

- ترجع <code dir="ltr">normalizePhone(input, { defaultCountryCode?, nationalNumberLength? })</code> رقم الهاتف نصًا ليس فيه إلا الخانات من 0 إلى 9، مع مفتاح الدولة وبلا علامة الجمع، وهي صيغة `wa_id`. وقد يختلف الاثنان مع ذلك (تذكر Meta البرازيل والمكسيك)، فخزّن `waId` الذي يأتي من الإرسال أو من الـ webhook إذا كنت تحتاج إلى التعرّف على الزبون لاحقًا. وتقبل المسافات والشرطات والنقاط والأقواس، والبادئة `+` أو `00`، وعلامة `+` بعد الرقم (كما تُكتب أحيانًا في النص العربي)، والأرقام العربية المشرقية والفارسية. ويجب أن تكون النتيجة من 8 إلى 15 خانة، وإلا رمت `MessageInputError`. ولذلك تُرفض أرقام قليلة في نيوي وتوكيلاو ليس فيها مع مفتاح الدولة إلا 7 خانات، فأرسل عندها إلى `message.userId`. ولا تُخمَّن الدولة أبدًا:
  - الرقم الوطني الذي يبدأ بـ `0` يحتاج إلى `defaultCountryCode`.
  - الرقم الوطني المكتوب بلا `0`، مثل `550123456`، يشبه رقمًا دوليًا. ولقبوله حدّد طول أرقامك الوطنية: <code dir="ltr">{ defaultCountryCode: '213', nationalNumberLength: 9 }</code>. وافعل ذلك أيضًا حيث لا تبدأ الأرقام الوطنية بـ `0` أبدًا (تونس وقطر والكويت والبحرين وعُمان وإسبانيا) أو حيث يُطلب قبلها `8` (روسيا وكازاخستان وبيلاروس وتركمانستان).
  - اذكر كل الأطوال الموجودة في أرقامك الوطنية: <code dir="ltr">[8, 9]</code> في الجزائر إذا كان فيها هواتف ثابتة، و<code dir="ltr">[10, 11]</code> في البرازيل. فالرقم الذي له طول آخر يُرفض إذا بدأ بـ `0`. وبذلك يكشف هذا الخيار أيضًا أخطاء مثل `0971501234567`، والمقصود `00971`. أما الرقم الوطني المكتوب بلا `0`، وله طول لم تذكره، فيُقرأ على أنه دولي، وينتج رقم خاطئ.
  - الصفر `0` الباقي بعد مفتاح الدولة، كما في <code dir="ltr">+213 0550123456</code>، يُحذف حيث لا يُطلب إلا داخل البلد، ويبقى حيث هو جزء من الرقم (الهواتف الثابتة في إيطاليا، وكوت ديفوار).
  - الرقم الذي ينتهي بـ <code dir="ltr">.0</code>، مثل `966501234567.0`، يُرفض. فقد حفظه جدول بيانات على أنه عدد، وهذا يُضيع أيضًا `0` أو `+` من أوله، فاقرأ هذا العمود على أنه نص.
- تحذف <code dir="ltr">normalizeArabic(text)</code> التشكيل والتطويل، وتوحّد أشكال الألف والياء والتاء المربوطة، والحروف التي تكتبها لوحات المفاتيح الفارسية والأردية والكردية مكان «ي» و«ك» و«ه» (مثل «ی» و«ک» و«ہ»)، وتحوّل الأرقام العربية المشرقية والفارسية إلى 0-9، والحروف اللاتينية إلى حروف صغيرة، وعلامات الترقيم والإيموجي إلى مسافات. وتبقى الهمزة على السطر «ء» كما هي، لأن حذفها قد يحوّل الكلمة إلى كلمة أخرى، فاكتب الشكلين معًا لكلمة مفتاحية مثل "دواء" و"دوا". وتبقى أيضًا علامات الحروف اللاتينية، فاكتب "arrêt" و"arret" معًا.
- الدالتان <code dir="ltr">matchKeywords(text, rules)</code> و<code dir="ltr">createKeywordRouter(rules)</code> توحّدان الطرفين وترجعان أول قاعدة تطابق. والقاعدة تطابق كلمات كاملة افتراضيًا، فلا تطابق الكلمة المفتاحية أبدًا داخل كلمة أخرى. ويوجد أيضًا <code dir="ltr">match: 'exact'</code> و<code dir="ltr">'prefix'</code>. ولا يُخفي الكلمةَ المفتاحية حرف عربي مكرر ثلاث مرات أو أكثر للتأكيد: "السعررر" تطابق "السعر". ولا يُخفيها رقم ملتصق بكلمة عربية: "مقاس42" تطابق "مقاس" و"مقاس 42". وتُقرأ كل الحروف المكررة في الرسالة حرفًا واحدًا، أو كلها حرفين، فلا تطابق "مممتاااز" الكلمة "ممتاز". ولا تأتي المكتبة بأي قوائم كلمات.
- تُكتب بعض الحروف العربية ملتصقة بالكلمة التالية، فلا تطابق "السعر" و"بالسعر" الكلمة المفتاحية "سعر". ضع `attachedLetters: true` في القاعدة لتطابقها أيضًا إذا سبقها «و» أو «ف» أو «ب» أو «ل» أو «ال». ولا يميّز هذا الخيار الحرف الملتصق من أول حرف في كلمة أخرى: "كرة" تطابق أيضًا "بكرة" (غدًا). فلا تستعمله إلا مع كلمة لا تصير كلمة أخرى بهذه الطريقة، واكتب الأشكال التي تريدها بنفسك في غيرها.
- لا تضع `attachedLetters` مع كلمة السؤال "كم"، واكتب معها "وكم": فهما كلمتان كاملتان لا توجدان في التحية "مرحبا بكم". أما الكلمة المفتاحية "بكم" فموجودة فيها. وأول قاعدة تطابق هي التي تُختار، فضع قاعدة فيها هذه التحيات، "مرحبا بكم" و"أهلا بكم"، قبل قاعدة الكلمة "بكم" وبعد قواعد السعر الأخرى. وعلامة الترقيم تُحسب مسافة، فيذهب عندها سؤال مثل "مرحبا، بكم القميص؟" إلى التحية. ومع <code dir="ltr">match: 'exact'</code> في قاعدة التحية لا تذهب إليها إلا رسالة ليس فيها شيء آخر. واكتب "وبكم" أيضًا مع "بكم". وتبقى عبارات مثل "اتصل بكم" تطابقها. ومع <code dir="ltr">match: 'prefix'</code> لا تطابقها، لكن لا يُعثر عندها إلا على الأسئلة التي تبدأ بهذه الكلمة.

## الأخطاء

<div dir="rtl">

| الخطأ | متى |
| --- | --- |
| `MessageInputError` | ما أعطيته لإحدى الدوال غير صالح: رسالة تخالف حدًا موثقًا، أو رقم هاتف، أو معرّف، أو تاريخ، أو `maxBytes` عند تحميل ملف، أو `pageSize`. وفي `issues` كل المشاكل. ولم يُرسل شيء. |
| `ConfigurationError` | إعداد ناقص أو مشوّه: خيار من خيارات الـ `client`، أو `timeoutMs`، أو مفتاح سري، أو رمز تحقق، أو `maxBytes` في `readRawBody`، أو `defaultCountryCode`، أو قواعد كلمات لا يمكن أن تعمل. وأيضًا عندما يكون ملف الوسائط على مضيف لا تسمح به. |
| `WhatsAppApiError` | أجابت Graph API بخطأ، أو لم يصل جواب كامل، أو كان الملف أكبر من `maxBytes`. وفي `status` حالة HTTP، أو `0` بعد خطأ في الشبكة أو انتهاء المهلة. ابنِ معالجتك على `code` و`details` كما تنصح Meta في [قائمة الرموز](https://developers.facebook.com/documentation/business-messaging/whatsapp/support/error-codes). ويطلب دعم Meta قيمة `fbtraceId`، وفي `body` الجواب نفسه. |
| `WebhookVerificationError` | التوقيع أو رمز التحقق ناقص أو خاطئ، أو الجسم فارغ أو أكبر من الحد، أو المحتوى ليس من webhook لـ WhatsApp. |

</div>

كلها ترث `WaseelError`. ولا ترجع المكتبة نتيجة مزيفة أبدًا: إذا نقص شيء رمت خطأ.

التقط هذه الأخطاء في مسارات خادمك. فإذا أفلت خطأ أجاب Express بقيمة `status` التي فيه، فيبدو الأمر عند انتهاء صلاحية رمز الوصول (401) كأن على مستخدمك أنت أن يسجّل الدخول من جديد. وقد تُهمل أداة لتتبع الأخطاء مثل Sentry كل خطأ قيمة `status` فيه أقل من 500.

الرمز `190` يعني أن صلاحية رمز الوصول انتهت أو أنه غير صالح. ويفشل عندها كل طلب إلى أن تنشئ `client` جديدًا برمز وصول جديد.

إذا لم يكن في خطأ الإرسال `code` فقد تكون الرسالة أُرسلت رغم ذلك: انقطع الاتصال أو انتهت المهلة (`status` هي 0)، أو فشل خادم في الطريق (مثل 502)، أو لم يكن في الجواب معرّف الرسالة (200). وإذا أرسلتها مرة أخرى فقد يستلمها الزبون مرتين. وإذا كنت قد وضعت لها `callbackData` فالحالة التي تعيده لاحقًا تبيّن أن Meta قبلتها. وإذا كانت هذه الحالة `failed` ولم تأتِ `delivered` ولا `read` فالرسالة لم تصل.

نجاح الإرسال يعني أن Meta قبلت الرسالة، لا أنها وصلت. فقد تفشل لاحقًا: ترسل Meta عندها webhook بالحالة `failed`، وفي `id` منها قيمة `messageId` التي رجعت من الإرسال، وفي `errors` السبب، بالرموز نفسها. راقب `events.statuses` من أجل ذلك. وانظر إلى الرمز قبل أن تعيد إرسال رسالة كهذه: مع `131050` مثلًا يكون الزبون قد أوقف رسائلك التسويقية.

الرسالة التي لم تستطع Meta توصيلها في وقتها [قد لا تأتي عنها أي حالة](https://developers.facebook.com/documentation/business-messaging/whatsapp/messages/send-messages#message-time-to-live-ttl): تحذفها Meta بعد 30 يومًا افتراضيًا، أو بعد 10 دقائق إذا كانت من قالب مصادقة (30 يومًا إذا أُنشئ القالب قبل 23 أكتوبر 2024)، إلا إذا كان للقالب [مدة خاصة به](https://developers.facebook.com/documentation/business-messaging/whatsapp/templates/time-to-live). وقد تصل متأخرة قبل أن تنتهي هذه المدة، مثل تذكير يصل بعد الموعد. فإذا انتهت المدة ولم تصلك `delivered` ولا `read` فاعتبر الرسالة ضائعة. وتذكر Meta [أسبابًا أخرى](https://developers.facebook.com/documentation/business-messaging/whatsapp/support#message-not-delivered) قد تُبقي الرسالة عند الحالة `sent`، وغالبًا لا تخبرك أيها السبب، مثل زبون حظر رقمك أو بلد تستثنيه Meta. أما التفاعل فمختلف: [لا ترسل Meta عنه](https://developers.facebook.com/documentation/business-messaging/whatsapp/messages/reaction-messages) إلا الحالة `sent`، ولا ترسل `delivered` ولا `read` أبدًا.

## الأمان

- فحص الـ webhook يفشل بأمان: المفتاح السري أو رمز التحقق الفارغ يرمي `ConfigurationError`، والتوقيع الناقص أو المشوّه أو الخاطئ يُرفض.
- تحقق من التوقيع على الجسم الخام، ثم حلّل الجسم نفسه. ولا تحلّله ثم تعد كتابته قبل ذلك أبدًا.
- لا يُرسل رمز الوصول إلا إلى مضيف Graph API، أو `baseUrl` الذي تحدده. وعندما [تنزّل ملفًا](#الملفات) يُرسل أيضًا إلى مضيف الوسائط عند Meta وإلى ما تضيفه أنت إلى `mediaHosts`. ولا تُتبع إعادات التوجيه. لا تكتب الرمز في السجلات أبدًا، ولا تكتب `WhatsAppApiError.body` فيها دون نظر، فقد يحتوي على أرقام هواتف. وقد يحمل معرّف الرسالة أيضًا رقم الزبون بترميز base64، فاحفظ السجلات التي فيها معرّفات بعيدًا عن الناس.
- قد يصل الـ webhook أكثر من مرة. احذف المكرر قبل أن تتصرف (انظر [استقبال الـ webhooks](#استقبال-الـ-webhooks)).
- احفظ رمز الوصول والمفتاح السري على خادمك. وللإبلاغ عن ثغرة انظر [SECURITY.md](SECURITY.md).

## الحدود

- لم تُجرَّب المكتبة بعد على حساب WhatsApp Business حقيقي. تتبع الطلبات وفحوص الـ webhook وثائق Meta العامة، وتستعمل الاختبارات أجوبة وهمية ومحتويات على شكل الأمثلة الموثقة. فتوقّع اختلافات إلى أن يشغّلها أحد على حساب حقيقي، ونرجو الإبلاغ عنها.
- لا إرسال إلى المجموعات، ولا إنشاء قوالب أو تعديلها، ولا Flows، ولا رسائل كتالوج أو تجارة.
- القوالب التسويقية، مثل العروض والقسائم، لها هنا تاريخ نهاية. فالمكتبة تستعمل Cloud API، و[توقف Meta الرسائل التسويقية فيها](https://developers.facebook.com/documentation/business-messaging/whatsapp/marketing-messages/overview) يوم 13 أكتوبر 2027. وحساب المراسلة الذي يُنشأ يوم 13 أبريل 2027 أو بعده لا يستطيع إرسالها منها أصلًا. وبعد هذين الموعدين يحتاج إرسالها إلى Marketing Messages API من Meta، ولا تدعمها هذه المكتبة. ولا يشمل هذا قوالب الخدمة (utility) والمصادقة (authentication) ولا بقية الرسائل.
- إصدار Graph API قيمة افتراضية يمكنك تغييرها. وتوقف Meta الإصدارات القديمة مع الوقت.
- قد يأتي تحديث للمكتبة بإصدار افتراضي أحدث من Graph API، وبأنواع رسائل وحقول جديدة. ضع `apiVersion` لتبقى على إصدار واحد، واترك فرع `default` في كل `switch` على `message.type`. والرسالة التي نوعها اليوم `unsupported` قد يصير لها نوع خاص بها لاحقًا، فإذا كنت تعالجها بنفسك فتعرّف عليها من `message.raw`، الذي يبقى كما أرسلته Meta، قبل أن تنظر إلى `message.type`.
- ليست على npm بعد.

## المساهمة

انظر [CONTRIBUTING.md](CONTRIBUTING.md).

## الرخصة

رخصة MIT. انظر [LICENSE](LICENSE).
