import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import * as api from '../src/index.js';
// The compiler checks that these are exported: they come from modules whose other names are internal.
import type {
  Bytes,
  DownloadMediaOptions,
  DownloadedMedia,
  FetchOptions,
  HeadersSource,
  ListTemplatesOptions,
  MediaInfo,
  MediaSource,
  MediaTransferOptions,
  OutgoingContact,
  OutgoingContactAddress,
  OutgoingContactPhone,
  RawBody,
  TemplateInfo,
  TemplateStatus,
  UploadMediaInput,
  UploadedMedia,
  ValueReader
} from '../src/index.js';

test('the package exports every public name, and nothing internal', () => {
  assert.deepEqual(Object.keys(api).sort(), [
    'ConfigurationError',
    'DEFAULT_GRAPH_API_VERSION',
    'DEFAULT_GRAPH_BASE_URL',
    'MESSAGE_LIMITS',
    'MessageInputError',
    'SERVICE_WINDOW_MS',
    'WaseelError',
    'WebhookVerificationError',
    'WhatsAppApiError',
    'WhatsAppClient',
    'createKeywordRouter',
    'getHeader',
    'isWithinServiceWindow',
    'matchKeywords',
    'normalizeArabic',
    'normalizePhone',
    'parseWebhook',
    'readRawBody',
    'safeEqual',
    'serviceWindowEndsAt',
    'verifySignature',
    'verifySubscription',
    'verifyWebhook'
  ]);
});

test('a CommonJS project finds the package too', () => {
  // TypeScript accepts the import there, and Node can load an ES module with require() since 20.19 and 22.12.
  let found: string;
  try {
    found = createRequire(import.meta.url).resolve('waseel');
  } catch (err) {
    // Not built yet. Without a "default" in the exports map the code is ERR_PACKAGE_PATH_NOT_EXPORTED.
    assert.equal((err as NodeJS.ErrnoException).code, 'MODULE_NOT_FOUND');
    found = (err as Error).message;
  }
  assert.match(found, /[\\/]dist[\\/]index\.js/);
});
