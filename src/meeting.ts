import type { Meeting, MeetingCreate, MeetingUpdate, RemoteId } from '@gimble/core';
import { type CallContext, fail, type FeatureOf, type ObjectHandler, type Outcome } from '@gimble/core/connector';
import { salesforceId } from './api.js';
import { messages } from './classify.js';
import { deletedWindowDays, readWrite, unreadable } from './features.js';
import { createdId, patches, type Subrequest } from './composite.js';
import { activityColumns, activitySteps, linksSent } from './map/activity.js';
import { attendeeColumns, attendeeWrites, RelationRow, unanswered } from './map/attendees.js';
import { changesTiming, meetingOf, meetingSent, type MeetingWrite } from './map/meeting.js';
import { queryEvery } from './query.js';
import { editOf, recordHandlers, viewOf } from './records.js';

const handlers = recordHandlers<Meeting, MeetingWrite>({
  objectType: 'meeting',
  sobject: 'Event',
  read: meetingOf,
  sent: meetingSent,
  columns: (fields) => [...activityColumns('EventWhoIds')(fields), attendeeColumns],
  // Every user who is invited gets an event of their own, which is the same meeting again.
  where: 'IsChild = false',
  steps: activitySteps,
});

/** The change to send, with the meeting as it is when the change moves it, so that what it leaves out is kept. */
async function withCurrent(ctx: CallContext, id: RemoteId, changes: MeetingUpdate): Promise<Outcome<MeetingWrite>> {
  if (!changesTiming(changes)) return { ok: true, value: changes };
  const current = await handlers.get(ctx, id, undefined);
  return current.ok ? { ok: true, value: { ...changes, current: current.value } } : current;
}

/** The writes that make the attendees the ones given, or none when they are not written. */
async function attending(ctx: CallContext, id: RemoteId, changes: MeetingUpdate) {
  const { attendees } = changes;
  if (attendees === undefined) return { ok: true, value: [] } as const;
  if (salesforceId.exec(id) === null) return fail('not_found', messages[404]);
  // Every column there is: the ones that tell a linked contact from an invited one exist with Shared Activities only.
  const soql = `SELECT FIELDS(STANDARD) FROM EventRelation WHERE EventId = '${id}'`;
  const existing = await queryEvery(ctx, { operation: 'meeting.update', soql, what: 'attendees' }, RelationRow);
  if (!existing.ok) return existing;
  // The vendor takes every answer back when the time changes, which the same call does first.
  const rows = changesTiming(changes) ? existing.value.map((row) => ({ ...row, Status: unanswered })) : existing.value;
  return attendeeWrites(id, rows, attendees);
}

/** A write of a meeting, and the writes beside it. */
interface Writes {
  readonly changes: MeetingWrite;
  readonly alongside: readonly Subrequest[];
}

/**
 * The same writes with the links of the meeting last. With Shared Activities on, a link makes, changes or takes away
 * the row of a person, which the writes of the people would then find changed.
 */
async function linkingLast(
  ctx: CallContext,
  event: string,
  { changes: { links, ...changes }, alongside }: Writes,
): Promise<Outcome<Writes>> {
  const view = await viewOf(ctx, 'meeting');
  if (!view.ok) return view;
  const body = linksSent(links, { view: view.value, people: 'EventWhoIds' });
  if (!body.ok) return body;
  const linked = patches('Event', event, { referenceId: 'linked', bodies: activitySteps(body.value) });
  return { ok: true, value: { changes, alongside: [...alongside, ...linked] } };
}

/** Whether a new meeting links to one of the people it invites. */
const linksToInvited = ({ links, attendees }: MeetingCreate) =>
  attendees.some(({ ref }) => links.some(({ id }) => id === ref?.id));

async function create(ctx: CallContext, input: MeetingCreate): Promise<Outcome<Meeting>> {
  const people = attendeeWrites(createdId, [], input.attendees);
  if (!people.ok) return people;
  const given = { changes: input, alongside: people.value };
  const writes = linksToInvited(input) ? await linkingLast(ctx, createdId, given) : { ok: true as const, value: given };
  return writes.ok ? handlers.create(ctx, writes.value.changes, writes.value.alongside) : writes;
}

export const meetings: ObjectHandler<Meeting, MeetingCreate, MeetingUpdate> = {
  list: handlers.list,
  get: (ctx, id, { fields }) => handlers.get(ctx, id, fields),
  create,
  update: async (ctx, id, edit) => {
    const changes = await withCurrent(ctx, id, edit.changes);
    if (!changes.ok) return changes;
    const people = await attending(ctx, id, edit.changes);
    if (!people.ok) return people;
    const given = { changes: changes.value, alongside: people.value };
    const both = edit.changes.links !== undefined && people.value.length > 0;
    const writes = both ? await linkingLast(ctx, id, given) : { ok: true as const, value: given };
    return writes.ok ? handlers.update(ctx, id, { ...editOf(edit), ...writes.value }) : writes;
  },
  delete: handlers.remove,
  listDeleted: handlers.listDeleted,
};

const kept = { ...readWrite, clearable: false };
const timing = { ...kept, requiredOnCreate: true };
const none = 0;

/**
 * What meetings support. A meeting is an event. It links to the records a task does. An all-day
 * meeting starts at midnight UTC and lasts whole days. Its attendees are contacts, leads and users. A meeting keeps
 * no HTML body.
 */
export const meetingFeatures: FeatureOf<'meeting'> = {
  modifiedSince: 'best_effort',
  searchFields: [],
  customFields: true,
  optimisticConcurrency: true,
  deletion: 'recoverable',
  deletedWindowDays,
  maxLinks: { user: none, pipeline: none, task: none, call: none, meeting: none, note: none, email: none },
  fields: {
    subject: readWrite,
    body: readWrite,
    bodyHtml: unreadable,
    ownerId: kept,
    startAt: timing,
    endAt: timing,
    allDay: kept,
    location: readWrite,
    attendees: kept,
    links: { ...kept, requiredOnCreate: true },
  },
};
