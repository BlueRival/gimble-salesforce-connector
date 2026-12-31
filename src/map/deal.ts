// How Salesforce opportunities become unified deals and back, written from:
// https://developer.salesforce.com/docs/atlas.en-us.object_reference.meta/object_reference/ (the Object Reference),
// page sforce_api_objects_opportunity.htm (Name, StageName and CloseDate are required; Amount, Probability,
// AccountId, OwnerId, LeadSource; IsClosed and IsWon are set by the stage only; ContactId is the primary contact,
// read only, and not mapped: the contacts are read from and written to the contact roles), and page
// sforce_api_objects_opportunitycontactrole.htm (ContactId, IsPrimary: one primary contact)
// https://developer.salesforce.com/docs/atlas.en-us.soql_sosl.meta/soql_sosl/ (the SOQL and SOSL Reference), page
// sforce_api_calls_soql_relationships_query_using.htm (a subquery reads the child records of each record; the
// relationship of a standard object is the plural of the child object's name)
// https://developer.salesforce.com/docs/atlas.en-us.object_reference.meta/object_reference/system_fields.htm
// (Id, CreatedDate, SystemModstamp)
// https://developer.salesforce.com/docs/platform/field-reference/references/field-reference/ (the Field
// Reference), page salesforce-field-reference-opportunity.html (LastStageChangeDate, a date and time)
// Seen on an org on 2026-12-28: LastStageChangeDate is empty until the stage changes for the first time, and
// OpportunityHistory has a row with the stage from the creation on.
import { Deal, type DealUpdate, Decimal, type JsonObject, LocalDate } from '@gimble/core';
import type { Outcome } from '@gimble/core/connector';
import { z } from 'zod';
import type { SObject } from '../vendor/sobject.js';
import type { UnifiedFields } from './fields.js';
import { organizationIdOf } from './persons.js';
import { plainPipelineId } from './pipeline.js';
import {
  clearedSent,
  currencyOf,
  currencySent,
  customSent,
  entry,
  joinParts,
  keptPart,
  numberAt,
  type Part,
  readCustom,
  text,
  type View,
} from './record.js';
import { instantOf } from './time.js';

/** The unified fields that are one text field each and can be written, with the field. */
const textFields = {
  name: 'Name',
  stageId: 'StageName',
  closeDate: 'CloseDate',
  organizationId: 'AccountId',
  ownerId: 'OwnerId',
  source: 'LeadSource',
} as const;

export const dealUnified: UnifiedFields = {
  Id: 'id',
  CreatedDate: 'createdAt',
  SystemModstamp: 'updatedAt',
  ...Object.fromEntries(Object.entries(textFields).map(([field, key]) => [key, field])),
  Amount: 'amount',
  Probability: 'probability',
  IsClosed: 'outcome',
  IsWon: 'outcome',
  LastStageChangeDate: 'closedAt',
  RecordTypeId: 'pipelineId',
};

/** The subquery that reads the contact roles of each deal. */
const contactRoles = '(SELECT ContactId, IsPrimary FROM OpportunityContactRoles)';

/** The subquery that reads the stage each deal was created in. */
const firstStage = '(SELECT StageName, CreatedDate FROM OpportunityHistories ORDER BY CreatedDate LIMIT 1)';

/** The columns to read for a deal: its fields, its contact roles and its first stage. */
export const dealColumns = (columns: readonly string[]): readonly string[] => [...columns, contactRoles, firstStage];

const Roles = z.looseObject({
  OpportunityContactRoles: z.looseObject({
    records: z.array(z.looseObject({ ContactId: z.string().min(1), IsPrimary: z.boolean() })),
  }),
});

/** The contacts of a deal: the primary one, then the person its account is, then the others. */
function contactsOf(record: SObject, { persons }: View): readonly string[] {
  const roles = Roles.safeParse(record);
  const rows = roles.success ? roles.data.OpportunityContactRoles.records : [];
  const [primary, others] = [rows.filter((row) => row.IsPrimary), rows.filter((row) => !row.IsPrimary)];
  const person = persons?.get(text(record, 'AccountId') ?? '');
  const ids = [
    ...primary.map((row) => row.ContactId),
    ...(person === undefined ? [] : [person]),
    ...others.map((row) => row.ContactId),
  ];
  return [...new Set(ids)];
}

