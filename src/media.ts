import { randomUUID } from 'node:crypto';
import { types } from 'node:util';
import { asRecord, checkRequiredText } from './checks.js';
import { ConfigurationError, MessageInputError } from './errors.js';
import type { Bytes, EncodedBody } from './http.js';

/*
 * Media of the Cloud API: upload, look up, download and delete.
 * https://developers.facebook.com/documentation/business-messaging/whatsapp/business-phone-numbers/media
 */

/** A file to upload. */
export interface UploadMediaInput {
  /** The content of the file, such as the Buffer that readFile() gives. */
  data: Uint8Array | ArrayBuffer | Blob;
  /**
   * MIME type of the content, such as `image/jpeg`. Meta lists the types it supports:
   * https://developers.facebook.com/documentation/business-messaging/whatsapp/business-phone-numbers/media#supported-media-types
   */
  mimeType: string;
  /** Name of the file, with the extension of its type, such as `menu.pdf`. */
  filename: string;
}

export interface UploadedMedia {
  /** Give it to sendMedia as `id`. Meta keeps the file for 30 days. */
  id: string;
  /** The parsed response body. */
  raw: unknown;
}

/** What Meta knows about a media id. It can be given to downloadMedia as it is. */
export interface MediaInfo {
  mediaId: string;
  /** Download address. It works for 5 minutes, and only with the access token. */
  url: string;
  mimeType: string | undefined;
  /** SHA-256 hash of the file, as received. Meta does not say how it is encoded here. */
  sha256: string | undefined;
  /** In bytes. */
  fileSize: number | undefined;
  /** The parsed response body. */
  raw: unknown;
}

/** An incoming image, video, audio, document or sticker message, or the result of getMedia. */
export interface MediaSource {
  mediaId: string;
  /** null is for a message that you kept in a database. */
  url?: string | null | undefined;
  /** The number that has the media. An incoming message says which. Default: the one of the client. */
  phoneNumberId?: string | null | undefined;
}

export interface MediaTransferOptions {
  /**
   * Timeout of each request in milliseconds, in place of the client's `timeoutMs`: a large file can take longer.
   * A download can need three requests, when the address has expired. Node's own `fetch` gives up an upload
   * after 5 minutes, also when this is longer: see the README.
   */
  timeoutMs?: number | undefined;
}

export interface DownloadMediaOptions extends MediaTransferOptions {
  /** A larger file is refused with WhatsAppApiError. Default: 104857600 (100 MB), the largest that Meta passes on from a user. */
  maxBytes?: number | undefined;
}

export interface DownloadedMedia {
  /** The content of the file, a Uint8Array. */
  data: Bytes;
  /** The `Content-Type` of the answer. It can have parameters: a voice message is `audio/ogg; codecs=opus`. */
  mimeType: string | undefined;
}

/** The page gives sizes in MB without defining the unit. This is the larger reading, so no file that Meta accepts is refused. */
const MB = 1024 * 1024;
/** Largest file of each kind, in MB. Any other type is a document. */
const MAX_UPLOAD_MB = new Map([
  ['image', 5],
  ['audio', 16],
  ['video', 16]
]);
const MAX_DOCUMENT_MB = 100;
export const DEFAULT_MAX_DOWNLOAD_BYTES = 100 * MB;

/** The host in every media URL of Meta's webhook pages, such as `webhooks/reference/messages/image`. */
const META_MEDIA_HOST = 'lookaside.fbsbx.com';

/** Names the mistake when the file is given alone, or its parts one by one. */
export function checkUploadInput(input: unknown): void {
  if (input && (asRecord(input) === undefined || types.isUint8Array(input) || types.isAnyArrayBuffer(input) || input instanceof Blob)) {
    throw new MessageInputError(['uploadMedia takes one object: { data, mimeType, filename }']);
  }
}

