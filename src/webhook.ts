import { createHash, createHmac } from 'node:crypto';
import { types } from 'node:util';
import { checkSetting } from './checks.js';
import { ConfigurationError, WebhookVerificationError } from './errors.js';
import { bodyBytes, getHeader, isReader, safeEqual } from './http.js';
import type { HeadersSource, RawBody, ValueReader } from './http.js';

/*
 * Webhook helpers for the WhatsApp Cloud API.
 *
 * Sources:
 * - Verification request and X-Hub-Signature-256:
 *   https://developers.facebook.com/docs/graph-api/webhooks/getting-started
 * - Payload shapes: https://developers.facebook.com/documentation/business-messaging/whatsapp/webhooks/reference/messages
 *   and the per-type pages below it (status, errors, interactive, reaction, location, contacts,
 *   button, order, system, unsupported, image, audio, document, sticker, video).
 *
 * A webhook can be delivered more than once. Deduplicate incoming messages by `id`, and statuses by
 * `id`, `status` and, for a message sent to a group, the participant (all of them share one `id`).
 * Webhooks can also arrive late or out of order:
 * https://developers.facebook.com/documentation/business-messaging/whatsapp/webhooks/overview
 */

// ---------------------------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------------------------

/** One error object as the webhook payload documents it (`errors[]` of a status, an unsupported message or the value). */
export interface WebhookErrorDetail {
  code: number | undefined;
  title: string | undefined;
  message: string | undefined;
  /** `error_data.details`. */
  details: string | undefined;
  /** Link to the error code documentation, often only its path on developers.facebook.com. Not present on every error. */
  href: string | undefined;
}

/** A system, app or account level error from `value.errors[]`. */
export interface WebhookErrorEvent extends WebhookErrorDetail {
  /** `metadata.phone_number_id` of your number ('' if absent). */
  phoneNumberId: string;
  /** `metadata.display_phone_number` ('' if absent). */
  displayPhoneNumber: string;
  raw: unknown;
}

/**
 * The Click to WhatsApp ad that a message came from (`referral`).
 * https://developers.facebook.com/documentation/business-messaging/whatsapp/webhooks/reference/messages/text
 */
export interface AdReferral {
  /** `ad`. Meta's payload schema also lists `post`. */
  sourceType: string | undefined;
  /** The ad id. */
  sourceId: string | undefined;
  sourceUrl: string | undefined;
  headline: string | undefined;
  /** The primary text of the ad. */
  body: string | undefined;
  /** `image` or `video`. */
  mediaType: string | undefined;
  imageUrl: string | undefined;
  videoUrl: string | undefined;
  thumbnailUrl: string | undefined;
  /** The ad click id (`ctwa_clid`). Meta leaves it out for ads in WhatsApp Status. */
  ctwaClid: string | undefined;
  /**
   * `ref`, which Meta shows for ads with a welcome message sequence, and does not explain:
   * https://developers.facebook.com/documentation/business-messaging/whatsapp/ctwa/welcome-message-sequences
   */
  ref: string | undefined;
  /** The greeting of the ad (`welcome_message.text`). */
  welcomeText: string | undefined;
}

/** Fields shared by every incoming message. */
export interface IncomingMessageBase {
  /**
   * Message id (wamid). Use it to deduplicate: a webhook can arrive more than once. A voicemail arrives as
   * an `audio` message whose id is the one of the call (wacid).
   * https://developers.facebook.com/documentation/business-messaging/whatsapp/calling/call-settings#voicemail-webhooks
   */
  id: string;
  /**
   * Phone number of the sender, as received (digits, with no plus sign, in Meta's sample payloads).
   * Undefined when the user has a username and the phone number is not shared; see `userId`.
   * In a group it is the participant who wrote the message; see `groupId`.
   */
  from: string | undefined;
  /**
   * Business-scoped user id (`from_user_id`). Meta advises identifying users by this id. It changes when
   * the user changes their phone number: a `system` message then gives the new one, and the old one when
   * Meta can tell.
   */
  userId: string | undefined;
  /**
   * WhatsApp id (`wa_id`) of the matching entry of `contacts`. Meta notes that it may differ from the
   * phone number in `from`.
   */
  waId: string | undefined;
  /**
   * Id of the group the message was written in (`group_id`), undefined in a private chat. Sending to
   * `from` then answers that person privately, not the group.
   * https://developers.facebook.com/documentation/business-messaging/whatsapp/groups/groups-messaging
   */
  groupId: string | undefined;
  /**
   * When the user sent the message, in whole seconds. Webhooks can arrive late or out of order: order a chat by
   * this time, and for the 24-hour window keep the latest one of the customer.
   * https://developers.facebook.com/documentation/business-messaging/whatsapp/webhooks/overview#webhook-timestamps-and-delivery-order
   */
  timestamp: Date;
  /** `metadata.phone_number_id` of the business number that received the message ('' if absent). */
  phoneNumberId: string;
  /** `metadata.display_phone_number` ('' if absent). */
  displayPhoneNumber: string;
  /** `profile.name` of the matching entry of `contacts`. */
  contactName: string | undefined;
  /** `profile.username` of that entry, for a user who has a username. */
  username: string | undefined;
  /**
   * `identity_key_hash` of that entry, only when the identity change check is on for your number. Meta makes
   * a new one when the user's identity changes. To deliver a message only if it has not, store the one that came
   * when you were sure who the user is, and send it as `identityKeyHash`. Do not store a different one that comes
   * later before you have checked again, in another way than WhatsApp: the number can belong to a stranger now.
   * https://developers.facebook.com/documentation/business-messaging/whatsapp/business-phone-numbers/phone-numbers#identity-change-check
   */
  identityKeyHash: string | undefined;
  /** `context.id`: the message this one replies to or answers (interactive replies, quick replies). */
  replyTo: string | undefined;
  /** True when the user forwarded this message (`context.forwarded` or `context.frequently_forwarded`). */
  forwarded: boolean;
  /** True when it was forwarded more than 5 times (`context.frequently_forwarded`). */
  frequentlyForwarded: boolean;
  /** The catalog product the user asks about with a "Message business" button (`context.referred_product`). */
  referredProduct: { catalogId: string | undefined; productRetailerId: string | undefined } | undefined;
  /** The ad the user came from, when the message was sent from a Click to WhatsApp ad. */
  referral: AdReferral | undefined;
  /** The message object exactly as received. */
  raw: unknown;
}

