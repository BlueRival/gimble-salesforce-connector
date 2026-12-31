// The conversion of a lead, which only the SOAP API has: see vendor/convert.ts. Also written from:
// https://developer.salesforce.com/docs/atlas.en-us.object_reference.meta/object_reference/ (the Object Reference),
// page sforce_api_objects_leadstatus.htm (IsConverted marks the statuses a converted lead can have)
// Seen in an org on 2026-12-27: a new deal starts in the first stage and closes at the end of the quarter, so its
// place and its close date are written after the conversion. A lead always gets an organization. An existing contact
// needs its organization.
import {
  DealUpdate,
  type JsonObject,
  type LeadConvert,
  type LeadConvertResult,
  type RecordRef,
  RemoteId,
} from '@gimble/core';
import { type CallContext, fail, type Outcome } from '@gimble/core/connector';
import { z } from 'zod';
import { rest, salesforceId, soapUrl } from './api.js';
import { classify, classifyConvert, messages } from './classify.js';
import { firstPlace, plainPlace } from './deal.js';
import { dealSent } from './map/deal.js';
import { entry, invalid } from './map/record.js';
import { personsAmong } from './persons.js';
import { queryFirst, read } from './query.js';
import { viewOf } from './records.js';
import { type ConvertField, convertedIds, convertEnvelope } from './vendor/convert.js';

const operation = 'lead.convert';
const LeadRow = z.looseObject({ IsConverted: z.boolean() });
const Status = z.looseObject({ ApiName: z.string().min(1) });
const statusQuery = 'SELECT ApiName FROM LeadStatus WHERE IsConverted = true ORDER BY SortOrder LIMIT 1';

/** Why the targets given are none this CRM can convert into, or nothing when they are. */
function refusedTargets({ contact, organization }: LeadConvert) {
  if (organization.mode === 'none') {
    return fail(
      'unsupported',
      'This CRM converts a lead with an organization only. Create one, or give an existing one.',
    );
  }
  if (contact.mode === 'existing' && organization.mode === 'create') {
    return invalid(
      'organization',
      'This CRM converts into an existing contact only with the organization of that contact.',
    );
  }
  return undefined;
}

/** Whether the lead is there and can still be converted. */
async function open(ctx: CallContext, id: RemoteId): Promise<Outcome<void>> {
  const soql = `SELECT Id, IsConverted FROM Lead WHERE Id = '${id}'`;
  const lead = await queryFirst(ctx, { operation, soql }, LeadRow);
  if (!lead.ok) return lead;
  if (lead.value === undefined) return fail('not_found', messages[404]);
  return lead.value.IsConverted
    ? fail('conflict', 'This lead was already converted. Read it to find what it became.')
    : { ok: true, value: undefined };
}

/**
 * The fields to write to the new deal, which the conversion takes no value for: its place and its close date. A
 * pipeline without a stage is its first open stage.
 */
async function dealFields(ctx: CallContext, { deal }: LeadConvert): Promise<Outcome<JsonObject>> {
  if (deal === undefined) return { ok: true, value: {} };
  const { pipelineId, stageId, closeDate } = deal;
  const allowed = await plainPlace(ctx, { operation, pipelineId, prefix: 'deal.' });
  if (!allowed.ok) return allowed;
  const place =
    pipelineId !== undefined && stageId === undefined
      ? await firstPlace(ctx, { operation, pipelineId, prefix: 'deal.' })
      : { ok: true as const, value: { ...entry('pipelineId', pipelineId), ...entry('stageId', stageId) } };
  if (!place.ok) return place;
  const view = await viewOf(ctx, 'deal');
  if (!view.ok) return view;
  return dealSent(DealUpdate.parse({ ...place.value, ...entry('closeDate', closeDate) }), view.value, []);
}

/** The status a converted lead gets: the first of those the org has for it. */
async function convertedStatus(ctx: CallContext): Promise<Outcome<string>> {
  const status = await queryFirst(ctx, { operation, soql: statusQuery }, Status);
  if (!status.ok) return status;
  return status.value === undefined
    ? fail('rejected', 'This CRM account has no lead status for converted leads. Ask an administrator to add one.')
    : { ok: true, value: status.value.ApiName };
}

interface Prepared {
  readonly status: string;
  readonly dealBody: JsonObject;
}

