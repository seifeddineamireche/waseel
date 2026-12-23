import { asRecord, checkOptionalText, checkRequiredText, entriesOf } from './checks.js';
import { MessageInputError } from './errors.js';
import { normalizePhone } from './phone.js';

/**
 * A contact card to send. Only `formattedName` is required.
 * https://developers.facebook.com/documentation/business-messaging/whatsapp/messages/contacts-messages
 */
export interface OutgoingContact {
  /** The full name, as the message shows it. */
  formattedName: string;
  firstName?: string | undefined;
  middleName?: string | undefined;
  lastName?: string | undefined;
  /** Such as `Dr.` */
  prefix?: string | undefined;
  /** Such as `Esq.` */
  suffix?: string | undefined;
  /** `YYYY-MM-DD` */
  birthday?: string | undefined;
  company?: string | undefined;
  department?: string | undefined;
  /** Job title. */
  title?: string | undefined;
  phones?: OutgoingContactPhone[] | undefined;
  emails?: { email: string; /** A label such as `Work`. */ type?: string | undefined }[] | undefined;
  urls?: { url: string; /** A label such as `Work`. */ type?: string | undefined }[] | undefined;
  addresses?: OutgoingContactAddress[] | undefined;
}

export interface OutgoingContactPhone {
  /** Sent as you write it. */
  phone: string;
  /**
   * The WhatsApp number behind `phone`, in international form. With it the message has a button to write
   * to the contact, and without it a button to invite them to WhatsApp.
   */
  waId?: string | undefined;
  /** A label such as `Work`. */
  type?: string | undefined;
}

export interface OutgoingContactAddress {
  street?: string | undefined;
  city?: string | undefined;
  /** Two-letter code. */
  state?: string | undefined;
  zip?: string | undefined;
  /** Name of the country. */
  country?: string | undefined;
  /** Two-letter ISO code. */
  countryCode?: string | undefined;
  /** A label such as `Work`. */
  type?: string | undefined;
}

type Fields = Record<string, unknown>;

// The name of each field here, and in Meta's request.
const NAME = {
  formattedName: 'formatted_name',
  firstName: 'first_name',
  middleName: 'middle_name',
  lastName: 'last_name',
  prefix: 'prefix',
  suffix: 'suffix'
};
const ORG = { company: 'company', department: 'department', title: 'title' };
const ADDRESS = { street: 'street', city: 'city', state: 'state', zip: 'zip', country: 'country', countryCode: 'country_code', type: 'type' };

/** The given fields under Meta's names, or undefined when the caller gave none of them. */
function renamed(issues: string[], label: string, source: Fields, names: Record<string, string>, required?: string): Fields | undefined {
  const entries = Object.entries(names).filter(([name]) => source[name] !== undefined || name === required);
  for (const [name] of entries) (name === required ? checkRequiredText : checkOptionalText)(issues, `${label} ${name}`, source[name]);
  return entries.length === 0 ? undefined : Object.fromEntries(entries.map(([name, theirs]) => [theirs, source[name]]));
}

/** The entries of one of the lists of a card, such as `phones`, or undefined when there are none. */
function list(issues: string[], label: string, value: unknown, read: (entry: Fields, label: string) => Fields | undefined): unknown[] | undefined {
  if (value !== undefined && !Array.isArray(value)) issues.push(`${label} must be a list`);
  const entries = entriesOf(value as unknown[]).map((entry, i) => {
    const fields = read(asRecord(entry) ?? {}, `${label} ${i + 1}`);
    if (fields === undefined) issues.push(`${label} ${i + 1} is empty`);
    return fields;
  });
  return entries.length === 0 ? undefined : entries;
}

function waId(issues: string[], label: string, value: unknown): string | undefined {
  if (value === undefined) return undefined;
  try {
    return normalizePhone(value as string);
  } catch (err) {
    if (!(err instanceof MessageInputError)) throw err;
    issues.push(...err.issues.map((issue) => `${label} waId: ${issue}`));
    return undefined;
  }
}

/** A card in the form of Meta's request. */
export function contactCard(issues: string[], contact: unknown, label: string): Fields {
  const card = asRecord(contact) ?? {};
  const { birthday } = card;
  const isDate = typeof birthday === 'string' && /^\d{4}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01])$/.test(birthday);
  if (birthday !== undefined && !isDate) issues.push(`${label} birthday must be a date in the form YYYY-MM-DD`);
  return {
    name: renamed(issues, label, card, NAME, 'formattedName'),
    org: renamed(issues, label, card, ORG),
    birthday,
    phones: list(issues, `${label} phones`, card.phones, (entry, at) => ({
      ...renamed(issues, at, entry, { phone: 'phone', type: 'type' }, 'phone'),
      wa_id: waId(issues, at, entry.waId)
    })),
    emails: list(issues, `${label} emails`, card.emails, (entry, at) => renamed(issues, at, entry, { email: 'email', type: 'type' }, 'email')),
    urls: list(issues, `${label} urls`, card.urls, (entry, at) => renamed(issues, at, entry, { url: 'url', type: 'type' }, 'url')),
    addresses: list(issues, `${label} addresses`, card.addresses, (entry, at) => renamed(issues, at, entry, ADDRESS))
  };
}