export interface IncomingTextMessage extends IncomingMessageBase {
  type: 'text';
  body: string;
}

/** Fields of the image, video, audio, document and sticker objects. */
export interface IncomingMediaFields {
  /** Media id. Meta deletes ids of incoming media after 7 days. */
  mediaId: string;
  /** It can have parameters: a voice message is `audio/ogg; codecs=opus`. */
  mimeType: string | undefined;
  /** SHA-256 hash of the file. In Meta's examples it is in base64, so compare it with `digest('base64')`, not `'hex'`. */
  sha256: string | undefined;
  /** Image, video and document only. */
  caption: string | undefined;
  /** Document only. */
  filename: string | undefined;
  /**
   * Download address (`url`). It may be missing, needs the access token, and works for 5 minutes only.
   * WhatsAppClient.downloadMedia(message) handles all of that. To download later, keep `mediaId`.
   * https://developers.facebook.com/documentation/business-messaging/whatsapp/business-phone-numbers/media
   */
  url: string | undefined;
}

export interface IncomingImageMessage extends IncomingMessageBase, IncomingMediaFields {
  type: 'image';
}
export interface IncomingVideoMessage extends IncomingMessageBase, IncomingMediaFields {
  type: 'video';
}
export interface IncomingAudioMessage extends IncomingMessageBase, IncomingMediaFields {
  type: 'audio';
  /** True when recorded with the WhatsApp voice recording feature. */
  voice: boolean | undefined;
}
export interface IncomingDocumentMessage extends IncomingMessageBase, IncomingMediaFields {
  type: 'document';
}
export interface IncomingStickerMessage extends IncomingMessageBase, IncomingMediaFields {
  type: 'sticker';
  animated: boolean | undefined;
}

export interface IncomingLocationMessage extends IncomingMessageBase {
  type: 'location';
  latitude: number;
  longitude: number;
  name: string | undefined;
  address: string | undefined;
  url: string | undefined;
}

/** One shared contact card (`messages[].contacts[]`). Every property may be missing. */
export interface SharedContactCard {
  /**
   * `contact_request`: the user shared their own number with the button of a contact request. `other`: any
   * card, which can be of someone else.
   */
  origin: string | undefined;
  /**
   * The card in vCard format, which Meta gives when `origin` is `other`. The person who sent it chose the text.
   * If `formattedName` is missing, the name is in its `FN` line.
   * https://developers.facebook.com/documentation/business-messaging/whatsapp/business-scoped-user-ids#contacts-webhook
   */
  vcard: string | undefined;
  formattedName: string | undefined;
  firstName: string | undefined;
  middleName: string | undefined;
  lastName: string | undefined;
  prefix: string | undefined;
  suffix: string | undefined;
  /** `YYYY-MM-DD` in Meta's example. */
  birthday: string | undefined;
  company: string | undefined;
  department: string | undefined;
  /** Job title. */
  title: string | undefined;
  phones: { phone: string | undefined; waId: string | undefined; type: string | undefined }[];
  emails: { email: string | undefined; type: string | undefined }[];
  urls: { url: string | undefined; type: string | undefined }[];
  addresses: {
    street: string | undefined;
    city: string | undefined;
    state: string | undefined;
    zip: string | undefined;
    country: string | undefined;
    countryCode: string | undefined;
    type: string | undefined;
  }[];
  /** The card exactly as received. */
  raw: unknown;
}

export interface IncomingContactsMessage extends IncomingMessageBase {
  type: 'contacts';
  contacts: SharedContactCard[];
}

/** The user tapped a reply button or chose a list row. */
export interface IncomingInteractiveMessage extends IncomingMessageBase {
  type: 'interactive';
  replyType: 'button_reply' | 'list_reply';
  reply: { id: string; title: string; description: string | undefined };
}

/** The user tapped a quick-reply button of a template message. A tap on a button of sendButtons is `interactive`. */
export interface IncomingButtonMessage extends IncomingMessageBase {
  type: 'button';
  /** The `payload` that the template was sent with for this button, or else its label. */
  payload: string;
  /** The label of the button. */
  text: string;
}

export interface IncomingReactionMessage extends IncomingMessageBase {
  type: 'reaction';
  /** The message that was reacted to. */
  messageId: string;
  /** The emoji, or undefined when the user removed the reaction. */
  emoji: string | undefined;
}

export interface IncomingOrderMessage extends IncomingMessageBase {
  type: 'order';
  catalogId: string | undefined;
  text: string | undefined;
  /** The docs type `item_price` as an integer but also show a decimal; it is kept as a number. */
  items: { productRetailerId: string | undefined; quantity: number | undefined; itemPrice: number | undefined; currency: string | undefined }[];
}

/**
 * A user changed their phone number, and with it their user id. Replace both where you stored them. `from` is
 * the old number. Without a `newWaId`, as is usual in `user_changed_user_id`, you cannot know the new one:
 * delete the one you stored, which can belong to someone else later, and write to `newUserId`. `userId`,
 * `waId` and `contactName` are undefined, because Meta sends no contact here.
 * https://developers.facebook.com/documentation/business-messaging/whatsapp/webhooks/reference/messages/system
 */
