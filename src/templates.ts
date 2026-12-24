import { asRecord } from './checks.js';

/*
 * Reading the message templates of a Messaging account.
 * https://developers.facebook.com/documentation/business-messaging/whatsapp/reference/whatsapp-business-account/message-template-api
 */

export type TemplateStatus =
  | 'APPROVED'
  | 'ARCHIVED'
  | 'DELETED'
  | 'DISABLED'
  | 'IN_APPEAL'
  | 'LIMIT_EXCEEDED'
  | 'PAUSED'
  | 'PENDING'
  | 'PENDING_DELETION'
  | 'REJECTED'
  | (string & {});

export interface TemplateInfo {
  id: string;
  /** Give `name` and `language` to sendTemplate. The same name exists once per language. */
  name: string | undefined;
  language: string | undefined;
  /** Only an `APPROVED` template can be sent. */
  status: TemplateStatus | undefined;
  category: 'AUTHENTICATION' | 'FREE_SERVICE' | 'MARKETING' | 'UTILITY' | (string & {}) | undefined;
  /** `NAMED`: each text parameter needs its `parameter_name`. `POSITIONAL`: their order counts. */
  parameterFormat: 'NAMED' | 'POSITIONAL' | (string & {}) | undefined;
  /** What users think of it. After `RED` Meta pauses the template. `UNKNOWN`: no feedback yet. */
  quality: 'GREEN' | 'YELLOW' | 'RED' | 'UNKNOWN' | (string & {}) | undefined;
  /** Why Meta rejected it, such as `INVALID_FORMAT`. Undefined for the others, for which Meta writes `NONE`. */
  rejectedReason: string | undefined;
  /**
   * The category that Meta says the template should have, undefined when it has not said so. While it is set and
   * differs from `category`, a change is announced. Meta turns a utility template that should be a marketing one into
   * one, with another price. It rejects a template that should have been for authentication.
   * https://developers.facebook.com/documentation/business-messaging/whatsapp/templates/template-categorization
   */
  correctCategory: TemplateInfo['category'];
  /** The header, body, footer and buttons, as received. */
  components: Record<string, unknown>[];
  /** The template object exactly as received. */
  raw: unknown;
}

export interface ListTemplatesOptions {
  /**
   * Id of the Messaging account that has the templates, which Meta also calls the WhatsApp Business account.
   * Default: the `messagingAccountId` of the client.
   */
  messagingAccountId?: string | undefined;
  /** Only the templates with this status. Meta's guide shows it with approved and rejected. */
  status?: TemplateStatus | undefined;
  /** How many templates to ask for in one request. Default: what Meta chooses. */
  pageSize?: number | undefined;
}

/** All are in the list of available fields. Without `fields`, Meta leaves out the quality and the reason. */
export const TEMPLATE_FIELDS = 'id,name,language,status,category,parameter_format,quality_score,rejected_reason,correct_category,components';

/** Undefined when the object has no id. */
export function templateInfo(value: unknown): TemplateInfo | undefined {
  const template = asRecord(value) ?? {};
  const text = (key: string, from = template): string | undefined => (typeof from[key] === 'string' ? (from[key] as string) : undefined);
  const id = text('id');
  if (id === undefined || id === '') return undefined;
  const reason = text('rejected_reason');
  return {
    id,
    name: text('name'),
    language: text('language'),
    status: text('status'),
    category: text('category'),
    parameterFormat: text('parameter_format'),
    quality: text('score', asRecord(template.quality_score)),
    rejectedReason: reason === 'NONE' ? undefined : reason,
    correctCategory: text('correct_category') || undefined, // empty when Meta has nothing to say
    components: (Array.isArray(template.components) ? template.components : []).filter((part) => asRecord(part) !== undefined),
    raw: value
  };
}
