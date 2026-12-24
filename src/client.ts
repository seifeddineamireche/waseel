import {
  asRecord,
  checkMisplacedOptions,
  checkNotRepeated,
  checkOptionalText,
  checkRequiredText,
  checkSetting,
  entriesOf,
  fieldsOf,
  inputOf,
  isBlank,
  optionsOf,
  requiredEntriesOf
} from './checks.js';
import { contactCard } from './contacts.js';
import type { OutgoingContact } from './contacts.js';
import { ConfigurationError, MessageInputError, WhatsAppApiError } from './errors.js';
import { graphError, joinUrl, requestBytes, requestJson, resolveFetchOptions } from './http.js';
import type { FetchOptions, JsonRequest, JsonResponse, ResolvedFetchOptions } from './http.js';
import { DEFAULT_MAX_DOWNLOAD_BYTES, checkMediaId, checkMediaUrl, checkUploadInput, isMediaId, mediaOrigins, uploadBody } from './media.js';
import type {
  DownloadMediaOptions,
  DownloadedMedia,
  MediaInfo,
  MediaSource,
  MediaTransferOptions,
  UploadMediaInput,
  UploadedMedia
} from './media.js';
import { normalizePhone } from './phone.js';
import { TEMPLATE_FIELDS, templateInfo } from './templates.js';
import type { ListTemplatesOptions, TemplateInfo } from './templates.js';

/**
 * Graph API version used when `apiVersion` is not given. Taken from Meta's changelog, which lists
 * v27.0 as the current version (introduced 2026-11-04):
 * https://developers.facebook.com/documentation/development/graph-api/changelog
 * An update of this library can change it. Set the `apiVersion` option to stay on one version.
 */
export const DEFAULT_GRAPH_API_VERSION = 'v27.0';

export const DEFAULT_GRAPH_BASE_URL = 'https://graph.facebook.com';

/**
 * Limits taken from Meta's documentation. Lengths are counted in UTF-16 code units, the strict
 * reading (the docs say "characters" without defining the unit).
 */
export const MESSAGE_LIMITS = {
  /** Text message body. https://developers.facebook.com/documentation/business-messaging/whatsapp/messages/text-messages */
  textBody: 4096,
  /** Reply-buttons message: body, button count, ids, titles, footer.
   *  https://developers.facebook.com/documentation/business-messaging/whatsapp/messages/interactive-reply-buttons-messages */
  buttonsBody: 1024,
  buttonsMax: 3,
  buttonId: 256,
  buttonTitle: 20,
  /** Footer text, for reply buttons, URL buttons and lists (their pages all say 60). */
  footer: 60,
  /** List message limits.
   *  https://developers.facebook.com/documentation/business-messaging/whatsapp/messages/interactive-list-messages */
  listBody: 4096,
  listHeaderText: 60,
  listButtonText: 20,
  listSectionsMax: 10,
  /** In all the sections together. */
  listRowsMax: 10,
  listSectionTitle: 24,
  listRowTitle: 24,
  listRowDescription: 72,
  listRowId: 200,
  /** Message with a URL button.
   *  https://developers.facebook.com/documentation/business-messaging/whatsapp/messages/interactive-cta-url-messages */
  urlButtonBody: 1024,
  urlButtonText: 20,
  urlButtonHeaderText: 60,
  /** Location request. https://developers.facebook.com/documentation/business-messaging/whatsapp/messages/location-request-messages */
  locationRequestBody: 1024,
  /** callbackData. https://developers.facebook.com/documentation/business-messaging/whatsapp/changelog (January 26, 2024) */
  callbackData: 512,
  /** Contact cards in one message. https://developers.facebook.com/documentation/business-messaging/whatsapp/messages/contacts-messages */
  contactsMax: 257,
  /** Caption of image, video and document messages.
   *  https://developers.facebook.com/documentation/business-messaging/whatsapp/messages/image-messages
   *  https://developers.facebook.com/documentation/business-messaging/whatsapp/messages/video-messages
   *  https://developers.facebook.com/documentation/business-messaging/whatsapp/messages/document-messages */
  caption: 1024,
  /** Template name. https://developers.facebook.com/documentation/business-messaging/whatsapp/templates/template-management */
  templateName: 512
} as const;

export interface WhatsAppClientOptions extends FetchOptions {
  /**
   * Access token of a system user or a temporary token from the Meta App dashboard. Never logged by this library.
   * When it has expired, every request fails with `code` 190 until you create a new client with a new token.
   */
  accessToken: string;
  /** Id of the sending WhatsApp Business phone number (not the phone number itself). */
  phoneNumberId: string;
  /** Graph API version such as `v27.0`. Default: DEFAULT_GRAPH_API_VERSION. */
  apiVersion?: string | undefined;
  /** Default `https://graph.facebook.com`. It may have a path, but no query, fragment or credentials. */
  baseUrl?: string | undefined;
  /**
   * Id of the Messaging account that pays for the messages, sent as `messaging_account_id`. Set it when
   * your token reaches more than one Messaging account of the phone number: without it Meta may bill
   * another account or refuse the message. Leave it out when the token reaches only one.
   * https://developers.facebook.com/documentation/business-messaging/whatsapp/account-model-evolution/messaging
   */
  messagingAccountId?: string | undefined;
  /**
   * More hosts that may get the access token when downloadMedia fetches a file, such as
   * `media.example.com`, over https only. The host that Meta's pages show, lookaside.fbsbx.com, and the one
   * of a `baseUrl` that you set need no entry. A file anywhere else is refused, even on the Graph API itself.
   */
  mediaHosts?: readonly string[] | undefined;
  /**
   * How many times to send a message again when Meta refuses it because it came too fast, with code
   * 130429 (the throughput of your number) or 131056 (too many messages to one user). From 0 to 5,
   * default 0. The waits follow Meta's advice: 1 to 2 seconds, then 4 to 8, 16 to 32 and so on. Nothing
   * else is sent again: after a timeout or a server error, the customer could get the message twice.
   *
   * With 5, the promise of a send can stay pending for 11 and a half minutes, plus the requests. So
   * answer a webhook before you send, and do not make other customers wait for that send. A message that
   * waits is only in memory, and one that you send later can arrive before it. This goes for markAsRead too.
   * https://developers.facebook.com/documentation/business-messaging/whatsapp/about-the-platform#rate-limits
   */
  maxRetries?: number | undefined;
}

/**
 * Meta accepted the message. That does not mean it was delivered: delivery, or a failure with its
 * reason, arrives later in a webhook, as a status with this message id. A message that could not be delivered
 * in time (30 days, or 10 minutes for an authentication template created since October 23, 2024, unless the template
 * has a time of its own) is dropped, perhaps without a status:
 * https://developers.facebook.com/documentation/business-messaging/whatsapp/messages/send-messages#message-time-to-live-ttl
 */