export interface IncomingSystemMessage extends IncomingMessageBase {
  type: 'system';
  body: string | undefined;
  /** `user_changed_number`, `user_changed_user_id` or another value, kept as received. */
  systemType: string | undefined;
  /** The number from now on (`wa_id`). Undefined when Meta cannot share it, as is usual in `user_changed_user_id`. */
  newWaId: string | undefined;
  /** The user id from now on. */
  newUserId: string | undefined;
  /** The user id you know them by, when Meta can tell. */
  previousUserId: string | undefined;
}

/**
 * Any message this library does not model, and any known type whose payload is malformed. The
 * original object is in `raw`. Never thrown on. An update of this library can give a message of this kind a
 * type of its own. So to handle one yourself, recognize it by `raw`, which stays the same, before you look at `type`.
 */
export interface IncomingUnsupportedMessage extends IncomingMessageBase {
  type: 'unsupported';
  /**
   * The original `type` string. For an `interactive` message it is `interactive.type`, such as
   * `nfm_reply` or `call_permission_reply`, and for an `unsupported` message `unsupported.type`, when the
   * payload has them.
   *
   * When `raw.type` is `edit` or `revoke`, the user changed or deleted an earlier message, whose id is
   * `original_message_id` in `raw.edit` or `raw.revoke`. Meta sends these two only for a number that is also used
   * in the WhatsApp Business app:
   * https://developers.facebook.com/documentation/business-messaging/whatsapp/webhooks/reference/messages/edit
   * https://developers.facebook.com/documentation/business-messaging/whatsapp/webhooks/reference/messages/revoke
   * Here `edit` can also come from a message whose `raw.type` is `unsupported`. That one has no `raw.edit`, and
   * does not say which message was changed.
   */
  originalType: string | undefined;
  errors: WebhookErrorDetail[];
}

/** An update can add types, so keep a `default` branch in a `switch` on `type`. */
export type IncomingMessage =
  | IncomingTextMessage
  | IncomingImageMessage
  | IncomingVideoMessage
  | IncomingAudioMessage
  | IncomingDocumentMessage
  | IncomingStickerMessage
  | IncomingLocationMessage
  | IncomingContactsMessage
  | IncomingInteractiveMessage
  | IncomingButtonMessage
  | IncomingReactionMessage
  | IncomingOrderMessage
  | IncomingSystemMessage
  | IncomingUnsupportedMessage;

/** A status of a message the business sent. */
export interface MessageStatusEvent {
  /**
   * Id of the outbound message. A webhook can repeat, so deduplicate by `id` and `status`, and for a
   * message sent to a group also by participant (`participantUserId`, or `participantId`).
   *
   * An update about a payment is a status too, with an id of its own and a `status` such as `captured`. Its
   * `raw.type` is `payment`, and `raw.payment.reference_id` names the order: https://developers.facebook.com/documentation/business-messaging/whatsapp/payments/payments-in/pg
   */
  id: string;
  /**
   * Recipient phone number, or the group id when `recipientType` is `group`. Undefined when the
   * message was sent to a user id and the phone number is not available.
   */
  recipientId: string | undefined;
  /** User id of the recipient. Meta leaves it out of a `failed` status when the message was sent to a phone number. */
  recipientUserId: string | undefined;
  /** `group` for a message sent to a group. Meta leaves it out for a person. */
  recipientType: string | undefined;
  /** For a group message, the phone number of the participant this status is about. */
  participantId: string | undefined;
  /** For a group message, the user id of that participant. */
  participantUserId: string | undefined;
  /** `profile.name` of the recipient, or of that participant, when the webhook lists them in `contacts`. */
  contactName: string | undefined;
  /** `profile.username` of the same entry. Meta gives it on `delivered` and `read` only. */
  username: string | undefined;
  /** `recipient_identity_key_hash`, only when the identity change check is on for your number. */
  identityKeyHash: string | undefined;
  /**
   * `sent`, `delivered`, `read`, `played` (a voice message), `failed`, or another string kept as
   * received. Statuses can arrive out of order: keep the one furthest along, and never replace
   * `failed` with a late `sent`. `read` can arrive without a `delivered` before it. A message that gets both
   * `delivered` and `failed` has reached at least one device of the user:
   * https://developers.facebook.com/documentation/business-messaging/whatsapp/support#conflicting-message-delivery-status
   */
  status: string;
  /** One-second resolution, so it cannot order two statuses on its own. */
  timestamp: Date;
  /** Present on `failed`. */
  errors: WebhookErrorDetail[] | undefined;
  /** `conversation`, when the payload has it (not on every status or API version). */
  conversation:
    | { id: string | undefined; expiresAt: Date | undefined; originType: string | undefined }
    | undefined;
  /**
   * `pricing`, when the payload has it: Meta puts it on some of the statuses of a message, so the one furthest
   * along can be without it. Meta charges for a message when its `type` is `regular`, and only when it is delivered.
   * To add up what messages cost, count each such `id` once (in a group, once for each participant), and only when a
   * `delivered` or `read` has come.
   * https://developers.facebook.com/documentation/business-messaging/whatsapp/groups/pricing#how-read-and-delivered-message-status-webhooks-are-processed
   */
  pricing:
    | {
        /** Meta plans to deprecate this one; `type` and `category` together say the same. */
        billable: boolean | undefined;
        pricingModel: string | undefined;
        type: string | undefined;
        category: string | undefined;
        /** Why a service message is free: `free_tier` or `paid_exempt`. */
        subtype: string | undefined;
      }
    | undefined;
  /** `biz_opaque_callback_data`, when it was set on the send request. */
  callbackData: string | undefined;
  /** `metadata.phone_number_id` of the number that sent the message ('' if absent). */
  phoneNumberId: string;
  /** `metadata.display_phone_number` ('' if absent). */
  displayPhoneNumber: string;
  raw: unknown;
}

