// How Salesforce emails become unified emails and back, written from:
// https://developer.salesforce.com/docs/atlas.en-us.object_reference.meta/object_reference/ (the Object Reference),
// page sforce_api_objects_emailmessage.htm (Subject; TextBody; HtmlBody; FromAddress; MessageDate; Incoming, true
// when the email was received; RelatedToId, the record the email is about; Status, where 3 is Sent, the only value
// for an email outside a case, and 5 is Draft; ToAddress and CcAddress, which the vendor keeps separated by "; ", as
// seen in an org on 2026-12-27; update(),
// which on an email that is not a draft changes only IsExternallyVisible and custom fields)
// and page sforce_api_objects_emailmessagerelation.htm (EmailMessageId; RelationId, the contact, lead or user;
// RelationType, where OtherAddress is none of the addresses of the email; RelationObjectType)
// https://developer.salesforce.com/docs/atlas.en-us.soql_sosl.meta/soql_sosl/ (the SOQL and SOSL Reference), page
// sforce_api_calls_soql_relationships_understanding.htm (RelatedTo.Type: the object a polymorphic field points to)
// https://developer.salesforce.com/docs/atlas.en-us.object_reference.meta/object_reference/system_fields.htm
// (Id, CreatedDate, SystemModstamp)
import { type JsonObject, LoggedEmail, type LoggedEmailUpdate, type ObjectType, type RecordRef } from '@gimble/server';
import type { Outcome } from '@gimble/server/connector';
import { z } from 'zod';
import { collectionLimit, createdId, creating, type Subrequest } from '../composite.js';
import type { SObject } from '../vendor/sobject.js';
import type { UnifiedFields } from './fields.js';
import { customSent, entry, invalid, joinParts, type Part, readCustom, text, type View } from './record.js';
import { instantOf } from './time.js';

/** The unified fields that are one text field each, with the field. */
const textFields = { subject: 'Subject', body: 'TextBody', bodyHtml: 'HtmlBody', from: 'FromAddress' } as const;

export const emailUnified: UnifiedFields = {
  Id: 'id',
  CreatedDate: 'createdAt',
  SystemModstamp: 'updatedAt',
  ...Object.fromEntries(Object.entries(textFields).map(([field, key]) => [key, field])),
  ToAddress: 'to',
  CcAddress: 'cc',
  MessageDate: 'at',
  Incoming: 'direction',
  RelatedToId: 'links',
};

/** The status of an email the vendor sent or received, and of a draft. */
export const sentStatus = '3';
export const draftStatus = '5';

/** The records an email can be about that have a unified type, with that type. */
const relatedTypes: Readonly<Record<string, ObjectType>> = { Account: 'company', Opportunity: 'deal' };

/** The people an email can involve that have a unified type, with that type. */
const personTypes: Readonly<Record<string, ObjectType>> = { Contact: 'contact', Lead: 'lead' };

const relations = '(SELECT RelationId, RelationObjectType FROM EmailMessageRelations)';

/** The columns to read for an email: its fields, the kind of record it is about, and the people it involves. */
export const emailColumns = (columns: readonly string[]): readonly string[] => [
  ...columns,
  'RelatedTo.Type',
  relations,
];

const Related = z.looseObject({ RelatedTo: z.looseObject({ Type: z.string() }).nullish() });
const Relation = z.looseObject({ RelationId: z.string().nullable(), RelationObjectType: z.string().nullable() });
const Relations = z.looseObject({ EmailMessageRelations: z.looseObject({ records: z.array(Relation) }) });
const Incoming = z.looseObject({ Incoming: z.boolean() });

interface Link {
  readonly objectType: ObjectType;
  readonly id: string;
}

/** The record an email is about, when it has a unified type. */
function subjectOf(record: SObject): readonly Link[] {
  const related = Related.safeParse(record);
  const type = related.success ? related.data.RelatedTo?.Type : undefined;
  const objectType = type === undefined ? undefined : relatedTypes[type];
  const id = text(record, 'RelatedToId');
  return id === undefined || objectType === undefined ? [] : [{ objectType, id }];
}

/** The contacts and leads an email involves, each once: a person can be a recipient and be named besides. */
function peopleOf(record: SObject): readonly Link[] {
  const parsed = Relations.safeParse(record);
  const rows = parsed.success ? parsed.data.EmailMessageRelations.records : [];
  const people = rows.flatMap(({ RelationId: id, RelationObjectType: type }) => {
    const objectType = personTypes[type ?? ''];
    return id === null || objectType === undefined ? [] : [[id, { objectType, id }] as const];
  });
  return [...new Map(people).values()];
}

