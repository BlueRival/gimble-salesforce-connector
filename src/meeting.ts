import type { Meeting, MeetingCreate, MeetingUpdate, RemoteId } from '@gimble/server';
import { type CallContext, fail, type FeatureOf, type ObjectHandler, type Outcome } from '@gimble/server/connector';
import { salesforceId } from './api.js';
import { messages } from './classify.js';
import { deletedWindowDays, readWrite, unreadable } from './features.js';
import { createdId } from './composite.js';
import { activityColumns } from './map/activity.js';
import { attendeeColumns, attendeeWrites, RelationRow, unanswered } from './map/attendees.js';
import { changesTiming, meetingOf, meetingSent, type MeetingWrite } from './map/meeting.js';
import { queryEvery } from './query.js';
import { recordHandlers } from './records.js';

const handlers = recordHandlers<Meeting, MeetingWrite>({
  objectType: 'meeting',
  sobject: 'Event',
  read: meetingOf,
  sent: meetingSent,
  columns: (fields) => [...activityColumns(fields), attendeeColumns],
  // Every user who is invited gets an event of their own, which is the same meeting again.
  where: 'IsChild = false',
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
  const soql = `SELECT Id, RelationId, Status FROM EventRelation WHERE EventId = '${id}'`;
  const existing = await queryEvery(ctx, { operation: 'meeting.update', soql, what: 'attendees' }, RelationRow);
  if (!existing.ok) return existing;
  // The vendor takes every answer back when the time changes, which the same call does first.
  const rows = changesTiming(changes) ? existing.value.map((row) => ({ ...row, Status: unanswered })) : existing.value;
  return attendeeWrites(id, rows, attendees);
}

export const meetings: ObjectHandler<Meeting, MeetingCreate, MeetingUpdate> = {
  list: handlers.list,
  get: (ctx, id, { fields }) => handlers.get(ctx, id, fields),
  create: async (ctx, input) => {
    const people = attendeeWrites(createdId, [], input.attendees);
    return people.ok ? handlers.create(ctx, input, people.value) : people;
  },
  update: async (ctx, id, edit) => {
    const changes = await withCurrent(ctx, id, edit.changes);
    if (!changes.ok) return changes;
    const people = await attending(ctx, id, edit.changes);
    if (!people.ok) return people;
    const clear = edit.options.clear ?? [];
    return handlers.update(ctx, id, { changes: changes.value, clear, alongside: people.value });
  },
  delete: (ctx, id) => handlers.remove(ctx, id),
  listDeleted: handlers.listDeleted,
};

const kept = { ...readWrite, clearable: false };
const timing = { ...kept, requiredOnCreate: true };
const none = 0;

/**
 * What meetings support. A meeting is an event. It links to one contact or lead, and one company or deal. An all-day
 * meeting starts at midnight UTC and lasts whole days. Its attendees are contacts, leads and users. A meeting keeps
 * no HTML body.
 */
export const meetingFeatures: FeatureOf<'meeting'> = {
  modifiedSince: 'best_effort',
  searchFields: [],
  customFields: true,
  optimisticConcurrency: false,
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
