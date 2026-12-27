// The people of a meeting and the writes that change them. Written from:
// https://developer.salesforce.com/docs/atlas.en-us.object_reference.meta/object_reference/
// sforce_api_objects_eventrelation.htm (EventId; RelationId, a contact, lead, user or calendar; Status)
// Seen in an org on 2026-12-27: the statuses are New, Accepted, Declined, Maybe and Uninvited; an update cannot set New
// again; a person can be invited once; the owner cannot be invited; a new time sets every status to New; and a user who
// is invited gets an event of their own, with IsChild true.
import type { MeetingAttendee, ObjectType } from '@gimble/server';
import type { Outcome } from '@gimble/server/connector';
import { z } from 'zod';
import { changing, collectionLimit, creating, removing, type Subrequest } from '../composite.js';
import type { SObject } from '../vendor/sobject.js';
import { entry, invalid } from './record.js';

type Answer = NonNullable<MeetingAttendee['response']>;
type AttendeeType = Extract<ObjectType, 'contact' | 'lead' | 'user'>;

const relation = 'EventRelation';
const statuses: Readonly<Record<Answer, string>> = {
  none: 'New',
  accepted: 'Accepted',
  declined: 'Declined',
  tentative: 'Maybe',
};
/** The status of a person who has not answered. */
export const unanswered = statuses.none;
const answers = new Map(Object.entries(statuses).map(([answer, status]) => [status, answer]));
const people: Readonly<Record<string, AttendeeType>> = { Contact: 'contact', Lead: 'lead', User: 'user' };
const isPerson = new Set<string>(Object.values(people));

/** The part of an event query that reads its people. */
export const attendeeColumns = '(SELECT RelationId, Relation.Type, Relation.Name, Status FROM EventRelations)';

const Invited = z.looseObject({
  RelationId: z.string(),
  Status: z.string().nullable(),
  Relation: z.looseObject({ Type: z.string(), Name: z.string().nullish() }).nullable(),
});
const Event = z.looseObject({ EventRelations: z.looseObject({ records: z.array(Invited) }) });

/** The people invited to a meeting. A room, and a person who is no longer invited, are left out. */
export function attendeesOf(record: SObject) {
  const parsed = Event.safeParse(record);
  const rows = parsed.success ? parsed.data.EventRelations.records : [];
  return rows.flatMap(({ RelationId: id, Relation: person, Status: status }) => {
    const objectType = people[person?.Type ?? ''];
    const response = answers.get(status ?? '');
    if (objectType === undefined || response === undefined) return [];
    return [{ ref: { objectType, id }, ...entry('name', person?.Name ?? undefined), response }];
  });
}

/** One person invited to a meeting, as the writes need it. */
export const RelationRow = z.looseObject({ Id: z.string(), RelationId: z.string(), Status: z.string().nullable() });
export type RelationRow = z.infer<typeof RelationRow>;

/** The people to invite, each once, with the status of the answer given for them. */
function invitedBy(wanted: readonly MeetingAttendee[]): Outcome<ReadonlyMap<string, string | undefined>> {
  const found = new Map<string, string | undefined>();
  for (const [index, { ref, response }] of wanted.entries()) {
    if (ref === undefined || !isPerson.has(ref.objectType)) {
      const message = 'This CRM invites contacts, leads and users only. Give the record of the person as ref.';
      return invalid(`attendees.${String(index)}`, message);
    }
    if (!found.has(ref.id)) found.set(ref.id, response === undefined ? undefined : statuses[response]);
  }
  return { ok: true, value: found };
}

/** Whether a person has to be invited again: an update cannot take an answer back. */
const again = (row: RelationRow, status: string | undefined) => status === unanswered && row.Status !== status;

/**
 * The subrequests that make the people of a meeting the ones in `wanted`: take away who is left out, change the answers
 * that differ, and invite who is new. An answer that is not given stays. `event` is the id of the meeting, or the
 * reference of one the same call creates.
 */
export function attendeeWrites(
  event: string,
  existing: readonly RelationRow[],
  wanted: readonly MeetingAttendee[],
): Outcome<readonly Subrequest[]> {
  const invited = invitedBy(wanted);
  if (!invited.ok) return invited;
  const status = invited.value;
  const kept = existing.filter((row) => status.has(row.RelationId) && !again(row, status.get(row.RelationId)));
  const removed = existing.filter((row) => !kept.includes(row)).map(({ Id }) => Id);
  const changed = kept.flatMap(({ Id: id, RelationId, Status }) => {
    const next = status.get(RelationId);
    return next === undefined || next === Status ? [] : [{ id, Status: next }];
  });
  const added = [...status]
    .filter(([id]) => !kept.some(({ RelationId }) => RelationId === id))
    .map(([id, next]) => ({ EventId: event, RelationId: id, Status: next ?? unanswered }));
  if (Math.max(removed.length, changed.length, added.length) > collectionLimit)
    return invalid('attendees', `A meeting can gain or lose at most ${collectionLimit} attendees in one write.`);
  return {
    ok: true,
    value: [
      ...removing('uninvited', removed),
      ...changing(relation, 'answered', changed),
      ...creating(relation, 'invited', added),
    ],
  };
}