export interface SendResult {
  /** The message id (`wamid...`) from `messages[0].id`. */
  messageId: string;
  /**
   * The recipient's WhatsApp id from `contacts[0].wa_id`, when the response has one. It can differ from
   * the number you gave. Meta leaves it out when you sent to a user id.
   */
  waId: string | undefined;
  /** The user id from `contacts[0].user_id`, only there when you sent to one. */
  userId?: string | undefined;
  /**
   * `messages[0].message_status`, only there for some templates. `accepted`: being processed.
   * `held_for_quality_assessment`: held back while Meta collects feedback on a new template or on a large
   * campaign, then sent, or dropped with a `failed` status (code 132015, or 135000 for a campaign).
   * `paused`: the delivery is paused.
   * https://developers.facebook.com/documentation/business-messaging/whatsapp/templates/template-pacing
   * https://developers.facebook.com/documentation/business-messaging/whatsapp/templates/portfolio-pacing
   */
  messageStatus?: 'accepted' | 'held_for_quality_assessment' | 'paused' | (string & {}) | undefined;
  /** The parsed response body. */
  raw: unknown;
}

export interface ReplyOption {
  /** Id (`wamid...`) of a received message to reply to (sent as `context.message_id`). */
  replyTo?: string | undefined;
}

/**
 * What every message can have, except a reaction. An incoming message has `replyTo` and `identityKeyHash` too, for the
 * chat it came from: to send its content on to somebody else, give the fields one by one, and not the message itself.
 */
export interface SendOptions extends ReplyOption {
  /**
   * A text of yours, such as an order number: at most 512 characters. Every status of the message brings
   * it back as `callbackData` (sent as `biz_opaque_callback_data`). If you store statuses under it, use a new
   * one for each message, also when you send one again.
   * https://developers.facebook.com/documentation/business-messaging/whatsapp/webhooks/reference/messages/status
   */
  callbackData?: string | undefined;
  /**
   * The `identityKeyHash` that you stored when you were sure who the user is. It needs the identity change check
   * for your number. If the user has changed identity since, Meta does not deliver the message, and a `failed`
   * status brings the error code `137000`. Then find out in another way than WhatsApp who has the number now, send
   * again without this, and store the new one that the status brings. Sent as `recipient_identity_key_hash`.
   * https://developers.facebook.com/documentation/business-messaging/whatsapp/business-phone-numbers/phone-numbers#identity-change-check
   */
  identityKeyHash?: string | undefined;
}

export interface SendTextOptions extends SendOptions {
  /** Ask WhatsApp to render a preview of the first URL (it must start with http:// or https://). */
  previewUrl?: boolean | undefined;
}

/** Media by uploaded id (recommended by Meta) or by public link. Exactly one of them. */
export type TemplateMediaRef = { id: string; link?: undefined } | { link: string; id?: undefined };

/**
 * A value for a variable of the template. Meta's page about each kind of template shows the ones it
 * needs. They are listed in the menu of
 * https://developers.facebook.com/documentation/business-messaging/whatsapp/templates/overview :
 * - `text`, `image`, `currency` and `date_time`: template-media. `parameter_name` is for templates
 *   with named variables.
 * - `payload`: what the tap on a quick reply button brings back. marketing-templates/media-card-carousel-templates,
 *   and for other templates https://developers.facebook.com/documentation/business-messaging/whatsapp/reference/whatsapp-business-phone-number/message-api
 * - `coupon_code`: marketing-templates/coupon-templates (at most 20 characters, or 15 in a limited-time offer)
 * - `limited_time_offer`: marketing-templates/limited-time-offer-templates. The time is a UNIX
 *   timestamp in milliseconds, such as Date.now() + 86_400_000.
 */
export type TemplateParameter =
  | { type: 'text'; text: string; parameter_name?: string | undefined }
  | {
      type: 'currency';
      /** `amount_1000` is the amount multiplied by 1000: 100990 for $100.99. */
      currency: { fallback_value: string; code: string; amount_1000: number };
      parameter_name?: string | undefined;
    }
  | { type: 'date_time'; date_time: { fallback_value: string }; parameter_name?: string | undefined }
  | { type: 'image'; image: TemplateMediaRef }
  | { type: 'video'; video: TemplateMediaRef }
  | { type: 'document'; document: TemplateMediaRef & { filename?: string | undefined } }
  | { type: 'location'; location: { latitude: string; longitude: string; name?: string | undefined; address?: string | undefined } }
  | { type: 'payload'; payload: string }
  | { type: 'coupon_code'; coupon_code: string }
  | { type: 'limited_time_offer'; limited_time_offer: { expiration_time_ms: number } }
  | { type: 'ttl_minutes'; /** For a `voice_call` button: how long the button works. */ ttl_minutes: number }
  | { type: 'product'; product: { product_retailer_id: string; catalog_id: string } }
  | { type: 'group_id'; group_id: string }
  | { type: 'order_status'; order_status: Record<string, unknown> }
  | { type: 'tap_target_configuration'; tap_target_configuration: { url: string; title: string }[] }
  | {
      type: 'action';
      /** For the buttons that take an object, such as `flow` or `booking_status`. Meta's page of the button shows its fields. */
      action: Record<string, unknown>;
    };

/** A part of the template that has variables, or a quick reply button with its payload. Leave out a header or a body without variables. */
export type TemplateComponent =
  | {
      type: 'button';
      /** A one-time password goes in the `body` and again in a `url` button, as Meta's authentication templates show. */
      sub_type:
        | 'quick_reply'
        | 'url'
        | 'copy_code'
        | 'flow'
        | 'CATALOG'
        | 'mpm'
        | 'booking_status'
        | 'order_details'
        | 'payment_request';
      /** Position of the button, from 0. Meta's pages show both 0 and "0". */
      index: string | number;
      parameters: TemplateParameter[];
    }
  | { type: 'button'; sub_type: 'voice_call'; index?: string | number | undefined; parameters: TemplateParameter[] }
  // Last, because TypeScript explains a mistake with the last member that has the same fields.
  | {
      type: 'header' | 'body' | 'limited_time_offer' | 'order_status' | 'tap_target_configuration';
      parameters: TemplateParameter[];
    };

/**
 * The cards of a carousel template, next to its `body` component.
 * https://developers.facebook.com/documentation/business-messaging/whatsapp/templates/marketing-templates/media-card-carousel-templates
 */
export interface TemplateCarousel {
  type: 'carousel';
  cards: { /** Position of the card, from 0. */ card_index: number; components: TemplateComponent[] }[];
}

/** What to send, and nothing about how: `replyTo` and the other options go in the third argument of sendTemplate. */
export interface TemplateMessage {
  /** Name of an approved template. */
  name: string;
  /** Language code such as `ar` or `en_US`, or `{ code, policy }`. */
  language: string | { code: string; policy?: 'deterministic' | undefined };
  /** The values of the variables. When you keep them in a variable, give it the type `TemplateComponent[]`. */
  components?: (TemplateComponent | TemplateCarousel)[] | undefined;
}