/** The addresses in a field that separates them with semicolons. */
const addressesOf = (record: SObject, key: string): readonly string[] =>
  (text(record, key) ?? '')
    .split(';')
    .map((address) => address.trim())
    .filter((address) => address !== '');

function directionOf(record: SObject): 'inbound' | 'outbound' | undefined {
  const incoming = Incoming.safeParse(record);
  if (!incoming.success) return undefined;
  return incoming.data.Incoming ? 'inbound' : 'outbound';
}

/** The unified email of an email row. A record with no unified type is left out of its links. */
export function emailOf(record: SObject, view: View): LoggedEmail {
  const texts = Object.entries(textFields).map(([field, key]) => entry(field, text(record, key)));
  return LoggedEmail.parse({
    id: record.Id,
    ...entry('createdAt', instantOf(text(record, 'CreatedDate'))),
    ...entry('updatedAt', instantOf(text(record, 'SystemModstamp'))),
    customFields: readCustom(record, view),
    ...Object.assign({}, ...texts),
    at: instantOf(text(record, 'MessageDate') ?? text(record, 'CreatedDate')),
    ...entry('direction', directionOf(record)),
    to: addressesOf(record, 'ToAddress'),
    cc: addressesOf(record, 'CcAddress'),
    links: [...subjectOf(record), ...peopleOf(record)],
  });
}

const oneRecord = 'An email is about at most one company or deal, and involves contacts and leads. Give no other link.';
const isPerson = ({ objectType }: RecordRef) => Object.values(personTypes).includes(objectType);

/** The record a new email is about. Links are given only on create. */
function relatedSent(links: readonly RecordRef[] | undefined): Part {
  if (links === undefined) return { ok: true, value: {} };
  const [link, ...more] = links.filter((ref) => !isPerson(ref));
  if (link === undefined) return { ok: true, value: {} };
  const fits = more.length === 0 && Object.values(relatedTypes).includes(link.objectType);
  return fits ? { ok: true, value: { RelatedToId: link.id } } : invalid('links', oneRecord);
}

/** The writes that name the contacts and leads of the email the same call creates. */
export function peopleWrites(links: readonly RecordRef[]): Outcome<readonly Subrequest[]> {
  const people = links.filter(isPerson);
  if (people.length > collectionLimit)
    return invalid('links', `An email can involve at most ${collectionLimit} contacts and leads. Give fewer.`);
  const rows = people.map(({ id }) => ({ EmailMessageId: createdId, RelationId: id, RelationType: 'OtherAddress' }));
  return { ok: true, value: rows.length > 0 ? [creating('EmailMessageRelation', 'people', rows)] : [] };
}

/** The addresses as one text, or nothing when there are none. */
const joined = (addresses: readonly string[] | undefined) =>
  addresses === undefined || addresses.length === 0 ? undefined : addresses.join('; ');

function detailsSent({ at, direction, to, cc, ...changes }: LoggedEmailUpdate): Part {
  const texts = Object.entries(textFields).flatMap(([field, key]) => {
    const value = Object.entries(changes).find(([name]) => name === field)?.[1];
    return typeof value === 'string' ? [[key, value] as const] : [];
  });
  const rest = {
    ...entry('ToAddress', joined(to)),
    ...entry('CcAddress', joined(cc)),
    ...entry('MessageDate', at),
    ...entry('Incoming', direction === undefined ? undefined : direction === 'inbound'),
  };
  return { ok: true, value: { ...Object.fromEntries(texts), ...rest } };
}

/**
 * The email fields to send for a new email. It is sent with the status Sent, the one the vendor allows for an email
 * outside a case, whatever status the caller gives. Nothing is cleared: no unified field of an email can be emptied.
 */
export function emailSent(changes: LoggedEmailUpdate, view: View): Outcome<JsonObject> {
  return joinParts([
    detailsSent(changes),
    relatedSent(changes.links),
    customSent(changes.customFields, view),
    { ok: true, value: { Status: sentStatus } },
  ]);
}

/** The email fields to send for an update: the custom fields only, the one kind of field a sent email lets change. */
export function emailChanged(changes: LoggedEmailUpdate, view: View): Outcome<JsonObject> {
  return customSent(changes.customFields, view);
}
