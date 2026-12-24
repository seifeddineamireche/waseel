/** Whether a class that extends an error defines a `name` itself, such as a getter. */
function definesName(prototype: object | null): boolean {
  if (prototype === null || prototype === Error.prototype) return false;
  const own = Object.getOwnPropertyDescriptor(prototype, 'name');
  // "Error" is a copy of the name of Error.prototype, which vitest makes when it spies on a package.
  return (own !== undefined && own.value !== 'Error') || definesName(Object.getPrototypeOf(prototype) as object | null);
}

export class WaseelError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    // A getter of yours would refuse the assignment. It is not even read here: it can use fields that do not exist yet.
    if (!definesName(new.target.prototype as object)) this.name = NAMES.get(new.target) ?? new.target.name;
  }
}

/**
 * A setting is missing or malformed: an option of the client, `timeoutMs`, a secret or verify token, the limit of
 * readRawBody, `defaultCountryCode`, or keyword rules that cannot work. Also a media file on a host that is not allowed.
 */
export class ConfigurationError extends WaseelError {}

/**
 * What was given to a method is invalid, for example a button title that is too long, a phone number, an id,
 * a date, the `maxBytes` of a download, or `pageSize`. `issues` lists every problem. Nothing was sent.
 */
export class MessageInputError extends WaseelError {
  readonly issues: string[];
  constructor(issues: string[]) {
    super(`Invalid message: ${issues.join('; ')}`);
    this.issues = issues;
  }
}

/**
 * The Graph API answered with an error, or no complete answer arrived, or a file is larger than `maxBytes`.
 * Meta advises to build error handling on `code` and `details`:
 * https://developers.facebook.com/documentation/business-messaging/whatsapp/support/error-codes
 */
export class WhatsAppApiError extends WaseelError {
  /** HTTP status, or 0 after a network error or a timeout. */
  readonly status: number;
  /**
   * `error.code`, such as 131047. Without it Meta did not clearly refuse the message: the connection broke
   * or the time ran out, a server on the way failed, or the answer had no message id. The message may have
   * been sent, so if you send it again it can arrive twice. A file larger than `maxBytes` has none either.
   */
  readonly code: number | undefined;
  /** `error.error_subcode`. Meta calls it deprecated and does not return it from v16.0 on. */
  readonly subcode: number | undefined;
  /** `error.fbtrace_id`, which Meta's support asks for. */
  readonly fbtraceId: string | undefined;
  /**
   * The likely reason, and often how to fix it: `error.error_data.details`, or `error.error_user_msg` when Meta
   * gives only that. Also part of `message`.
   */
  readonly details: string | undefined;
  /** The answer: parsed when it is JSON, else its text. It can hold phone numbers. */
  readonly body: unknown;
  constructor(
    status: number,
    message: string,
    details: {
      code?: number | undefined;
      subcode?: number | undefined;
      fbtraceId?: string | undefined;
      details?: string | undefined;
      body?: unknown;
    } = {},
    options?: { cause?: unknown }
  ) {
    super(message, options);
    this.status = status;
    this.code = details.code;
    this.subcode = details.subcode;
    this.fbtraceId = details.fbtraceId;
    this.details = details.details;
    this.body = details.body;
  }
}

/** A webhook failed its signature or verify-token check, is too large, or is not a WhatsApp webhook. */
export class WebhookVerificationError extends WaseelError {}

/** Written out, because a minifier renames classes. A class of yours that extends one of these has its own name. */
const NAMES = new Map<unknown, string>([
  [WaseelError, 'WaseelError'],
  [ConfigurationError, 'ConfigurationError'],
  [MessageInputError, 'MessageInputError'],
  [WhatsAppApiError, 'WhatsAppApiError'],
  [WebhookVerificationError, 'WebhookVerificationError']
]);