/** An item the parser could not use at all (no id, bad timestamp). Reported, never thrown. */
export interface SkippedWebhookItem {
  /** For example `entry[0].changes[1].value.messages[2]`. */
  path: string;
  reason: string;
}

export interface WebhookEvents {
  messages: IncomingMessage[];
  statuses: MessageStatusEvent[];
  errors: WebhookErrorEvent[];
  skipped: SkippedWebhookItem[];
}

// ---------------------------------------------------------------------------------------------
// Small safe readers. Only own properties are read, so a payload cannot reach the prototype chain.
// ---------------------------------------------------------------------------------------------

type Rec = Record<string, unknown>;

function isRec(v: unknown): v is Rec {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}
function get(o: Rec, key: string): unknown {
  return Object.hasOwn(o, key) ? o[key] : undefined;
}
function str(v: unknown): string | undefined {
  return typeof v === 'string' ? v : undefined;
}
function num(v: unknown): number | undefined {
  return typeof v === 'number' && Number.isFinite(v) ? v : undefined;
}
function bool(v: unknown): boolean | undefined {
  return typeof v === 'boolean' ? v : undefined;
}
function recs(v: unknown): Rec[] {
  return Array.isArray(v) ? v.filter(isRec) : [];
}
function sub(o: Rec, key: string): Rec | undefined {
  const v = get(o, key);
  return isRec(v) ? v : undefined;
}
/** Unix seconds as a digit string (the documented form) or a number. */
function epoch(v: unknown): Date | undefined {
  const digits = typeof v === 'number' ? String(v) : v;
  // 12 digits are always a date that JavaScript can hold.
  return typeof digits === 'string' && /^\d{1,12}$/.test(digits) ? new Date(Number(digits) * 1000) : undefined;
}

function errorDetail(e: Rec): WebhookErrorDetail {
  return {
    code: num(get(e, 'code')),
    title: str(get(e, 'title')),
    message: str(get(e, 'message')),
    details: str(get(sub(e, 'error_data') ?? {}, 'details')),
    href: str(get(e, 'href'))
  };
}
function errorDetails(v: unknown): WebhookErrorDetail[] {
  return recs(v).map(errorDetail);
}

// ---------------------------------------------------------------------------------------------
// Message parsing
// ---------------------------------------------------------------------------------------------

interface ValueContext {
  phoneNumberId: string;
  displayPhoneNumber: string;
  /** Contacts indexed once per value, so lookups stay linear on a large payload. */
  byWaId: Map<string, Rec>;
  byUserId: Map<string, Rec>;
  /** The only contact, when the value has one contact and one message, and no status whose contact it could be. */
  onlyContact: Rec | undefined;
}

/** The entry of `contacts` that describes the sender. */
function senderContact(from: string | undefined, userId: string | undefined, ctx: ValueContext): Rec | undefined {
  const known =
    (userId !== undefined ? ctx.byUserId.get(userId) : undefined) ??
    (from !== undefined ? ctx.byWaId.get(from) : undefined);
  if (known || !ctx.onlyContact) return known;
  // `from` and `wa_id` may differ, as in the payload of Meta's get-started page, and that payload has no
  // user ids. With one contact, one message and no status there is no doubt, unless both have a user id.
  const other = str(get(ctx.onlyContact, 'user_id'));
  return userId !== undefined && other !== undefined ? undefined : ctx.onlyContact;
}

function adReferral(r: Rec): AdReferral {
  return {
    sourceType: str(get(r, 'source_type')),
    sourceId: str(get(r, 'source_id')),
    sourceUrl: str(get(r, 'source_url')),
    headline: str(get(r, 'headline')),
    body: str(get(r, 'body')),
    mediaType: str(get(r, 'media_type')),
    imageUrl: str(get(r, 'image_url')),
    videoUrl: str(get(r, 'video_url')),
    thumbnailUrl: str(get(r, 'thumbnail_url')),
    ctwaClid: str(get(r, 'ctwa_clid')),
    ref: str(get(r, 'ref')),
    welcomeText: str(get(sub(r, 'welcome_message') ?? {}, 'text'))
  };
}

function unsupported(base: IncomingMessageBase, m: Rec, originalType: string | undefined): IncomingUnsupportedMessage {
  return { ...base, type: 'unsupported', originalType, errors: errorDetails(get(m, 'errors')) };
}

function mediaFields(obj: Rec): IncomingMediaFields | undefined {
  const mediaId = str(get(obj, 'id'));
  if (mediaId === undefined || mediaId === '') return undefined;
  return {
    mediaId,
    mimeType: str(get(obj, 'mime_type')),
    sha256: str(get(obj, 'sha256')),
    caption: str(get(obj, 'caption')),
    filename: str(get(obj, 'filename')),
    url: str(get(obj, 'url'))
  };
}