export type HeaderMediaType = 'image' | 'video' | 'document';

/** Media above the text of a message, by uploaded id (recommended by Meta) or by public link. Exactly one of them. */
export type MediaHeader = { type: HeaderMediaType } & TemplateMediaRef;

export interface ReplyButton {
  id: string;
  title: string;
}

export interface SendButtonsInput extends SendOptions {
  body: string;
  buttons: ReplyButton[];
  /** Text, or an image, a video or a document. */
  header?: string | MediaHeader | undefined;
  footer?: string | undefined;
}

export interface SendUrlButtonInput extends SendOptions {
  body: string;
  /** Label of the button. */
  buttonText: string;
  /** Address that the button opens in the browser. It must start with http:// or https://. */
  url: string;
  /** Text, or an image, a video or a document by public link: Meta's page shows no media id here. */
  header?: string | { type: HeaderMediaType; link: string } | undefined;
  footer?: string | undefined;
}

export interface SendLocationRequestInput extends SendOptions {
  body: string;
}

export interface SendContactRequestInput extends SendOptions {
  body: string;
}

export interface SendContactsInput extends SendOptions {
  /** Up to 257 cards. Meta recommends fewer. */
  contacts: OutgoingContact[];
}

export interface ListRow {
  id: string;
  title: string;
  description?: string | undefined;
}

export interface ListSection {
  title?: string | undefined;
  rows: ListRow[];
}

export interface SendListInput extends SendOptions {
  body: string;
  /** Label of the button that opens the list. */
  buttonText: string;
  sections: ListSection[];
  /** Text header. */
  header?: string | undefined;
  footer?: string | undefined;
}

export type OutgoingMediaType = 'image' | 'video' | 'audio' | 'document' | 'sticker';

export interface SendMediaInput extends SendOptions {
  type: OutgoingMediaType;
  /** Id of uploaded media. Meta recommends it over `link`. Give exactly one of `id` and `link`. */
  id?: string | undefined;
  /**
   * Public URL of the media. Meta keeps a copy for 10 minutes, so a file that changes needs a new URL.
   * https://developers.facebook.com/documentation/business-messaging/whatsapp/messages/send-messages
   */
  link?: string | undefined;
  /** Allowed for image, video and document only. */
  caption?: string | undefined;
  /** Allowed for document only. Include the extension. */
  filename?: string | undefined;
  /** Audio only: send as a voice message (`audio.voice`). The file must be Ogg with the OPUS codec. https://developers.facebook.com/documentation/business-messaging/whatsapp/messages/audio-messages */
  voice?: boolean | undefined;
}

export interface SendLocationInput extends SendOptions {
  latitude: number;
  longitude: number;
  name?: string | undefined;
  address?: string | undefined;
}

export interface MarkAsReadOptions {
  /**
   * Also show the typing indicator. It stays until you send a reply or 25 seconds pass.
   * https://developers.facebook.com/documentation/business-messaging/whatsapp/typing-indicators
   */
  typingIndicator?: boolean | undefined;
}

const API_VERSION_PATTERN = /^v\d+\.\d+$/;
/**
 * A business-scoped user id, such as `US.13491208655302741918`: two-letter country code, period, up to 128
 * letters and digits. A parent id has `ENT.` in the middle.
 * https://developers.facebook.com/documentation/business-messaging/whatsapp/business-scoped-user-ids
 */
const USER_ID_PATTERN = /^[A-Z]{2}\.(?:ENT\.)?[A-Za-z0-9]{1,128}$/;
/** They wait at least 341 seconds. The largest burst to one user, 45 messages, costs 270. */
const MAX_RETRIES = 5;
/** From the page named at MESSAGE_LIMITS.templateName. */
const TEMPLATE_NAME_PATTERN = /^[a-z0-9_]+$/;

function isWebAddress(text: string): boolean {
  return /^https?:\/\//i.test(text) && URL.canParse(text);
}

/** Meta fetches the file: "URL of the media asset hosted on your public server", as its image page says. */
function checkMediaLink(issues: string[], label: string, link: string): void {
  if (!isWebAddress(link.trim())) issues.push(`${label}link must be a web address that starts with http:// or https://`);
}

/** Here and above, `label` comes before the names of the fields, for media that is a part of the message. */
function checkMediaRef(issues: string[], label: string, { id, link }: { id?: unknown; link?: unknown }): void {
  if ((id === undefined) === (link === undefined)) issues.push(`${label}give exactly one of id and link`);
  if (id !== undefined && isBlank(id)) issues.push(`${label}id must be a non-empty string`);
  else if (id !== undefined && !isMediaId(id)) issues.push(`${label}id must be the id of the media (letters, digits, - and _ only): for an incoming message its mediaId, not its id`);
  if (link !== undefined && isBlank(link)) issues.push(`${label}link must be a non-empty string`);
  else if (link !== undefined) checkMediaLink(issues, label, link as string);
}

/**
 * Checks media in a header, and gives the header in the form of Meta's request. A text header is checked by
 * the caller, because its limit differs.
 */
function headerObject(issues: string[], header: string | MediaHeader | undefined, linkOnly = false): Record<string, unknown> | undefined {
  if (header === undefined) return undefined;
  if (typeof header === 'string') return { type: 'text', text: header };
  const { type, id, link } = asRecord(header) ?? {};
  if (type !== 'image' && type !== 'video' && type !== 'document') {
    issues.push('header must be a text, or media with the type image, video or document');
    return undefined;
  }
  if (!linkOnly) checkMediaRef(issues, 'header: ', { id, link });
  else if (id !== undefined || isBlank(link)) issues.push('header: give a link, and no id');
  else checkMediaLink(issues, 'header: ', link as string);
  return { type, [type]: { id, link } };
}

/** Decimal degrees without an exponent: String(5e-7) is "5e-7". */
function decimalDegrees(value: number): string {
  const text = String(value);
  if (!text.includes('e')) return text;
  const decimals = value.toFixed(15).replace(/\.?0+$/, '');
  return decimals === '-0' ? '0' : decimals;
}

/** The field of a request that names the user: one of the two, never both. */
type Recipient = { to: string } | { recipient: string };

function checkSendOptions(issues: string[], { replyTo, callbackData, identityKeyHash }: SendOptions): void {
  if (replyTo !== undefined && isBlank(replyTo)) issues.push('replyTo must be a non-empty message id');
  checkOptionalText(issues, 'callbackData', callbackData, MESSAGE_LIMITS.callbackData);
  checkOptionalText(issues, 'identityKeyHash', identityKeyHash);
}

/** An id that becomes part of a URL path, without the spaces or the line break around it. */
function digitsOnly(issues: string[], label: string, value: unknown): string {
  const id = typeof value === 'string' ? value.trim() : '';
  if (!/^\d+$/.test(id)) issues.push(`${label} must be a string of digits`);
  return id;
}

