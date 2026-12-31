// What Salesforce tasks and calls share: both are Task rows. Written from:
// https://developer.salesforce.com/docs/atlas.en-us.object_reference.meta/object_reference/ (the Object Reference),
// page sforce_api_objects_task.htm (WhoId, a contact or a lead; WhatId, a record such as an account or an
// opportunity; OwnerId, a user or a queue)
// A test org with Shared Activities on, 2026-12-30 (WhoCount in describe; TaskWhoIds and EventWhoIds in a query and a
// write; what a write of WhoId does there)
// https://developer.salesforce.com/docs/atlas.en-us.soql_sosl.meta/soql_sosl/ (the SOQL and SOSL Reference), page
// sforce_api_calls_soql_relationships_understanding.htm (Who.Type, What.Type and Owner.Type: the object a
// polymorphic field points to)
import type { JsonObject, ObjectType, RecordRef } from '@gimble/core';
import { z } from 'zod';
import type { SObject } from '../vendor/sobject.js';
import { type Link, linksToContacts } from './persons.js';
import { invalid, type Part, text, type View } from './record.js';

/** The column with every person of a task, and of an event. An org has them with Shared Activities on only. */
const peopleColumns = ['TaskWhoIds', 'EventWhoIds'] as const;
export type PeopleColumn = (typeof peopleColumns)[number];

/** The field that tells an org with Shared Activities. The people columns are not among the fields the org lists. */
export const peopleCount = 'WhoCount';

/** The columns to read for an activity: its fields, and the kinds of its owner and of the records it links to. */
export const activityColumns =
  (people: PeopleColumn) =>
  (columns: readonly string[]): readonly string[] => [
    ...columns,
    ...(columns.includes(peopleCount) ? [people] : []),
    'Owner.Type',
    'Who.Type',
    'What.Type',
  ];

const whoTypes: Readonly<Record<string, ObjectType>> = { Contact: 'contact', Lead: 'lead' };
const whatTypes: Readonly<Record<string, ObjectType>> = { Account: 'organization', Opportunity: 'deal' };

const Kinds = z.looseObject({
  Owner: z.looseObject({ Type: z.string() }).nullish(),
  Who: z.looseObject({ Type: z.string() }).nullish(),
  What: z.looseObject({ Type: z.string() }).nullish(),
});
const People = z.looseObject({
  TaskWhoIds: z.array(z.string()).nullish(),
  EventWhoIds: z.array(z.string()).nullish(),
});

/** The people of an activity: every one with Shared Activities on, else the one there can be. */
function peopleOf(record: SObject): readonly string[] {
  const people = People.safeParse(record);
  const all = people.success ? (people.data.TaskWhoIds ?? people.data.EventWhoIds) : undefined;
  const one = text(record, 'WhoId');
  return all ?? (one === undefined ? [] : [one]);
}

/** The links to these records, when their kind has a unified type. */
const linksTo = (ids: readonly string[], objectType: ObjectType | undefined) =>
  objectType === undefined ? [] : ids.map((id) => ({ objectType, id }));

/** The links of an activity. A link to a record that has no unified type is left out. */
export function linksOf(record: SObject, { persons }: View): readonly Link[] {
  const kinds = Kinds.safeParse(record);
  if (!kinds.success) return [];
  const { Who: who, What: what } = kinds.data;
  const about = text(record, 'WhatId');
  const links = [
    // Only contacts are several, so the people are all of one type.
    ...linksTo(peopleOf(record), whoTypes[who?.Type ?? '']),
    ...linksTo(about === undefined ? [] : [about], whatTypes[what?.Type ?? '']),
  ];
  return linksToContacts(links, persons);
}

/** The owner of an activity when it is a user: a queue is not a user. */
export function ownerOf(record: SObject): string | undefined {
  const kinds = Kinds.safeParse(record);
  return kinds.success && kinds.data.Owner?.Type === 'User' ? text(record, 'OwnerId') : undefined;
}

const oneEach = 'This links to at most one contact or lead, and at most one organization or deal.';
const manyContacts = 'This links to contacts or to one lead, and to at most one organization or deal.';

/** The links of a write that go in the field holding the given kinds of record. */
const linksOfKinds = (links: readonly RecordRef[], kinds: Readonly<Record<string, ObjectType>>) =>
  links.filter(({ objectType }) => Object.values(kinds).includes(objectType));

/** The id of the one link given, or null to empty the field. */
const idOf = (links: readonly { readonly id: string }[]) => links[0]?.id ?? null;

/** Whether an activity can be on these people: one of them, or with Shared Activities on also several contacts. */
const fitting = (people: readonly RecordRef[], shared: boolean) =>
  people.length <= 1 || (shared && people.every(({ objectType }) => objectType === 'contact'));

/** Where a write goes: what is known of the org, and the people column of the object. */
export type Where = Readonly<{ view: View; people: PeopleColumn }>;

/**
 * The links of a write, as WhoId and WhatId. With Shared Activities on, the people column goes with them: a WhoId
 * alone changes nothing when there are several contacts.
 */
export function linksSent(links: readonly RecordRef[] | undefined, { view, people }: Where): Part {
  if (links === undefined) return { ok: true, value: {} };
  const shared = view.definitions.some(({ key }) => key === peopleCount);
  const [who, what] = [linksOfKinds(links, whoTypes), linksOfKinds(links, whatTypes)];
  const fits = fitting(who, shared) && what.length <= 1 && links.length === who.length + what.length;
  if (!fits) return invalid('links', shared ? manyContacts : oneEach);
  // The column holds contacts only. A lead goes in WhoId with the column empty.
  const contacts = [...new Set(who.filter(({ objectType }) => objectType === 'contact').map(({ id }) => id))];
  return { ok: true, value: { WhoId: idOf(who), WhatId: idOf(what), ...(shared ? { [people]: contacts } : {}) } };
}

/**
 * The changes that make a change of an activity, in order. With Shared Activities on, a lead is refused while the
 * activity is on contacts, also in the change that takes them off. So the links are emptied first, and the lead comes
 * after.
 */
export function activitySteps(body: JsonObject): readonly [JsonObject, ...JsonObject[]] {
  const { WhoId: person = null, WhatId: subject = null } = body;
  const noContacts = peopleColumns.some((column) => Array.isArray(body[column]) && body[column].length === 0);
  if (!noContacts || person === null) return [body];
  return [
    { ...body, WhoId: null, WhatId: null },
    { WhoId: person, ...(subject === null ? {} : { WhatId: subject }) },
  ];
}