function contactCard(c: Rec): SharedContactCard {
  const name = sub(c, 'name') ?? {};
  const org = sub(c, 'org') ?? {};
  return {
    origin: str(get(c, 'origin')),
    vcard: str(get(c, 'vcard')),
    formattedName: str(get(name, 'formatted_name')),
    firstName: str(get(name, 'first_name')),
    middleName: str(get(name, 'middle_name')),
    lastName: str(get(name, 'last_name')),
    prefix: str(get(name, 'prefix')),
    suffix: str(get(name, 'suffix')),
    birthday: str(get(c, 'birthday')),
    company: str(get(org, 'company')),
    department: str(get(org, 'department')),
    title: str(get(org, 'title')),
    phones: recs(get(c, 'phones')).map((p) => ({
      phone: str(get(p, 'phone')),
      waId: str(get(p, 'wa_id')),
      type: str(get(p, 'type'))
    })),
    emails: recs(get(c, 'emails')).map((e) => ({ email: str(get(e, 'email')), type: str(get(e, 'type')) })),
    urls: recs(get(c, 'urls')).map((u) => ({ url: str(get(u, 'url')), type: str(get(u, 'type')) })),
    addresses: recs(get(c, 'addresses')).map((a) => ({
      street: str(get(a, 'street')),
      city: str(get(a, 'city')),
      state: str(get(a, 'state')),
      zip: str(get(a, 'zip')),
      country: str(get(a, 'country')),
      countryCode: str(get(a, 'country_code')),
      type: str(get(a, 'type'))
    })),
    raw: c
  };
}

function parseMessage(m: Rec, ctx: ValueContext): IncomingMessage | string {
  const id = str(get(m, 'id'));
  if (id === undefined || id === '') return 'message has no id';
  const timestamp = epoch(get(m, 'timestamp'));
  if (timestamp === undefined) return 'message has no valid timestamp';
  const from = str(get(m, 'from'));
  const userId = str(get(m, 'from_user_id'));
  const contact = senderContact(from, userId, ctx) ?? {};
  const profile = sub(contact, 'profile') ?? {};
  const context = sub(m, 'context') ?? {};
  const product = sub(context, 'referred_product');
  const referral = sub(m, 'referral');
  const frequentlyForwarded = get(context, 'frequently_forwarded') === true;
  const base: IncomingMessageBase = {
    id,
    from,
    userId,
    waId: str(get(contact, 'wa_id')),
    groupId: str(get(m, 'group_id')),
    timestamp,
    phoneNumberId: ctx.phoneNumberId,
    displayPhoneNumber: ctx.displayPhoneNumber,
    contactName: str(get(profile, 'name')),
    username: str(get(profile, 'username')),
    identityKeyHash: str(get(contact, 'identity_key_hash')),
    replyTo: str(get(context, 'id')),
    forwarded: frequentlyForwarded || get(context, 'forwarded') === true,
    frequentlyForwarded,
    referredProduct: product && {
      catalogId: str(get(product, 'catalog_id')),
      productRetailerId: str(get(product, 'product_retailer_id'))
    },
    referral: referral && adReferral(referral),
    raw: m
  };
  // Most of Meta's samples of the answer to a call permission request have no `type`:
  // https://developers.facebook.com/documentation/business-messaging/whatsapp/calling/user-call-permissions
  const typeName = str(get(m, 'type')) ?? (sub(m, 'interactive') ? 'interactive' : undefined);

  switch (typeName) {
    case 'text': {
      const body = str(get(sub(m, 'text') ?? {}, 'body'));
      return body === undefined ? unsupported(base, m, typeName) : { ...base, type: 'text', body };
    }
    case 'image':
    case 'video':
    case 'audio':
    case 'document':
    case 'sticker': {
      const obj = sub(m, typeName);
      const media = obj ? mediaFields(obj) : undefined;
      if (!obj || !media) return unsupported(base, m, typeName);
      if (typeName === 'image') return { ...base, ...media, type: 'image' };
      if (typeName === 'video') return { ...base, ...media, type: 'video' };
      if (typeName === 'document') return { ...base, ...media, type: 'document' };
      if (typeName === 'audio') return { ...base, ...media, type: 'audio', voice: bool(get(obj, 'voice')) };
      return { ...base, ...media, type: 'sticker', animated: bool(get(obj, 'animated')) };
    }
    case 'location': {
      const loc = sub(m, 'location');
      const latitude = loc ? num(get(loc, 'latitude')) : undefined;
      const longitude = loc ? num(get(loc, 'longitude')) : undefined;
      if (!loc || latitude === undefined || longitude === undefined) return unsupported(base, m, typeName);
      return {
        ...base,
        type: 'location',
        latitude,
        longitude,
        name: str(get(loc, 'name')),
        address: str(get(loc, 'address')),
        url: str(get(loc, 'url'))
      };
    }
    case 'contacts': {
      const raw = get(m, 'contacts');
      if (!Array.isArray(raw)) return unsupported(base, m, typeName);
      return { ...base, type: 'contacts', contacts: recs(raw).map(contactCard) };
    }
    case 'interactive': {
      const inter = sub(m, 'interactive');
      const kind = inter ? str(get(inter, 'type')) : undefined;
      if (inter && (kind === 'button_reply' || kind === 'list_reply')) {
        const r = sub(inter, kind);
        const rid = r ? str(get(r, 'id')) : undefined;
        const title = r ? str(get(r, 'title')) : undefined;
        if (r && rid !== undefined && title !== undefined) {
          return {
            ...base,
            type: 'interactive',
            replyType: kind,
            reply: { id: rid, title, description: str(get(r, 'description')) }
          };
        }
      }
      // Other interactive types (such as `product`) and malformed replies stay unsupported.
      return unsupported(base, m, kind ?? typeName);
    }
    case 'button': {
      const b = sub(m, 'button');
      const payload = b ? str(get(b, 'payload')) : undefined;
      const text = b ? str(get(b, 'text')) : undefined;
      if (payload === undefined || text === undefined) return unsupported(base, m, typeName);
      return { ...base, type: 'button', payload, text };
    }
    case 'reaction': {
      const r = sub(m, 'reaction');
      const messageId = r ? str(get(r, 'message_id')) : undefined;
      if (!r || messageId === undefined) return unsupported(base, m, typeName);
      const emoji = str(get(r, 'emoji'));
      return { ...base, type: 'reaction', messageId, emoji: emoji === '' ? undefined : emoji };
    }
    case 'order': {
      const o = sub(m, 'order');
      const items = o ? get(o, 'product_items') : undefined;
      // An order that lost its items must not look like an empty one.
      if (!o || !Array.isArray(items)) return unsupported(base, m, typeName);
      return {
        ...base,
        type: 'order',
        catalogId: str(get(o, 'catalog_id')),
        text: str(get(o, 'text')),
        items: recs(items).map((p) => ({
          productRetailerId: str(get(p, 'product_retailer_id')),
          quantity: num(get(p, 'quantity')),
          itemPrice: num(get(p, 'item_price')),
          currency: str(get(p, 'currency'))
        }))
      };
    }
    case 'system': {
      const s = sub(m, 'system');
      if (!s) return unsupported(base, m, typeName);
      return {
        ...base,
        type: 'system',
        body: str(get(s, 'body')),
        systemType: str(get(s, 'type')),
        newWaId: str(get(s, 'wa_id')),
        newUserId: str(get(s, 'user_id')),
        previousUserId: str(get(s, 'previous_user_id'))
      };
    }
    case 'unsupported': {
      const u = sub(m, 'unsupported');
      return unsupported(base, m, (u ? str(get(u, 'type')) : undefined) ?? typeName);
    }
    default:
      return unsupported(base, m, typeName);
  }
}