/** Checks and reads everything that can be before the conversion, which cannot be undone. */
async function prepared(ctx: CallContext, id: RemoteId, input: LeadConvert): Promise<Outcome<Prepared>> {
  const refused = refusedTargets(input);
  if (refused !== undefined) return refused;
  const lead = await open(ctx, id);
  if (!lead.ok) return lead;
  const dealBody = await dealFields(ctx, input);
  if (!dealBody.ok) return dealBody;
  const status = await convertedStatus(ctx);
  return status.ok ? { ok: true, value: { status: status.value, dealBody: dealBody.value } } : status;
}

const idOf = (target: LeadConvert['contact'] | LeadConvert['organization']) =>
  target.mode === 'existing' ? target.id : undefined;

const fieldsOf = (id: RemoteId, input: LeadConvert, status: string): Partial<Record<ConvertField, string>> => ({
  ...entry('accountId', idOf(input.organization)),
  ...entry('contactId', idOf(input.contact)),
  convertedStatus: status,
  doNotCreateOpportunity: String(input.deal === undefined),
  leadId: id,
  ...entry('opportunityName', input.deal?.name),
  ...entry('ownerId', input.ownerId),
});

type Ids = Readonly<Partial<Record<'contact' | 'organization' | 'deal', RemoteId>>>;

async function converted(ctx: CallContext, fields: Partial<Record<ConvertField, string>>): Promise<Outcome<Ids>> {
  const done = await ctx.http.text(
    {
      method: 'POST',
      url: soapUrl(ctx.credentials),
      operation,
      retrySafe: false,
      auth: 'grant',
      headers: { soapaction: '""' },
      body: {
        kind: 'signed',
        contentType: 'text/xml; charset=utf-8',
        value: (credentials) =>
          convertEnvelope(credentials.kind === 'oauth' ? credentials.accessToken : credentials.apiKey, fields),
      },
    },
    classifyConvert,
  );
  if (!done.ok) return done;
  const ids = Object.entries(convertedIds(done.value.bodyText)).filter(([, id]) => salesforceId.test(id ?? ''));
  return { ok: true, value: Object.fromEntries(ids.map(([kind, id]) => [kind, RemoteId.parse(id)])) };
}

/** The ids without the organization when it is a person, as a lead without an organization name becomes. */
async function withoutPerson(ctx: CallContext, { organization, ...ids }: Ids): Promise<Ids> {
  const persons = await personsAmong(ctx, operation, [organization]);
  // The lead is converted, so an account that cannot be read is given as it is.
  const person = persons.ok && organization !== undefined && persons.value.has(organization);
  return organization === undefined || person ? ids : { ...ids, organization };
}

/** The records the conversion made, not those that were there before. */
const madeOf = ({ contact, organization, deal }: Ids, input: LeadConvert): readonly RecordRef[] => [
  ...(contact === undefined || input.contact.mode === 'existing'
    ? []
    : [{ objectType: 'contact', id: contact } as const]),
  ...(organization === undefined || input.organization.mode === 'existing'
    ? []
    : [{ objectType: 'organization', id: organization } as const]),
  ...(deal === undefined ? [] : [{ objectType: 'deal', id: deal } as const]),
];

/** Writes to the new deal what the conversion takes no value for. */
async function finishDeal(ctx: CallContext, id: RemoteId | undefined, value: JsonObject): Promise<Outcome<void>> {
  if (id === undefined || Object.keys(value).length === 0) return { ok: true, value: undefined };
  const target = read(rest(ctx.credentials, `sobjects/Opportunity/${id}`), operation);
  const done = await ctx.http.text({ ...target, method: 'PATCH', body: { kind: 'json', value } }, classify);
  return done.ok ? { ok: true, value: undefined } : done;
}

export async function convertLead(
  ctx: CallContext,
  id: RemoteId,
  input: LeadConvert,
): Promise<Outcome<LeadConvertResult>> {
  if (salesforceId.exec(id) === null) return fail('not_found', messages[404]);
  const ready = await prepared(ctx, id, input);
  if (!ready.ok) return ready;
  const { status, dealBody } = ready.value;
  const done = await converted(ctx, fieldsOf(id, input, status));
  if (!done.ok) return done;
  const ids = await withoutPerson(ctx, done.value);
  const { contact, organization, deal } = ids;
  const partial = madeOf(ids, input);
  if (contact === undefined) {
    return fail('response_invalid', 'The CRM did not name the contact of this lead.', { partial });
  }
  const finished = await finishDeal(ctx, deal, dealBody);
  if (!finished.ok) return { ...finished, error: { ...finished.error, partial } };
  return {
    ok: true,
    value: { contactId: contact, ...entry('organizationId', organization), ...entry('dealId', deal) },
  };
}