/** The body of an upload request, or MessageInputError with every problem of the input. */
export async function uploadBody(input: UploadMediaInput): Promise<EncodedBody> {
  const { data, mimeType, filename } = (input ?? {}) as Partial<UploadMediaInput>;
  const issues: string[] = [];
  let size: number | undefined;
  if (data instanceof Blob) size = data.size;
  else if (types.isUint8Array(data) || types.isAnyArrayBuffer(data)) size = data.byteLength;
  if (size === undefined) issues.push('data must be a Uint8Array (such as a Buffer), an ArrayBuffer or a Blob');
  if (size === 0) issues.push('data is empty');
  if (typeof mimeType !== 'string' || !/^[a-z]+\/[\w.+-]+(?:[ \t]*;[\x20-\x7E]*)?$/i.test(mimeType)) {
    issues.push('mimeType must be a MIME type such as image/jpeg');
  } else {
    const max = MAX_UPLOAD_MB.get(mimeType.toLowerCase().split('/')[0] as string) ?? MAX_DOCUMENT_MB;
    if (size !== undefined && size > max * MB) issues.push(`data is ${size} bytes, the maximum for ${mimeType} is ${max} MB`);
  }
  checkRequiredText(issues, 'filename', filename);
  if (issues.length > 0) throw new MessageInputError(issues);
  // Written out here, because a `fetch` that is not Node's may not know the global FormData class: the one of
  // the npm package undici 7 sends the text "[object FormData]" in its place.
  const boundary = `waseel-${randomUUID()}`;
  const part = (name: string, content: string): string => `--${boundary}\r\nContent-Disposition: form-data; name="${name}"${content}`;
  // The page lists `type` as required, and its example gives the type only with the file. So both.
  const beforeFile = [
    part('messaging_product', '\r\n\r\nwhatsapp\r\n'),
    part('type', `\r\n\r\n${mimeType}\r\n`),
    // Browsers write a quote or a line break of a file name in this way too.
    part('file', `; filename="${(filename as string).replace(/["\r\n]/g, encodeURIComponent)}"\r\nContent-Type: ${mimeType}\r\n\r\n`)
  ];
  try {
    // Read here first, because Bun leaves a Blob of a file out when it is joined to other parts.
    const content = data instanceof Blob ? await data.arrayBuffer() : (data as Uint8Array<ArrayBuffer>);
    const form = new Blob([...beforeFile, content, `\r\n--${boundary}--\r\n`]);
    return { type: `multipart/form-data; boundary=${boundary}`, bytes: new Uint8Array(await form.arrayBuffer()) };
  } catch (err) {
    // A Blob of a file that was changed or removed.
    throw new MessageInputError([`data could not be read: ${(err as Error).message}`]);
  }
}

/** It becomes part of a URL path, so it may not hold "/", "." or "?". The id of a message has a "." and is refused too. */
export function isMediaId(value: unknown): value is string {
  return typeof value === 'string' && /^[\w-]+$/.test(value);
}

export function checkMediaId(issues: string[], mediaId: unknown): void {
  if (!isMediaId(mediaId)) issues.push('mediaId must be the id of the media: letters, digits, - and _ only');
}

/** The origins that may receive the access token in a download. The client adds the one of its `baseUrl`. */
export function mediaOrigins(mediaHosts: unknown): Set<string> {
  const origins = new Set([`https://${META_MEDIA_HOST}`]);
  if (mediaHosts === undefined) return origins;
  if (!Array.isArray(mediaHosts)) throw new ConfigurationError('mediaHosts must be a list of host names');
  for (const host of mediaHosts) {
    const url = typeof host === 'string' && URL.canParse(`https://${host}`) ? new URL(`https://${host}`) : undefined;
    if (url === undefined || url.host !== host.toLowerCase() || host.includes('*')) {
      throw new ConfigurationError('mediaHosts must be a list of host names, such as "media.example.com"');
    }
    origins.add(url.origin);
  }
  return origins;
}

/**
 * The request carries the access token, so an address anywhere else is refused. The error names only the
 * host. Request the address that this returns: a custom `fetch` could read an odd one in another way.
 */
export function checkMediaUrl(url: string, origins: Set<string>): string {
  if (!URL.canParse(url)) throw new MessageInputError(['the media url is not a valid URL']);
  const { origin, protocol, hostname, href } = new URL(url);
  if (!origins.has(origin)) {
    let advice = 'add its host to mediaHosts if you trust it with the access token';
    if (protocol !== 'https:') advice = 'only https, or the origin of your baseUrl, can get the access token';
    // The token opens much more there than files.
    if (hostname === 'graph.facebook.com') advice = 'give the url that a webhook or getMedia() names';
    throw new ConfigurationError(`the media is on ${origin}, which is not a media host: ${advice}`);
  }
  return href;
}