function parseStatus(s: Rec, ctx: ValueContext): MessageStatusEvent | string {
  const id = str(get(s, 'id'));
  if (id === undefined || id === '') return 'status has no id';
  const status = str(get(s, 'status'));
  if (status === undefined || status === '') return 'status has no status string';
  const timestamp = epoch(get(s, 'timestamp'));
  if (timestamp === undefined) return 'status has no valid timestamp';
  const recipientId = str(get(s, 'recipient_id'));
  const recipientUserId = str(get(s, 'recipient_user_id'));
  const participantId = str(get(s, 'recipient_participant_id'));
  const participantUserId = str(get(s, 'recipient_participant_user_id'));
  const contact =
    ctx.byUserId.get(participantUserId ?? recipientUserId ?? '') ?? ctx.byWaId.get(participantId ?? recipientId ?? '');
  const profile = sub(contact ?? {}, 'profile') ?? {};
  const conv = sub(s, 'conversation');
  const origin = conv ? sub(conv, 'origin') : undefined;
  // Meta's examples of group statuses that cover several participants put `pricing` in `conversation`.
  const pricing = sub(s, 'pricing') ?? (conv ? sub(conv, 'pricing') : undefined);
  return {
    id,
    recipientId,
    recipientUserId,
    recipientType: str(get(s, 'recipient_type')),
    participantId,
    participantUserId,
    contactName: str(get(profile, 'name')),
    username: str(get(profile, 'username')),
    identityKeyHash: str(get(s, 'recipient_identity_key_hash')),
    status,
    timestamp,
    errors: Array.isArray(get(s, 'errors')) ? errorDetails(get(s, 'errors')) : undefined,
    conversation: conv
      ? {
          id: str(get(conv, 'id')),
          expiresAt: epoch(get(conv, 'expiration_timestamp')),
          originType: origin ? str(get(origin, 'type')) : undefined
        }
      : undefined,
    pricing: pricing
      ? {
          billable: bool(get(pricing, 'billable')),
          pricingModel: str(get(pricing, 'pricing_model')),
          type: str(get(pricing, 'type')),
          category: str(get(pricing, 'category')),
          subtype: str(get(pricing, 'subtype'))
        }
      : undefined,
    callbackData: str(get(s, 'biz_opaque_callback_data')),
    phoneNumberId: ctx.phoneNumberId,
    displayPhoneNumber: ctx.displayPhoneNumber,
    raw: s
  };
}

/**
 * Turns a parsed webhook body into messages, statuses and errors.
 *
 * Shape: https://developers.facebook.com/documentation/business-messaging/whatsapp/webhooks/reference/messages
 * (`object: 'whatsapp_business_account'`, `entry[].changes[]` with `field: 'messages'`).
 *
 * - Throws WebhookVerificationError only when the payload is not an object or its `object` is not
 *   `whatsapp_business_account`.
 * - Never throws on anything else: a malformed entry, change or item is left out and listed in
 *   `skipped`; an unknown or malformed message type becomes an `unsupported` message.
 * - Changes with a `field` other than `messages`, such as `message_template_status_update`, are ignored
 *   and not listed in `skipped`. So is what Meta can put beside the lists of messages, statuses and errors:
 *   `user_actions` (https://developers.facebook.com/documentation/business-messaging/whatsapp/marketing-messages/track-click-events and https://developers.facebook.com/documentation/business-messaging/whatsapp/marketing-messages/track-landing-page-views) and `conversation_context`
 *   (https://developers.facebook.com/documentation/business-messaging/whatsapp/conversation-routing/conversation-context). For those use `verifySignature` and read the raw body yourself.
 * - This does not check a signature. Use `verifyWebhook` for a raw request. A webhook can arrive
 *   more than once: see `IncomingMessageBase.id` and `MessageStatusEvent.id` for the keys to use.
 */
