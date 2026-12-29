// Notes of an org: classic notes (`Note`), and enhanced ones (`ContentNote`) where the org has them. An org keeps the
// classic notes it had when it starts to use enhanced ones, so there both are read, and a new note is an enhanced one.
// Written from the pages named in map/note.ts and enhanced-note.ts, and:
// https://developer.salesforce.com/docs/atlas.en-us.api_meta.meta/api_meta/ (the Metadata API Developer Guide), page
// meta_enhancednotessettings.htm (enableEnhancedNotes: an org turns enhanced notes on)
import type { Note, NoteCreate, NoteUpdate, RemoteId } from '@gimble/server';
import {
  type CallContext,
  type FeatureOf,
  fail,
  type ObjectFeatures,
  type ObjectHandler,
  type Outcome,
} from '@gimble/server/connector';
import { messages } from './classify.js';
import { deletedPage } from './deleted.js';
import {
  createEnhanced,
  deletedEnhanced,
  deleteEnhanced,
  firstCursor,
  getEnhanced,
  isDocument,
  listEnhanced,
  updateEnhanced,
} from './enhanced-note.js';
import { deletedWindowDays, readOnly, readWrite, unreadable } from './features.js';
import { contentField, noteColumns, noteOf, noteSent } from './map/note.js';
import { invalid } from './map/record.js';
import { editOf, recordHandlers } from './records.js';

const kind = { objectType: 'note', sobject: 'Note' } as const;
const classic = recordHandlers<Note, NoteUpdate>({ ...kind, read: noteOf, sent: noteSent, columns: noteColumns });

type Handler = Required<Pick<ObjectHandler<Note, NoteCreate, NoteUpdate>, 'list' | 'update'>>;

/** Whether the org has enhanced notes: then the fields of notes hold their text. */
async function hasEnhanced(ctx: Pick<CallContext, 'fields'>): Promise<Outcome<boolean>> {
  const fields = await ctx.fields.definitions('note');
  return fields.ok ? { ok: true, value: fields.value.some(({ key }) => key === contentField) } : fields;
}

/** Whether the id is that of an enhanced note, or `not_found` for one in an org that has none. */
async function kindOf(ctx: CallContext, id: RemoteId): Promise<Outcome<'classic' | 'enhanced'>> {
  if (!isDocument(id)) return { ok: true, value: 'classic' };
  const enhanced = await hasEnhanced(ctx);
  if (!enhanced.ok) return enhanced;
  return enhanced.value ? { ok: true, value: 'enhanced' } : fail('not_found', messages[404]);
}

/** The classic notes page by page, then the enhanced ones, which a cursor that is an id reads on from. */
const list: Handler['list'] = async (ctx, query) => {
  if (query.cursor !== undefined && isDocument(query.cursor)) return listEnhanced(ctx, query);
  const page = await classic.list(ctx, query);
  if (!page.ok || page.value.nextCursor !== undefined) return page;
  const enhanced = await hasEnhanced(ctx);
  if (!enhanced.ok) return enhanced;
  if (!enhanced.value) return page;
  if (page.value.items.length === 0) return listEnhanced(ctx, { ...query, cursor: firstCursor });
  return { ok: true, value: { ...page.value, nextCursor: firstCursor } };
};

const update: Handler['update'] = async (ctx, id, edit) => {
  const of = await kindOf(ctx, id);
  if (!of.ok) return of;
  if (of.value === 'enhanced') return updateEnhanced(ctx, id, edit);
  if (edit.changes.links === undefined) return classic.update(ctx, id, editOf(edit));
  return invalid('links', 'This note is of the kind that stays on the record it was made on. Make a new note instead.');
};

export const notes: ObjectHandler<Note, NoteCreate, NoteUpdate> = {
  list,
  get: async (ctx, id, { fields }) => {
    const of = await kindOf(ctx, id);
    if (!of.ok) return of;
    return of.value === 'enhanced' ? getEnhanced(ctx, id) : classic.get(ctx, id, fields);
  },
  create: async (ctx, input) => {
    const enhanced = await hasEnhanced(ctx);
    if (!enhanced.ok) return enhanced;
    return enhanced.value ? createEnhanced(ctx, input) : classic.create(ctx, input);
  },
  update,
  delete: async (ctx, id, options) => {
    const of = await kindOf(ctx, id);
    if (!of.ok) return of;
    return of.value === 'enhanced' ? deleteEnhanced(ctx, id, options) : classic.remove(ctx, id, options);
  },
  listDeleted: async (ctx, query) => {
    const enhanced = await hasEnhanced(ctx);
    if (!enhanced.ok) return enhanced;
    return deletedPage(enhanced.value ? { ...kind, also: deletedEnhanced } : kind, ctx, query);
  },
};

const kept = { ...readWrite, clearable: false };
const links = { readable: true, writable: 'always', requiredOnCreate: true, clearable: false } as const;
const none = 0;
const one = 1;
const unlinked = { user: none, pipeline: none, task: none, call: none, meeting: none, note: none, email: none };

/**
 * What notes support in an org with enhanced notes. A note has a title, which it needs, and is on any number of
 * companies, contacts, leads and deals.
 */
export const noteFeatures: FeatureOf<'note'> = {
  modifiedSince: 'best_effort',
  searchFields: [],
  customFields: true,
  optimisticConcurrency: true,
  deletion: 'recoverable',
  deletedWindowDays,
  maxLinks: unlinked,
  fields: {
    subject: { ...kept, requiredOnCreate: true },
    body: readWrite,
    bodyHtml: readOnly,
    ownerId: kept,
    links,
  },
};

/**
 * What notes support in an org with classic notes only. A note is on exactly one company, contact, lead or deal, given
 * when it is created, and keeps no HTML.
 */
const classicFeatures: FeatureOf<'note'> = {
  ...noteFeatures,
  maxLinks: { ...unlinked, company: one, contact: one, lead: one, deal: one },
  fields: { ...noteFeatures.fields, bodyHtml: unreadable, links: { ...links, writable: 'create_only' } },
};

/** The features with those of notes that the org has. A user who may not see notes has what every org has. */
export async function narrowNotes(
  ctx: Pick<CallContext, 'fields'>,
  features: ObjectFeatures,
): Promise<Outcome<ObjectFeatures>> {
  const enhanced = await hasEnhanced(ctx);
  const hidden = !enhanced.ok && (enhanced.error.code === 'not_found' || enhanced.error.code === 'permission_denied');
  if (!enhanced.ok && !hidden) return enhanced;
  return { ok: true, value: enhanced.ok && enhanced.value ? features : { ...features, note: classicFeatures } };
}