/** The errors do not repeat the URL, because it may hold a password. */
function checkBaseUrl(value: unknown): string {
  const text = typeof value === 'string' ? value.trim() : '';
  if (!/^https?:\/\//i.test(text)) throw new ConfigurationError('baseUrl must start with http:// or https://');
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    throw new ConfigurationError('baseUrl is not a valid URL');
  }
  if (url.username !== '' || url.password !== '') {
    throw new ConfigurationError('baseUrl must not contain a user name or password');
  }
  // The API path is added at the end, so it would become part of a query or fragment.
  if (/[?#]/.test(text)) throw new ConfigurationError('baseUrl must not contain a query or fragment');
  // Other hosts can have such a path of their own.
  if (url.hostname === 'graph.facebook.com' && /^\/+v\d/i.test(url.pathname)) {
    throw new ConfigurationError('baseUrl must not contain the version: give it as apiVersion');
  }
  return text;
}

function fail(issues: string[]): void {
  if (issues.length > 0) throw new MessageInputError(issues);
}

/**
 * Sends messages and handles media for one business phone number.
 *
 * `to` is a full international phone number, or the `userId` of an incoming message for a user whose
 * number you do not know. Meta refuses an authentication template to a user id, with code 131062.
 */
export class WhatsAppClient {
  readonly phoneNumberId: string;
  readonly apiVersion: string;
  readonly baseUrl: string;
  readonly #messagingAccountId: string | undefined;
  readonly #mediaOrigins: Set<string>;
  readonly #maxRetries: number;
  readonly #token: string;
  readonly #http: ResolvedFetchOptions;

  constructor(options: WhatsAppClientOptions) {
    checkSetting('accessToken', options?.accessToken);
    // The token is checked without being echoed: some fetch implementations quote an invalid header
    // value in their error message.
    if (!/^[\x21-\x7E]+$/.test(options.accessToken.trim())) {
      throw new ConfigurationError('accessToken must be printable ASCII without spaces');
    }
    // No bearer token has them (RFC 6750), and some tools that read an env file keep the quotes of a value.
    if (/["'\\]/.test(options.accessToken)) {
      throw new ConfigurationError('accessToken must not contain quotes or backslashes: check the variable or file it comes from');
    }
    checkSetting('phoneNumberId', options.phoneNumberId);
    // The id is placed in the URL path; digits only rules out "..", "/" and other path tricks.
    if (!/^[0-9]+$/.test(options.phoneNumberId.trim())) {
      throw new ConfigurationError(
        'phoneNumberId must contain digits only: it is the id that Meta shows for the number, not the phone number'
      );
    }
    const apiVersion = String(options.apiVersion ?? DEFAULT_GRAPH_API_VERSION).trim();
    // Without the value, which can be the token when two lines of an env file are mixed up.
    if (!API_VERSION_PATTERN.test(apiVersion)) throw new ConfigurationError('apiVersion must look like "v27.0"');
    const baseUrl = checkBaseUrl(options.baseUrl ?? DEFAULT_GRAPH_BASE_URL);
    const { messagingAccountId } = options;
    if (messagingAccountId !== undefined && (isBlank(messagingAccountId) || !/^[0-9]+$/.test(messagingAccountId.trim()))) {
      throw new ConfigurationError('messagingAccountId must be a string of digits');
    }
    const maxRetries = options.maxRetries ?? 0;
    if (!Number.isInteger(maxRetries) || maxRetries < 0 || maxRetries > MAX_RETRIES) {
      throw new ConfigurationError(`maxRetries must be an integer from 0 to ${MAX_RETRIES}`);
    }
    this.#token = options.accessToken.trim();
    this.phoneNumberId = options.phoneNumberId.trim();
    this.apiVersion = apiVersion;
    this.baseUrl = baseUrl;
    this.#messagingAccountId = messagingAccountId?.trim();
    this.#mediaOrigins = mediaOrigins(options.mediaHosts);
    // A gateway or a test server may serve the files too. The Graph API itself does not, and an address there,
    // in place of the one of a file, could read anything that the token can.
    const { origin } = new URL(baseUrl);
    if (origin !== DEFAULT_GRAPH_BASE_URL) this.#mediaOrigins.add(origin);
    this.#maxRetries = maxRetries;
    this.#http = resolveFetchOptions(options);
  }

  /**
   * Sends a text message. `to` is a phone number with its country code, or a user id: see WhatsAppClient.
   * Free-form messages can only be sent inside the customer service window; otherwise send a template.
   * https://developers.facebook.com/documentation/business-messaging/whatsapp/messages/text-messages
   * Replies: https://developers.facebook.com/documentation/business-messaging/whatsapp/messages/contextual-replies
   */
  async sendText(to: string, text: string, opts: SendTextOptions = {}): Promise<SendResult> {
    const issues: string[] = [];
    const recipient = this.#recipient(to, issues);
    opts = optionsOf(issues, opts);
    checkRequiredText(issues, 'text', text, MESSAGE_LIMITS.textBody);
    checkSendOptions(issues, opts);
    fail(issues);
    return this.#send(recipient, 'text', { text: { body: text, preview_url: opts.previewUrl } }, opts);
  }

  /**
   * Sends an approved template (needed outside the customer service window).
   * https://developers.facebook.com/documentation/business-messaging/whatsapp/templates/overview
   *
   * The components are sent as given. Their limits depend on the kind and the text of the template,
   * which only Meta knows, such as 15 characters for a one-time password. Percent-encode the value of a
   * link button yourself, for example with encodeURIComponent(), but not a one-time password:
   * https://developers.facebook.com/documentation/business-messaging/whatsapp/templates/components
   * With `replyTo`, WhatsApp does not show the quoted message above a template.
   *
   * Marketing templates stop working on the Cloud API, which this uses, on October 13, 2027:
   * https://developers.facebook.com/documentation/business-messaging/whatsapp/marketing-messages/overview
   */
  async sendTemplate(to: string, template: TemplateMessage, opts: SendOptions = {}): Promise<SendResult> {
    const issues: string[] = [];
    const recipient = this.#recipient(to, issues);
    template = inputOf(issues, template);
    opts = optionsOf(issues, opts);
    checkMisplacedOptions(issues, template, opts, 'third argument');
    checkRequiredText(issues, 'template name', template.name, MESSAGE_LIMITS.templateName);
    if (!isBlank(template.name) && !TEMPLATE_NAME_PATTERN.test(template.name)) {
      issues.push('template name may contain only lowercase letters a-z, digits and underscores');
    }
    const code = typeof template.language === 'string' ? template.language : template.language?.code;
    if (isBlank(code)) issues.push('template language is required');
    try {
      JSON.stringify(template.components);
    } catch (err) {
      issues.push(`template components cannot be written as JSON: ${String((err as Error)?.message).split('\n')[0]}`);
    }
    checkSendOptions(issues, opts);
    fail(issues);
    const policy = typeof template.language === 'string' ? undefined : template.language.policy;
    const body = { name: template.name, language: { code, policy }, components: template.components };
    return this.#send(recipient, 'template', { template: body }, opts);
  }

  /**
   * Sends a text with 1 to 3 reply buttons. A tap arrives as an incoming message of type `interactive`,
   * with the id of the button in `reply.id`.
   * https://developers.facebook.com/documentation/business-messaging/whatsapp/messages/interactive-reply-buttons-messages
   * The page gives no length limit for a text header, so none is checked.
   */
  async sendButtons(to: string, input: SendButtonsInput): Promise<SendResult> {
    const issues: string[] = [];
    const recipient = this.#recipient(to, issues);
    input = inputOf(issues, input);
    checkMisplacedOptions(issues, arguments[2], input, 'second argument, with the other fields');
    checkRequiredText(issues, 'body', input.body, MESSAGE_LIMITS.buttonsBody);
    checkOptionalText(issues, 'footer', input.footer, MESSAGE_LIMITS.footer);
    if (typeof input.header === 'string' && isBlank(input.header)) issues.push('header must be a non-empty string');
    const header = headerObject(issues, input.header);
    checkSendOptions(issues, input);
    const buttons = requiredEntriesOf(issues, 'buttons', input.buttons, MESSAGE_LIMITS.buttonsMax);
    const ids = new Map<string, string>();
    const titles = new Map<string, string>();
    buttons.forEach((button, i) => {
      const label = `button ${i + 1}`;
      checkRequiredText(issues, `${label} id`, button?.id, MESSAGE_LIMITS.buttonId);
      checkRequiredText(issues, `${label} title`, button?.title, MESSAGE_LIMITS.buttonTitle);
      checkNotRepeated(issues, ids, label, 'id', button?.id);
      checkNotRepeated(issues, titles, label, 'title', button?.title);
    });
    fail(issues);
    const action = { buttons: buttons.map((b) => ({ type: 'reply', reply: { id: b?.id, title: b?.title } })) };
    return this.#sendInteractive(recipient, 'button', input, action, { header, footer: input.footer });
  }

  /**
   * Sends a text with one button that opens a web page.
   * https://developers.facebook.com/documentation/business-messaging/whatsapp/messages/interactive-cta-url-messages
   */
  async sendUrlButton(to: string, input: SendUrlButtonInput): Promise<SendResult> {
    const issues: string[] = [];
    const recipient = this.#recipient(to, issues);
    input = inputOf(issues, input);
    checkMisplacedOptions(issues, arguments[2], input, 'second argument, with the other fields');
    checkRequiredText(issues, 'body', input.body, MESSAGE_LIMITS.urlButtonBody);
    checkRequiredText(issues, 'buttonText', input.buttonText, MESSAGE_LIMITS.urlButtonText);
    if (typeof input.url !== 'string' || !isWebAddress(input.url)) {
      issues.push('url must be a web address that starts with http:// or https://');
    }
    if (typeof input.header === 'string') checkOptionalText(issues, 'header', input.header, MESSAGE_LIMITS.urlButtonHeaderText);
    const header = headerObject(issues, input.header, true);
    checkOptionalText(issues, 'footer', input.footer, MESSAGE_LIMITS.footer);
    checkSendOptions(issues, input);
    fail(issues);
    const action = { name: 'cta_url', parameters: { display_text: input.buttonText, url: input.url } };
    return this.#sendInteractive(recipient, 'cta_url', input, action, { header, footer: input.footer });
  }

  /**
   * Asks for the user's location, with a button that lets them share it. It arrives as an incoming message
   * of type `location`, whose `replyTo` is this message.
   * https://developers.facebook.com/documentation/business-messaging/whatsapp/messages/location-request-messages
   */
  async sendLocationRequest(to: string, input: SendLocationRequestInput): Promise<SendResult> {
    const issues: string[] = [];
    const recipient = this.#recipient(to, issues);
    input = inputOf(issues, input);
    checkMisplacedOptions(issues, arguments[2], input, 'second argument, with the other fields');
    checkRequiredText(issues, 'body', input.body, MESSAGE_LIMITS.locationRequestBody);
    checkSendOptions(issues, input);
    fail(issues);
    return this.#sendInteractive(recipient, 'location_request_message', input, { name: 'send_location' });
  }

  /**
   * Asks for the user's phone number, with a button that shares it. This is for a user whose number you do
   * not get because they have a username. It arrives as an incoming message of type `contacts`, with a card
   * whose `origin` is `contact_request`. Meta documents no maximum for the body.
   * https://developers.facebook.com/documentation/business-messaging/whatsapp/business-scoped-user-ids#requesting-phone-numbers-from-users
   */
  async sendContactRequest(to: string, input: SendContactRequestInput): Promise<SendResult> {
    const issues: string[] = [];
    const recipient = this.#recipient(to, issues);
    input = inputOf(issues, input);
    checkMisplacedOptions(issues, arguments[2], input, 'second argument, with the other fields');
    checkRequiredText(issues, 'body', input.body);
    checkSendOptions(issues, input);
    fail(issues);
    return this.#sendInteractive(recipient, 'request_contact_info', input, { name: 'request_contact_info' });
  }

  /**
   * Sends a list message: up to 10 sections and 10 rows in total.
   * https://developers.facebook.com/documentation/business-messaging/whatsapp/messages/interactive-list-messages
   * A section title (max 24) is required when there is more than one section, as in Meta's
   * reference of the Messages API. The page above marks it as required without that condition.
   * https://developers.facebook.com/documentation/business-messaging/whatsapp/reference/whatsapp-business-phone-number/message-api
   */
  async sendList(to: string, input: SendListInput): Promise<SendResult> {
    const issues: string[] = [];
    const recipient = this.#recipient(to, issues);
    input = inputOf(issues, input);
    checkMisplacedOptions(issues, arguments[2], input, 'second argument, with the other fields');
    checkRequiredText(issues, 'body', input.body, MESSAGE_LIMITS.listBody);
    checkRequiredText(issues, 'buttonText', input.buttonText, MESSAGE_LIMITS.listButtonText);
    checkOptionalText(issues, 'header', input.header, MESSAGE_LIMITS.listHeaderText);
    checkOptionalText(issues, 'footer', input.footer, MESSAGE_LIMITS.footer);
    checkSendOptions(issues, input);
    const sections = requiredEntriesOf(issues, 'sections', input.sections, MESSAGE_LIMITS.listSectionsMax).map((section) => ({
      title: section?.title,
      rows: entriesOf(section?.rows)
    }));
    let totalRows = 0;
    const rowIds = new Map<string, string>();
    sections.forEach(({ title, rows }, s) => {
      const sLabel = `section ${s + 1}`;
      if (sections.length > 1) checkRequiredText(issues, `${sLabel} title`, title, MESSAGE_LIMITS.listSectionTitle);
      else checkOptionalText(issues, `${sLabel} title`, title, MESSAGE_LIMITS.listSectionTitle);
      if (rows.length === 0) issues.push(`${sLabel} has no rows`);
      totalRows += rows.length;
      rows.forEach((row, r) => {
        const label = `${sLabel} row ${r + 1}`;
        checkRequiredText(issues, `${label} id`, row?.id, MESSAGE_LIMITS.listRowId);
        checkRequiredText(issues, `${label} title`, row?.title, MESSAGE_LIMITS.listRowTitle);
        checkOptionalText(issues, `${label} description`, row?.description, MESSAGE_LIMITS.listRowDescription);
        checkNotRepeated(issues, rowIds, label, 'id', row?.id);
      });
    });
    if (totalRows > MESSAGE_LIMITS.listRowsMax) {
      issues.push(`the list has ${totalRows} rows in total, the maximum is ${MESSAGE_LIMITS.listRowsMax}`);
    }
    fail(issues);
    const action = {
      button: input.buttonText,
      sections: sections.map(({ title, rows }) => ({
        title,
        rows: rows.map((row) => ({ id: row?.id, title: row?.title, description: row?.description }))
      }))
    };
    const header = headerObject(issues, input.header);
    return this.#sendInteractive(recipient, 'list', input, action, { header, footer: input.footer });
  }

  /**
   * Sends an image, video, audio, document or sticker, by uploaded media id or public link.
   * Meta recommends the id, which uploadMedia gives.
   * Caption (max 1024): image, video, document. Filename: document. Audio and sticker take neither.
   * The format and the size of the file are not checked:
   * https://developers.facebook.com/documentation/business-messaging/whatsapp/business-phone-numbers/media#supported-media-types
   * https://developers.facebook.com/documentation/business-messaging/whatsapp/messages/image-messages
   * https://developers.facebook.com/documentation/business-messaging/whatsapp/messages/video-messages
   * https://developers.facebook.com/documentation/business-messaging/whatsapp/messages/document-messages
   * https://developers.facebook.com/documentation/business-messaging/whatsapp/messages/audio-messages
   * https://developers.facebook.com/documentation/business-messaging/whatsapp/messages/sticker-messages
   */
  async sendMedia(to: string, input: SendMediaInput): Promise<SendResult> {
    const issues: string[] = [];
    const recipient = this.#recipient(to, issues);
    input = inputOf(issues, input);
    checkMisplacedOptions(issues, arguments[2], input, 'second argument, with the other fields');
    const types: OutgoingMediaType[] = ['image', 'video', 'audio', 'document', 'sticker'];
    const knownType = types.includes(input.type);
    if (!knownType) issues.push(`type must be one of ${types.join(', ')}`);
    checkMediaRef(issues, '', input);
    if (input.caption !== undefined) {
      if (input.type === 'audio' || input.type === 'sticker') issues.push(`${input.type} messages do not take a caption`);
      else checkOptionalText(issues, 'caption', input.caption, MESSAGE_LIMITS.caption);
    }
    if (input.filename !== undefined) {
      if (knownType && input.type !== 'document') issues.push(`${input.type} messages do not take a filename`);
      else if (isBlank(input.filename)) issues.push('filename must be a non-empty string');
    }
    if (input.voice !== undefined && knownType && input.type !== 'audio') issues.push(`${input.type} messages do not take voice`);
    checkSendOptions(issues, input);
    fail(issues);
    const { voice, id, link, caption, filename } = input;
    return this.#send(recipient, input.type, { [input.type]: { voice, id, link, caption, filename } }, input);
  }

  /**
   * Sends a location. The docs show latitude and longitude as strings of decimal degrees and give
   * no ranges; the range check here (-90..90, -180..180) is only the geographic definition.
   * https://developers.facebook.com/documentation/business-messaging/whatsapp/messages/location-messages
   */
  async sendLocation(to: string, input: SendLocationInput): Promise<SendResult> {
    const issues: string[] = [];
    const recipient = this.#recipient(to, issues);
    input = inputOf(issues, input);
    checkMisplacedOptions(issues, arguments[2], input, 'second argument, with the other fields');
    if (!Number.isFinite(input.latitude) || Math.abs(input.latitude) > 90) {
      issues.push('latitude must be a number between -90 and 90');
    }
    if (!Number.isFinite(input.longitude) || Math.abs(input.longitude) > 180) {
      issues.push('longitude must be a number between -180 and 180');
    }
    if (input.name !== undefined && typeof input.name !== 'string') issues.push('name must be a string');
    if (input.address !== undefined && typeof input.address !== 'string') issues.push('address must be a string');
    checkSendOptions(issues, input);
    fail(issues);
    const { name, address } = input;
    const location = { latitude: decimalDegrees(input.latitude), longitude: decimalDegrees(input.longitude), name, address };
    return this.#send(recipient, 'location', { location }, input);
  }

  /**
   * Sends contact cards.
   * https://developers.facebook.com/documentation/business-messaging/whatsapp/messages/contacts-messages
   */
  async sendContacts(to: string, input: SendContactsInput): Promise<SendResult> {
    const issues: string[] = [];
    const recipient = this.#recipient(to, issues);
    input = inputOf(issues, input);
    checkMisplacedOptions(issues, arguments[2], input, 'second argument, with the other fields');
    const cards = requiredEntriesOf(issues, 'contacts', input.contacts, MESSAGE_LIMITS.contactsMax);
    const contacts = cards.map((contact, i) => contactCard(issues, contact, `contact ${i + 1}`));
    checkSendOptions(issues, input);
    fail(issues);
    return this.#send(recipient, 'contacts', { contacts }, input);
  }

  /**
   * Reacts to a message you received. The docs do not describe removing a reaction (for example
   * with an empty emoji), so an empty emoji is refused. The target must be in the same chat, at most 30
   * days old, not deleted, and not itself a reaction. Otherwise this can still succeed, and Meta
   * reports error 131009 later in a webhook. When all is well the only status is `sent`: Meta sends no
   * `delivered` or `read` for a reaction.
   * https://developers.facebook.com/documentation/business-messaging/whatsapp/messages/reaction-messages
   */
  async sendReaction(to: string, messageId: string, emoji: string): Promise<SendResult> {
    const issues: string[] = [];
    const recipient = this.#recipient(to, issues);
    checkRequiredText(issues, 'messageId', messageId);
    checkRequiredText(issues, 'emoji', emoji);
    if (String(emoji).startsWith('wamid.')) issues.push('emoji is the id of a message: give the id first, and then the emoji');
    fail(issues);
    return this.#send(recipient, 'reaction', { reaction: { message_id: messageId, emoji } });
  }

  /**
   * Marks an incoming message as read, optionally with the typing indicator. The API answers
   * `{ "success": true }`. Meta also marks the earlier messages of the chat, except in a group.
   * https://developers.facebook.com/documentation/business-messaging/whatsapp/messages/mark-message-as-read
   * https://developers.facebook.com/documentation/business-messaging/whatsapp/typing-indicators
   */
  async markAsRead(messageId: string, opts: MarkAsReadOptions = {}): Promise<void> {
    const issues: string[] = [];
    checkRequiredText(issues, 'messageId', messageId);
    const { typingIndicator } = optionsOf(issues, opts);
    if (typingIndicator && typeof typingIndicator !== 'boolean') issues.push('typingIndicator must be true or false');
    fail(issues);
    const body: Record<string, unknown> = { messaging_product: 'whatsapp', status: 'read', message_id: messageId };
    if (typingIndicator === true) body.typing_indicator = { type: 'text' };
    const res = await this.#post(body);
    if (asRecord(res.body)?.success !== true) throw incomplete(res, 'mark as read: the response did not contain success: true');
  }

  /**
   * Uploads a file, to send it with sendMedia. Meta keeps it for 30 days, so one upload serves many messages.
   * Checked before the upload: the size, at most 5 MB for an image, 16 MB for audio and video and 100 MB for
   * any other type. Meta checks the rest, such as the codec, a smaller limit for stickers, and that
   * the content is what `mimeType` says. That can also happen later, as a `failed` status with code 131053.
   * https://developers.facebook.com/documentation/business-messaging/whatsapp/business-phone-numbers/media#upload-media
   */
  async uploadMedia(file: UploadMediaInput, opts: MediaTransferOptions = {}): Promise<UploadedMedia> {
    checkUploadInput(file);
    const { timeoutMs } = this.#httpFor(opts); // before the file is read, because the caller can change the object then
    const res = await this.#call('POST', `${this.phoneNumberId}/media`, { encoded: await uploadBody(file) }, { timeoutMs });
    const id = asRecord(res.body)?.id;
    if (typeof id !== 'string' || id === '') throw incomplete(res, 'the API answered without the id of the media');
    return { id, raw: res.body };
  }

  /**
   * The download address, type and size of a media id: of an upload, or of a message you received (for 7
   * days). Only for media of this client's phone number. To get the file itself, call downloadMedia.
   * https://developers.facebook.com/documentation/business-messaging/whatsapp/business-phone-numbers/media#get-media-url
   */
  async getMedia(mediaId: string): Promise<MediaInfo> {
    return this.#mediaInfo(mediaId);
  }

  async #mediaInfo(mediaId: string, phoneNumberId?: string, opts: MediaTransferOptions = {}): Promise<MediaInfo> {
    const res = await this.#call('GET', this.#mediaPath(mediaId, phoneNumberId), {}, opts);
    const { url, mime_type: mimeType, sha256, file_size: fileSize } = asRecord(res.body) ?? {};
    if (typeof url !== 'string' || url === '') throw incomplete(res, 'the API answered without the url of the media');
    return {
      mediaId,
      url,
      mimeType: typeof mimeType === 'string' ? mimeType : undefined,
      sha256: typeof sha256 === 'string' ? sha256 : undefined,
      // The page shows a string.
      fileSize: /^\d+$/.test(String(fileSize)) ? Number(fileSize) : undefined,
      raw: res.body
    };
  }

  /**
   * Downloads a file that a user sent, or one you uploaded, into memory. Give it the incoming message, or
   * the id of media of this client's phone number. The address in a message works for 5 minutes. After
   * that this asks Meta for a new one, which it can do for 7 days.
   *
   * The access token goes with the request, so only the hosts described at `mediaHosts` are contacted, and
   * no redirect is followed. The name, the type and the content come from the user: do not use `filename`
   * as a path, or open the file as something safe.
   * https://developers.facebook.com/documentation/business-messaging/whatsapp/business-phone-numbers/media#download-media
   */
  async downloadMedia(media: string | MediaSource, opts: DownloadMediaOptions = {}): Promise<DownloadedMedia> {
    const source: MediaSource = typeof media === 'string' ? { mediaId: media } : fieldsOf(media);
    const { mediaId } = source;
    // A message that comes back from a database can have null or '' in place of undefined. And an incoming message has
    // '' when the webhook did not name the number.
    const [url, phoneNumberId] = [source.url || undefined, source.phoneNumberId || undefined];
    const issues: string[] = [];
    checkMediaId(issues, mediaId);
    const { maxBytes = DEFAULT_MAX_DOWNLOAD_BYTES } = optionsOf(issues, opts);
    const numberId = phoneNumberId === undefined ? undefined : digitsOnly(issues, 'phoneNumberId', phoneNumberId);
    if (!Number.isSafeInteger(maxBytes) || maxBytes < 1) issues.push('maxBytes must be a whole number from 1');
    fail(issues);
    const http = this.#httpFor(opts);
    const download = (address: string): Promise<DownloadedMedia> =>
      requestBytes(checkMediaUrl(address, this.#mediaOrigins), this.#token, maxBytes, http);
    if (url !== undefined) {
      try {
        return await download(url);
      } catch (err) {
        // Meta: on a 404 get a new URL, and download again.
        if (!(err instanceof WhatsAppApiError) || err.status !== 404) throw err;
      }
    }
    return download((await this.#mediaInfo(mediaId, numberId, { timeoutMs: http.timeoutMs })).url);
  }

  /**
   * Deletes media of this client's phone number: an upload, or a file that a user sent.
   * https://developers.facebook.com/documentation/business-messaging/whatsapp/business-phone-numbers/media#delete-media
   */
  async deleteMedia(mediaId: string): Promise<void> {
    const res = await this.#call('DELETE', this.#mediaPath(mediaId));
    if (asRecord(res.body)?.success !== true) throw incomplete(res, 'delete media: the response did not contain success: true');
  }

  /**
   * Reads the templates of a Messaging account, page after page, with their status:
   *
   *     for await (const template of client.listTemplates({ status: 'APPROVED' })) console.log(template.name);
   *
   * Meta allows 200 of these requests an hour by default, or 5000 to an active account with a registered
   * phone number. Each page is one request, so do not ask before every message. The token needs the
   * `whatsapp_business_management` permission, and its system user needs access to the Messaging account.
   * https://developers.facebook.com/documentation/business-messaging/whatsapp/templates/template-management#get-templates
   * https://developers.facebook.com/documentation/business-messaging/whatsapp/about-the-platform#rate-limits
   */
  async *listTemplates(opts: ListTemplatesOptions = {}): AsyncGenerator<TemplateInfo, void, undefined> {
    const issues: string[] = [];
    const { messagingAccountId = this.#messagingAccountId, status, pageSize } = optionsOf(issues, opts);
    if (messagingAccountId === undefined) issues.push('messagingAccountId is required, here or in the client options');
    const account = messagingAccountId === undefined ? '' : digitsOnly(issues, 'messagingAccountId', messagingAccountId);
    checkOptionalText(issues, 'status', status);
    if (pageSize !== undefined && (!Number.isSafeInteger(pageSize) || pageSize < 1)) issues.push('pageSize must be a whole number from 1');
    fail(issues);
    const query = new URLSearchParams({ fields: TEMPLATE_FIELDS });
    if (status !== undefined) query.set('status', status.toLowerCase());
    if (pageSize !== undefined) query.set('limit', String(pageSize));
    for (;;) {
      const res = await this.#call('GET', `${account}/message_templates?${query}`);
      const { data, paging } = asRecord(res.body) ?? {};
      if (!Array.isArray(data)) throw incomplete(res, 'the API answered without a list of templates');
      for (const item of data) {
        const template = templateInfo(item);
        if (template !== undefined) yield template;
      }
      // The last page has no `next`: https://developers.facebook.com/docs/graph-api/results
      const { cursors, next } = asRecord(paging) ?? {};
      if (typeof next !== 'string') return;
      const after = asRecord(cursors)?.after;
      // Without a new cursor the list would end too early, or never.
      if (typeof after !== 'string' || after === '' || after === query.get('after')) {
        throw incomplete(res, 'the API answered without the cursor of the next page');
      }
      query.set('after', after);
    }
  }

  /**
   * Reads one template by its id, for example to see whether Meta has approved it. The limit and the
   * permission are those of listTemplates.
   * https://developers.facebook.com/documentation/business-messaging/whatsapp/templates/overview#template-status
   */
  async getTemplate(templateId: string): Promise<TemplateInfo> {
    const issues: string[] = [];
    const id = digitsOnly(issues, 'templateId', templateId);
    fail(issues);
    const res = await this.#call('GET', `${id}?${new URLSearchParams({ fields: TEMPLATE_FIELDS })}`);
    const template = templateInfo(res.body);
    if (template === undefined) throw incomplete(res, 'the API answered without the id of the template');
    return template;
  }

  /** With `phone_number_id`, Meta refuses media that belongs to another phone number. */
  #mediaPath(mediaId: string, phoneNumberId = this.phoneNumberId): string {
    const issues: string[] = [];
    checkMediaId(issues, mediaId);
    fail(issues);
    return `${mediaId}?phone_number_id=${phoneNumberId}`;
  }

  /**
   * `recipient` for a user id, and `to` for a phone number. Meta: include the plus sign, since "if the
   * plus sign is omitted, your business phone number's country calling code is prepended to the
   * customer's phone number".
   * https://developers.facebook.com/documentation/business-messaging/whatsapp/messages/send-messages
   */
  #recipient(to: string, issues: string[]): Recipient {
    if (typeof to === 'string' && USER_ID_PATTERN.test(to.trim())) return { recipient: to.trim() };
    try {
      return { to: `+${normalizePhone(to)}` };
    } catch (err) {
      if (!(err instanceof MessageInputError)) throw err;
      issues.push(...err.issues);
      if (typeof to === 'string' && (/[a-z]/i.test(to) || /\d{16}/.test(to))) {
        issues.push('to is not a user id either: that is two capital letters, a period and an id, such as US.13491208655302741918');
      }
      return { to: '' };
    }
  }

  /** JSON leaves out every field that is undefined, here and in the payload. */
  async #send(recipient: Recipient, type: string, payload: Record<string, unknown>, opts: SendOptions = {}): Promise<SendResult> {
    const res = await this.#post({
      messaging_product: 'whatsapp',
      recipient_type: 'individual',
      ...recipient,
      recipient_identity_key_hash: opts.identityKeyHash,
      messaging_account_id: this.#messagingAccountId,
      context: opts.replyTo === undefined ? undefined : { message_id: opts.replyTo },
      biz_opaque_callback_data: opts.callbackData,
      type,
      ...payload
    });
    return parseSendResponse(res);
  }

  #sendInteractive(
    recipient: Recipient,
    type: string,
    input: SendOptions & { body: string },
    action: Record<string, unknown>,
    { header, footer }: { header?: Record<string, unknown> | undefined; footer?: string | undefined } = {}
  ): Promise<SendResult> {
    const interactive = { type, header, body: { text: input.body }, footer: footer === undefined ? undefined : { text: footer }, action };
    return this.#send(recipient, 'interactive', { interactive }, input);
  }

  #post(body: Record<string, unknown>): Promise<JsonResponse> {
    return this.#call('POST', `${this.phoneNumberId}/messages`, { body, maxRetries: this.#maxRetries });
  }

  #httpFor(opts: MediaTransferOptions): ResolvedFetchOptions {
    const issues: string[] = [];
    const { timeoutMs } = optionsOf(issues, opts);
    fail(issues);
    return resolveFetchOptions({ ...this.#http, timeoutMs: timeoutMs ?? this.#http.timeoutMs });
  }

  /** One request to the Graph API. An answer that refuses it is thrown as WhatsAppApiError. */
  async #call(
    method: JsonRequest['method'],
    path: string,
    content: Pick<JsonRequest, 'body' | 'encoded' | 'maxRetries'> = {},
    opts: MediaTransferOptions = {}
  ): Promise<JsonResponse> {
    const url = joinUrl(this.baseUrl, `${this.apiVersion}/${path}`);
    const res = await requestJson({ method, url, headers: {}, token: this.#token, ...content }, this.#httpFor(opts));
    if (res.status < 200 || res.status >= 300 || asRecord(asRecord(res.body)?.error) !== undefined) throw graphError(res);
    return res;
  }

  toJSON(): { phoneNumberId: string; apiVersion: string; baseUrl: string } {
    return { phoneNumberId: this.phoneNumberId, apiVersion: this.apiVersion, baseUrl: this.baseUrl };
  }
}

/** An answer with a good status that does not say what it should. */
function incomplete(res: JsonResponse, message: string): WhatsAppApiError {
  return new WhatsAppApiError(res.status, message, { body: res.body ?? res.text });
}

/**
 * Response shape: `{ messaging_product, contacts: [{ input, wa_id, user_id }], messages: [{ id, message_status }] }`.
 * https://developers.facebook.com/documentation/business-messaging/whatsapp/messages/send-messages
 */
function parseSendResponse(res: JsonResponse): SendResult {
  const body = asRecord(res.body);
  const rawMessages = body?.messages;
  const messages: unknown[] = Array.isArray(rawMessages) ? rawMessages : [];
  const message = asRecord(messages[0]);
  const id = message?.id;
  if (typeof id !== 'string' || id === '') {
    throw incomplete(res, 'the API answered without messages[0].id, so the send is not confirmed');
  }
  const rawContacts = body?.contacts;
  const contacts: unknown[] = Array.isArray(rawContacts) ? rawContacts : [];
  const { wa_id: waId, user_id: userId } = asRecord(contacts[0]) ?? {};
  const result: SendResult = { messageId: id, waId: typeof waId === 'string' ? waId : undefined, raw: res.body };
  if (typeof userId === 'string') result.userId = userId;
  if (typeof message?.message_status === 'string') result.messageStatus = message.message_status;
  return result;
}