const flag = (record: SObject, key: string) => Object.entries(record).some(([name, value]) => name === key && value);

function outcomeOf(record: SObject) {
  if (!flag(record, 'IsClosed')) return 'open';
  return flag(record, 'IsWon') ? 'won' : 'lost';
}

const History = z.looseObject({
  OpportunityHistories: z.looseObject({
    records: z.tuple([z.looseObject({ StageName: z.string(), CreatedDate: z.string() })]),
  }),
});

/**
 * When a closed deal came to its stage. Without a stage change that is when it was created, but only when it was
 * created in the stage it has: a deal can have changed its stage before Salesforce kept the time of it.
 */
function closedAtOf(record: SObject) {
  if (!flag(record, 'IsClosed')) return undefined;
  const changed = text(record, 'LastStageChangeDate');
  if (changed !== undefined) return instantOf(changed);
  const history = History.safeParse(record);
  if (!history.success) return undefined;
  const [first] = history.data.OpportunityHistories.records;
  return first.StageName === text(record, 'StageName') ? instantOf(first.CreatedDate) : undefined;
}

function detailsOf(record: SObject, view: View) {
  const amount = Decimal.safeParse(String(numberAt(record, 'Amount')));
  const probability = Decimal.safeParse(String(numberAt(record, 'Probability')));
  const closeDate = LocalDate.safeParse(text(record, 'CloseDate'));
  const currency = currencyOf(record, view.settings);
  return {
    ...entry('amount', amount.success ? { amount: amount.data, ...entry('currency', currency) } : undefined),
    ...entry('probability', probability.success ? probability.data : undefined),
    ...entry('closeDate', closeDate.success ? closeDate.data : undefined),
    ...entry('organizationId', organizationIdOf(text(record, 'AccountId'), view.persons)),
    ...entry('ownerId', text(record, 'OwnerId')),
    ...entry('source', text(record, 'LeadSource')),
  };
}

/**
 * The unified deal of an opportunity. Its pipeline is its record type, and its stage is the stage name it
 * holds. Opportunities have no status, so every one is active.
 */
export function dealOf(record: SObject, view: View): Deal {
  return Deal.parse({
    id: record.Id,
    ...entry('createdAt', instantOf(text(record, 'CreatedDate'))),
    ...entry('updatedAt', instantOf(text(record, 'SystemModstamp'))),
    customFields: readCustom(record, view),
    name: text(record, 'Name') ?? record.Id,
    ...detailsOf(record, view),
    pipelineId: text(record, 'RecordTypeId') ?? plainPipelineId,
    stageId: text(record, 'StageName'),
    outcome: outcomeOf(record),
    ...entry('closedAt', closedAtOf(record)),
    contactIds: contactsOf(record, view),
    status: 'active',
  });
}

function detailsSent(changes: DealUpdate): Part {
  const { amount, probability } = changes;
  const texts = Object.entries(textFields).flatMap(([field, key]) => {
    const value = Object.entries(changes).find(([name]) => name === field)?.[1];
    return typeof value === 'string' ? [[key, value] as const] : [];
  });
  const value = {
    ...Object.fromEntries(texts),
    ...entry('Amount', amount === undefined ? undefined : Number(amount.amount)),
    ...entry('Probability', probability === undefined ? undefined : Number(probability)),
  };
  return { ok: true, value };
}

/**
 * The record type of a deal, which is its pipeline. The pipeline of the deals without one is sent as none, and not at
 * all to an org that has no record types.
 */
function recordTypeSent({ pipelineId }: DealUpdate, view: View): Part {
  if (pipelineId === undefined) return { ok: true, value: {} };
  return keptPart('pipelineId', { RecordTypeId: pipelineId === plainPipelineId ? null : pipelineId }, view);
}

/** The opportunity fields to send for a create or an update of a deal. The fields to clear are emptied first. */
export function dealSent(changes: DealUpdate, view: View, clear: readonly string[]): Outcome<JsonObject> {
  return joinParts([
    { ok: true, value: clearedSent(dealUnified, clear, view) },
    detailsSent(changes),
    recordTypeSent(changes, view),
    customSent(changes.customFields, view),
    currencySent(view, [['amount', changes.amount?.currency]], changes.customFields),
  ]);
}
