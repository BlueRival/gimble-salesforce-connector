// Field definitions and tenant settings, written from:
// https://developer.salesforce.com/docs/atlas.en-us.api_rest.meta/api_rest/dome_sobject_describe.htm (GET
// sobjects/{object}/describe: every field of the object the user can see, in one answer)
// https://developer.salesforce.com/docs/atlas.en-us.object_reference.meta/object_reference/ (the Object Reference),
// page sforce_api_objects_organization.htm (TimeZoneSidKey: the default time zone of the org; it names no currency)
// https://developer.salesforce.com/docs/atlas.en-us.chatterapi.meta/chatterapi/connect_resources_organization.htm (GET
// connect/organization: the org and its features). Seen in an org with one currency on 2026-12-27:
// features.defaultCurrencyIsoCode is its currency, which no object of the org holds.
import type { ErrorCode, FieldDefinition, ObjectType, Page } from '@gimble/core';
import { type FieldsContext, type FieldsHandler, type Outcome, TenantSettings } from '@gimble/core/connector';
import { z } from 'zod';
import { rest } from './api.js';
import { classify } from './classify.js';
import { accountUnified } from './map/account.js';
import { contactUnified } from './map/contact.js';
import { dealUnified } from './map/deal.js';
import { taskUnified } from './map/task.js';
import { callUnified } from './map/call.js';
import { meetingUnified } from './map/meeting.js';
import { contentDefinition } from './map/enhanced-note.js';
import { noteUnified } from './map/note.js';
import { emailUnified } from './map/email.js';
import { definitionOf, type UnifiedFields } from './map/fields.js';
import { leadUnified, queueDefinition } from './map/lead.js';
import { queryFirst, read } from './query.js';
import { Describe } from './vendor/describe.js';

interface Described {
  readonly name: string;
  readonly unified: UnifiedFields;
  /** Fields Gimble adds that the object does not have, such as the queue that owns a record. */
  readonly added: readonly FieldDefinition[];
}

/** The objects that keep no custom fields. */
type Plain = 'user' | 'pipeline';

/** The Salesforce object behind each other unified object, and the fields that back it. */
const described: Readonly<Record<Exclude<ObjectType, Plain>, Described>> = {
  organization: { name: 'Account', unified: accountUnified, added: [] },
  contact: { name: 'Contact', unified: contactUnified, added: [] },
  lead: { name: 'Lead', unified: leadUnified, added: [queueDefinition('lead')] },
  deal: { name: 'Opportunity', unified: dealUnified, added: [] },
  task: { name: 'Task', unified: taskUnified, added: [] },
  call: { name: 'Task', unified: callUnified, added: [] },
  meeting: { name: 'Event', unified: meetingUnified, added: [] },
  note: { name: 'Note', unified: noteUnified, added: [] },
  email: { name: 'EmailMessage', unified: emailUnified, added: [] },
};

async function describe(
  ctx: FieldsContext,
  objectType: Exclude<ObjectType, Plain>,
): Promise<Outcome<Page<FieldDefinition>>> {
  const object = described[objectType];
  const url = rest(ctx.credentials, `sobjects/${object.name}/describe`);
  const got = await ctx.http.json(read(url, `fields.${objectType}`), Describe, classify);
  if (!got.ok) return got;
  const items = got.value.value.fields.map((field) => definitionOf(objectType, field, object.unified));
  return { ok: true, value: { items: [...items, ...object.added] } };
}

/**
 * The fields of notes. In an org that has enhanced notes they also hold the text of those, which says that it has them.
 * A field that only classic notes have is read only there, because a new note is an enhanced one.
 */
async function describeNotes(ctx: FieldsContext): Promise<Outcome<Page<FieldDefinition>>> {
  const classic = await describe(ctx, 'note');
  if (!classic.ok) return classic;
  const url = rest(ctx.credentials, 'sobjects/ContentNote/describe');
  const enhanced = await ctx.http.json(read(url, 'fields.note'), Describe, classify);
  if (!enhanced.ok) return enhanced.error.code === 'not_found' ? classic : enhanced;
  const items = classic.value.items.map((field) =>
    field.unifiedField === undefined ? { ...field, required: false, readOnly: true } : field,
  );
  return { ok: true, value: { items: [...items, contentDefinition] } };
}

const Organization = z.looseObject({ TimeZoneSidKey: z.string().nullish() });
const Features = z.looseObject({ features: z.looseObject({ defaultCurrencyIsoCode: z.string().nullish() }) });

/** The errors of an org or a user that cannot read the currency. Every other error may pass, so it is reported. */
const withoutCurrency: ReadonlySet<ErrorCode> = new Set(['permission_denied', 'plan_restricted', 'not_found']);

/** The currency of the org, or the corporate one when it has several. */
async function currencyOfOrg(ctx: FieldsContext): Promise<Outcome<string | undefined>> {
  const request = read(rest(ctx.credentials, 'connect/organization'), 'settings');
  const got = await ctx.http.json(request, Features, classify);
  if (got.ok) return { ok: true, value: got.value.value.features.defaultCurrencyIsoCode ?? undefined };
  return withoutCurrency.has(got.error.code) ? { ok: true, value: undefined } : got;
}

export const fields: FieldsHandler = {
  list: (ctx, objectType) => {
    if (objectType === 'user' || objectType === 'pipeline') return Promise.resolve({ ok: true, value: { items: [] } });
    return objectType === 'note' ? describeNotes(ctx) : describe(ctx, objectType);
  },
  settings: async (ctx) => {
    const soql = 'SELECT TimeZoneSidKey FROM Organization';
    const got = await queryFirst(ctx, { operation: 'settings', soql }, Organization);
    if (!got.ok) return got;
    const currency = await currencyOfOrg(ctx);
    if (!currency.ok) return currency;
    const timeZone = got.value?.TimeZoneSidKey;
    const settings = {
      ...(timeZone ? { timeZone } : {}),
      ...(currency.value ? { defaultCurrency: currency.value } : {}),
    };
    return { ok: true, value: TenantSettings.parse(settings) };
  },
};