export function parseWebhook(payload: unknown): WebhookEvents {
  if (typeof payload === 'string' || types.isUint8Array(payload) || types.isAnyArrayBuffer(payload)) {
    throw new WebhookVerificationError('parseWebhook takes the object that JSON.parse gives, not the raw body');
  }
  if (!isRec(payload) || get(payload, 'object') !== 'whatsapp_business_account') {
    throw new WebhookVerificationError('not a WhatsApp Business Account webhook payload');
  }
  const out: WebhookEvents = { messages: [], statuses: [], errors: [], skipped: [] };
  const entries = get(payload, 'entry');
  if (!Array.isArray(entries)) {
    out.skipped.push({ path: 'entry', reason: 'entry is not an array' });
    return out;
  }
  entries.forEach((entry: unknown, ei) => {
    if (!isRec(entry)) {
      out.skipped.push({ path: `entry[${ei}]`, reason: 'entry is not an object' });
      return;
    }
    const changes = get(entry, 'changes');
    if (!Array.isArray(changes)) {
      out.skipped.push({ path: `entry[${ei}].changes`, reason: 'changes is not an array' });
      return;
    }
    changes.forEach((change: unknown, ci) => {
      const path = `entry[${ei}].changes[${ci}]`;
      if (!isRec(change)) {
        out.skipped.push({ path, reason: 'change is not an object' });
        return;
      }
      const field = get(change, 'field');
      if (typeof field !== 'string') out.skipped.push({ path, reason: 'change has no field' });
      if (field !== 'messages') return;
      const value = sub(change, 'value');
      if (!value) {
        out.skipped.push({ path: `${path}.value`, reason: 'value is not an object' });
        return;
      }
      const metadata = sub(value, 'metadata');
      const messages = get(value, 'messages');
      const statuses = get(value, 'statuses');
      const contacts = recs(get(value, 'contacts'));
      const byWaId = new Map<string, Rec>();
      const byUserId = new Map<string, Rec>();
      for (const c of contacts) {
        const w = str(get(c, 'wa_id'));
        const u = str(get(c, 'user_id'));
        if (w !== undefined && !byWaId.has(w)) byWaId.set(w, c);
        if (u !== undefined && !byUserId.has(u)) byUserId.set(u, c);
      }
      const isOnly = contacts.length === 1 && Array.isArray(messages) && messages.length === 1 && recs(statuses).length === 0;
      const ctx: ValueContext = {
        phoneNumberId: (metadata ? str(get(metadata, 'phone_number_id')) : undefined) ?? '',
        displayPhoneNumber: (metadata ? str(get(metadata, 'display_phone_number')) : undefined) ?? '',
        byWaId,
        byUserId,
        onlyContact: isOnly ? contacts[0] : undefined
      };
      /** Parses each item of one list. `parse` returns the event, or the reason it cannot be used. */
      const collect = <T>(name: string, list: unknown, into: T[], parse: (item: Rec) => T | string): void => {
        if (list === undefined || list === null) return;
        const listPath = `${path}.value.${name}`;
        if (!Array.isArray(list)) {
          out.skipped.push({ path: listPath, reason: `${name} is not an array` });
          return;
        }
        list.forEach((item: unknown, i) => {
          const parsed = isRec(item) ? parse(item) : 'item is not an object';
          if (typeof parsed === 'string') out.skipped.push({ path: `${listPath}[${i}]`, reason: parsed });
          else into.push(parsed);
        });
      };
      collect('messages', messages, out.messages, (m) => parseMessage(m, ctx));
      collect('statuses', statuses, out.statuses, (s) => parseStatus(s, ctx));
      collect('errors', get(value, 'errors'), out.errors, (e) => ({
        ...errorDetail(e),
        phoneNumberId: ctx.phoneNumberId,
        displayPhoneNumber: ctx.displayPhoneNumber,
        raw: e
      }));
    });
  });
  return out;
}

// ---------------------------------------------------------------------------------------------
// Verification
// ---------------------------------------------------------------------------------------------

/** One query value as text. A query parser can also give arrays and nested objects (`?a[b]=c`). */
function queryValue(query: Record<string, unknown> | ValueReader, name: string): string | undefined {
  const value = isReader(query) ? query.get(name) : get(query ?? {}, name);
  return str(Array.isArray(value) ? value[0] : value);
}

/**
 * Answers the verification request Meta sends (GET) when you configure the webhook.
 * https://developers.facebook.com/docs/graph-api/webhooks/getting-started
 *
 * `hub.mode` must be `subscribe` and `hub.verify_token` must equal your verify token. Returns the
 * value of `hub.challenge`, which you send back as the response body with status 200. The docs
 * note that PHP rewrites dots to underscores, so `hub_mode` style names are accepted too.
 * `query` is the parsed query string: a plain object such as Express's `req.query`, or a
 * `URLSearchParams`. Spaces and line breaks around the token are ignored, as in verifySignature.
 *
 * Throws ConfigurationError for a blank verifyToken (fail closed) and WebhookVerificationError
 * for a wrong mode, wrong token or missing challenge.
 */
export function verifySubscription(
  // The last form is for a query that a framework types with an interface or a class.
  query: Record<string, unknown> | ValueReader | { 'hub.mode'?: unknown; 'hub.verify_token'?: unknown; 'hub.challenge'?: unknown },
  verifyToken: string
): string {
  checkSetting('verifyToken', verifyToken, 'must not be blank');
  const pick = (name: string): string | undefined =>
    queryValue(query, `hub.${name}`) ?? queryValue(query, `hub_${name}`);
  const mode = pick('mode');
  if (mode === undefined) {
    throw new WebhookVerificationError(
      'hub.mode is missing: give the parsed query, such as req.query or url.searchParams. If you do, somebody else opened the address, or a server on the way removed the query'
    );
  }
  if (mode !== 'subscribe') throw new WebhookVerificationError('hub.mode is not "subscribe"');
  const token = pick('verify_token');
  // Both sides are hashed first so the comparison does not reveal the token length.
  const digest = (s: string): string => createHash('sha256').update(s, 'utf8').digest('hex');
  if (token === undefined || !safeEqual(digest(token.trim()), digest(verifyToken.trim()))) {
    throw new WebhookVerificationError('verify token does not match');
  }
  const challenge = pick('challenge');
  if (challenge === undefined || challenge === '') {
    throw new WebhookVerificationError('hub.challenge is missing, or not text as in the address');
  }
  return challenge;
}

