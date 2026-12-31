import type { LoggedEmail, LoggedEmailCreate, LoggedEmailUpdate } from '@gimble/core';
import type { FeatureOf, ObjectHandler } from '@gimble/core/connector';
import { deletedWindowDays, unreadable } from './features.js';
import { draftStatus, emailChanged, emailColumns, emailOf, emailSent, peopleWrites } from './map/email.js';
import { recordHandlers } from './records.js';

const kind = {
  objectType: 'email',
  sobject: 'EmailMessage',
  read: emailOf,
  sent: emailSent,
  columns: emailColumns,
  accountColumn: 'RelatedToId',
  where: `Status != '${draftStatus}'`,
  versioned: false,
} as const;
const handlers = recordHandlers<LoggedEmail, LoggedEmailUpdate>(kind);
/** An update sends other fields than a create: the vendor lets an update of a sent email change only custom fields. */
const changing = recordHandlers<LoggedEmail, LoggedEmailUpdate>({ ...kind, sent: emailChanged });

/** Emails. An update changes custom fields only; core lists it when the org has a custom field that can be written. */
export const emails: ObjectHandler<LoggedEmail, LoggedEmailCreate, LoggedEmailUpdate> = {
  list: handlers.list,
  get: (ctx, id, { fields }) => handlers.get(ctx, id, fields),
  create: async (ctx, input) => {
    const people = peopleWrites(input.links);
    return people.ok ? handlers.create(ctx, input, people.value) : people;
  },
  update: (ctx, id, edit) => changing.update(ctx, id, { changes: edit.changes, clear: [] }),
  delete: handlers.remove,
  listDeleted: handlers.listDeleted,
};

const createOnly = { readable: true, writable: 'create_only', requiredOnCreate: false, clearable: false } as const;
const none = 0;
const one = 1;

/**
 * What emails support. An email is about one organization or deal and involves any number of contacts and leads, given
 * when it is logged. It has no owner.
 */
export const emailFeatures: FeatureOf<'email'> = {
  modifiedSince: 'best_effort',
  searchFields: [],
  customFields: true,
  optimisticConcurrency: false,
  deletion: 'recoverable',
  deletedWindowDays,
  maxLinks: {
    organization: one,
    deal: one,
    user: none,
    pipeline: none,
    task: none,
    call: none,
    meeting: none,
    note: none,
    email: none,
  },
  fields: {
    subject: createOnly,
    body: createOnly,
    bodyHtml: createOnly,
    ownerId: unreadable,
    at: { ...createOnly, requiredOnCreate: true },
    direction: createOnly,
    from: createOnly,
    to: createOnly,
    cc: createOnly,
    links: { ...createOnly, requiredOnCreate: true },
  },
};