/**
 * Reads the raw body of a webhook request of `node:http`, for verifyWebhook. Behind a framework use what it has for
 * raw bodies. Throws WebhookVerificationError for an empty body, and for one of more than `maxBytes` bytes, without
 * reading the rest: answer with the header `Connection: close` then, or the sender can keep the connection open.
 *
 * Anyone can call the URL of a webhook, and the signature can only be checked once the body has been read. The default
 * limit of 4 MB leaves room for the 3 MB that Meta's webhooks can have:
 * https://developers.facebook.com/documentation/business-messaging/whatsapp/webhooks/overview
 */
export async function readRawBody(request: AsyncIterable<Uint8Array | string>, maxBytes = 4 * 1024 * 1024): Promise<Buffer> {
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1) throw new ConfigurationError('maxBytes must be a whole number from 1');
  if (typeof (request as Partial<typeof request> | null | undefined)?.[Symbol.asyncIterator] !== 'function') {
    throw new WebhookVerificationError(
      'the webhook body cannot be read: give the request itself, as node:http gives it, and not its body. Behind a framework, give verifyWebhook the raw body that the framework has'
    );
  }
  // Node destroys a request when a loop over it ends early, and then req.socket is null for whoever handles the error.
  const { iterator } = request as { iterator?: unknown };
  const chunks: typeof request = typeof iterator === 'function' ? iterator.call(request, { destroyOnReturn: false }) : request;
  // One buffer that grows: a list of chunks can take hundreds of times the size of the body.
  let buffer = Buffer.alloc(0);
  let size = 0;
  for await (const chunk of chunks) {
    const bytes = typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk;
    const end = size + bytes.length;
    if (end > maxBytes) throw new WebhookVerificationError(`the webhook body is larger than ${maxBytes} bytes`);
    if (end > buffer.length) buffer = Buffer.concat([buffer], Math.min(2 * end, maxBytes));
    buffer.set(bytes, size);
    size = end;
  }
  if (size === 0) {
    throw new WebhookVerificationError('the webhook body is empty: if Meta sent this, something has read it before, such as express.json()');
  }
  return buffer.subarray(0, size);
}

/**
 * Checks the `X-Hub-Signature-256` header of an event notification.
 * https://developers.facebook.com/docs/graph-api/webhooks/getting-started
 *
 * The header is `sha256=` followed by the HMAC-SHA256 of the raw request body, keyed with the app
 * secret, as hex. Pass the body exactly as received (bytes or string), before any JSON parsing, and the
 * header as your server gives it: `req.headers['x-hub-signature-256']` in Node and Express, or
 * `request.headers.get('x-hub-signature-256')` of a Fetch request.
 * Spaces and line breaks around the secret are ignored, as a secret read from a file often ends in one.
 * The comparison is constant time. Returns false for a missing or malformed header, and for a body
 * that is neither text nor bytes.
 *
 * Case: the docs do not state the hex case. Meta sends lowercase; this function also accepts
 * uppercase hex, which it lowercases before it compares, and so loses no strength. The `sha256=`
 * prefix must be lowercase.
 *
 * Throws ConfigurationError for a blank appSecret and never returns true in that case.
 */
export function verifySignature(
  rawBody: RawBody,
  signatureHeader: string | string[] | null | undefined,
  appSecret: string
): boolean {
  checkSetting('appSecret', appSecret, 'must not be blank');
  const header: unknown = Array.isArray(signatureHeader) ? signatureHeader[0] : signatureHeader;
  if (typeof header !== 'string') return false;
  const match = /^sha256=([0-9a-fA-F]{64})$/.exec(header.trim());
  if (!match || match[1] === undefined) return false;
  const body = bodyBytes(rawBody);
  if (body === undefined) return false;
  const expected = createHmac('sha256', appSecret.trim()).update(body).digest('hex');
  return safeEqual(match[1].toLowerCase(), expected);
}

/**
 * Verifies and parses one event notification (POST) in a single step: checks
 * `X-Hub-Signature-256` against the raw body, runs JSON.parse on that same raw body, then
 * parseWebhook. Throws WebhookVerificationError for a bad or missing signature, a body that is not
 * raw text or bytes, a body that is not JSON, or a payload that is not a WhatsApp webhook;
 * ConfigurationError for a blank appSecret. `headers` is a plain object or a Fetch `Headers` object.
 *
 * Reply 200 quickly. A webhook can arrive more than once, and only the `messages` field is parsed (see
 * parseWebhook).
 */
export function verifyWebhook(request: { body: RawBody; headers: HeadersSource }, appSecret: string): WebhookEvents {
  const signature = getHeader(request.headers, 'x-hub-signature-256');
  const verified = verifySignature(request.body, signature, appSecret);
  const body = bodyBytes(request.body);
  if (body === undefined) {
    // The usual cause is a JSON body parser that ran first, or a request without a body.
    throw new WebhookVerificationError(
      `the webhook body must be the raw text or bytes as received, got ${request.body === null ? 'null' : typeof request.body}`
    );
  }
  if (!verified) {
    throw new WebhookVerificationError(
      'invalid or missing X-Hub-Signature-256: if Meta sent this, the app secret is wrong, the body is not as it was received, or the header is not among the headers given'
    );
  }
  let payload: unknown;
  try {
    payload = JSON.parse(body.toString('utf8'));
  } catch (err) {
    throw new WebhookVerificationError('webhook body is not valid JSON', { cause: err });
  }
  return parseWebhook(payload);
}
