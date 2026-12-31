// Salesforce's enhanced notes (`ContentNote`), which are documents, as unified notes. Written from:
// https://developer.salesforce.com/docs/atlas.en-us.object_reference.meta/object_reference/ (the Object Reference),
// page sforce_api_objects_contentnote.htm (create, delete, query and update; "Notes must be enabled"), page
// sforce_api_objects_contentdocumentlink.htm (a query must name the document or the linked record), and page
// sforce_api_objects_contentdocument.htm (a deleted document goes to the Recycle Bin)
// https://developer.salesforce.com/docs/atlas.en-us.uiapi.meta/uiapi/ (the User Interface API Developer Guide), page
// ui_api_resources_record_get_multiple.htm (GET ui-api/records/batch/{ids}?fields=, up to 200 records, with a status
// for each)
// Seen on an org on 2026-12-28: a query gives an address in place of the text of a note, and that call gives the text;
// `hasErrors` can be true when every record is there; the object has no SystemModstamp and no delete log; a change of a
// note ignores If-Unmodified-Since, and a change of nothing on its document heeds it; the time of the last change stays
// when only the links change; a change of the text without the title makes the title the word "null".
import type { ListQuery, Note, NoteCreate, NoteUpdate, Page, RemoteId } from '@gimble/core';
import {
  type CallContext,
  type DeletedQuery,
  fail,
  type HttpRequest,
  type ObjectHandler,
  type Outcome,
} from '@gimble/core/connector';
import { z } from 'zod';
import { rest, restPath } from './api.js';
import { classify, messages } from './classify.js';
import { CompositeCreated, compositeRequest, createdId, recordReference, type Subrequest } from './composite.js';
import type { Deletion } from './deleted.js';
import { enhancedOf, LinkRow, linkWrites, noteFields } from './map/enhanced-note.js';
import { contentField } from './map/note.js';
import { entry, text } from './map/record.js';
import { soqlTime } from './map/time.js';
import { personsAmong } from './persons.js';
import { foreignCursor, queryFirst, queryWhole, read } from './query.js';
import { DeletedRow } from './vendor/deleted.js';
import { SObject } from './vendor/sobject.js';
import { type Condition, conditionOf } from './version.js';

type Handler = ObjectHandler<Note, NoteCreate, NoteUpdate>;
type Edit = Parameters<NonNullable<Handler['update']>>[2];

/** Whether the id is that of a document, as an enhanced note is. The id of a classic note starts with 002. */
export const isDocument = (id: string) => id.startsWith('069');

/** The most notes on one page: their text is read in one call. */
const pageSize = 200;
const cursorPattern = /^069[A-Za-z0-9]{12}(?:[A-Za-z0-9]{3})?$/u;
/** The cursor of the first page. */
export const firstCursor = '069000000000000AAA';

const ok = <T>(value: T): Outcome<T> => ({ ok: true, value });
const notFound = () => fail('not_found', messages[404]);
const note = (id?: string) => (id === undefined ? 'sobjects/ContentNote' : `sobjects/ContentNote/${id}`);
const document = (id: string) => restPath(`sobjects/ContentDocument/${id}`);

/** Every link of the notes, those to their owners included. */
function linksOf(ctx: CallContext, operation: string, ids: readonly string[]) {
  const list = ids.map((id) => `'${id}'`).join(', ');
  const soql =
    'SELECT Id, ContentDocumentId, LinkedEntityId, LinkedEntity.Type FROM ContentDocumentLink ' +
    `WHERE ContentDocumentId IN (${list})`;
  return queryWhole(ctx, { operation, soql }, LinkRow);
}

const NoteText = z.looseObject({
  id: z.string(),
  fields: z.looseObject({ [contentField]: z.looseObject({ value: z.string().nullable() }) }),
});
/** One result for each id: the note, or a list of errors for one that is gone. */
const Texts = z.looseObject({
  results: z.array(z.looseObject({ result: z.union([NoteText, z.array(z.looseObject({}))]) })),
});

/** The HTML of each note, by id. A note that was deleted after its row was read has none. */
async function textsOf(ctx: CallContext, operation: string, ids: readonly string[]) {
  const url = rest(ctx.credentials, `ui-api/records/batch/${ids.join(',')}`);
  const request = { ...read(url, operation), query: { fields: `ContentNote.${contentField}` } };
  const got = await ctx.http.json(request, Texts, classify);
  if (!got.ok) return got;
  const found = got.value.value.results.flatMap(({ result }): readonly (readonly [string, string])[] => {
    if (Array.isArray(result)) return [];
    const value = result.fields[contentField].value ?? '';
    return [[result.id, Buffer.from(value, 'base64').toString('utf8')]];
  });
  return ok(new Map(found));
}

/** The unified notes of note rows, each with its text and its links. */
async function notesOf(ctx: CallContext, operation: string, rows: readonly SObject[]) {
  if (rows.length === 0) return ok([]);
  const ids = rows.map(({ Id }) => Id);
  const texts = await textsOf(ctx, operation, ids);
  if (!texts.ok) return texts;
  const links = await linksOf(ctx, operation, ids);
  if (!links.ok) return links;
  const accounts = links.value.map(({ LinkedEntityId }) => LinkedEntityId);
  const persons = await personsAmong(ctx, operation, accounts);
  if (!persons.ok) return persons;
  const linked = (id: string) => ({
    links: links.value.filter(({ ContentDocumentId }) => ContentDocumentId === id),
    persons: persons.value,
  });
  return ok(rows.map((row) => enhancedOf(row, texts.value.get(row.Id), linked(row.Id))));
}

const select = 'SELECT Id, Title, OwnerId, CreatedDate, LastModifiedDate FROM ContentNote WHERE';

/** One page of the enhanced notes after the one the cursor names, in the order of their ids. */
export async function listEnhanced(
  ctx: CallContext,
  { modifiedSince, cursor = firstCursor }: ListQuery,
): Promise<Outcome<Page<Note>>> {
  if (!cursorPattern.test(cursor)) return foreignCursor();
  const operation = 'note.list';
  const since = modifiedSince === undefined ? '' : ` AND LastModifiedDate >= ${soqlTime(modifiedSince)}`;
  const soql = `${select} Id > '${cursor}'${since} ORDER BY Id LIMIT ${pageSize}`;
  const rows = await queryWhole(ctx, { operation, soql }, SObject);
  if (!rows.ok) return rows;
  const items = await notesOf(ctx, operation, rows.value);
  if (!items.ok) return items;
  const last = rows.value.length === pageSize ? rows.value.at(-1)?.Id : undefined;
  return ok({ items: items.value, ...entry('nextCursor', last) });
}

/** The row of a note, or `not_found`: also for a file that is no note, which has the same kind of id. */
async function rowOf(ctx: CallContext, operation: string, id: RemoteId): Promise<Outcome<SObject>> {
  const got = await queryFirst(ctx, { operation, soql: `${select} Id = '${id}'` }, SObject);
  if (!got.ok) return got;
  return got.value === undefined ? notFound() : ok(got.value);
}

export async function getEnhanced(ctx: CallContext, id: RemoteId): Promise<Outcome<Note>> {
  const row = await rowOf(ctx, 'note.get', id);
  if (!row.ok) return row;
  const notes = await notesOf(ctx, 'note.get', [row.value]);
  if (!notes.ok) return notes;
  const [found] = notes.value;
  return found === undefined ? notFound() : ok(found);
}

/** Creates the note and its links in one call, all or none. */
export async function createEnhanced(ctx: CallContext, input: NoteCreate): Promise<Outcome<Note>> {
  const links = linkWrites(createdId, [], input.links);
  if (!links.ok) return links;
  const body = { ...noteFields(input, []), ...entry('OwnerId', input.ownerId) };
  const own: Subrequest = { method: 'POST', url: restPath(note()), referenceId: recordReference, body };
  const request = compositeRequest(ctx, 'note.create', [own, ...links.value]);
  const made = await ctx.http.json(request, CompositeCreated, classify);
  return made.ok ? getEnhanced(ctx, made.value.value.compositeResponse[0].body.id) : made;
}

/** A change of nothing that fails the whole call when the note is newer. A note heeds the condition on its document. */
const checks = (id: RemoteId, unchanged: Condition | undefined): readonly Subrequest[] =>
  unchanged === undefined
    ? []
    : [{ method: 'PATCH', url: document(id), referenceId: 'check', body: {}, httpHeaders: unchanged }];

/**
 * The subrequests that change the fields of a note: its title and text, and its owner, which is on its document. The
 * title it has goes with every change of the text: without one, the note gets the title "null".
 */
function changesOf(id: RemoteId, row: SObject, { changes, options }: Edit): readonly Subrequest[] {
  const sent = noteFields(changes, options.clear ?? []);
  const body = 'Content' in sent ? { ...entry('Title', text(row, 'Title')), ...sent } : sent;
  const own: Subrequest = { method: 'PATCH', url: restPath(note(id)), referenceId: recordReference, body };
  const { ownerId } = changes;
  return [
    ...(Object.keys(body).length > 0 ? [own] : []),
    ...(ownerId === undefined
      ? []
      : [{ method: 'PATCH', url: document(id), referenceId: 'owner', body: { OwnerId: ownerId } } as const]),
  ];
}

/** The subrequests that make the links the ones wanted, or none when the write names no links. */
async function relinked(ctx: CallContext, id: RemoteId, wanted: NoteUpdate['links']) {
  if (wanted === undefined) return ok<readonly Subrequest[]>([]);
  const existing = await linksOf(ctx, 'note.update', [id]);
  return existing.ok ? linkWrites(id, existing.value, wanted) : existing;
}

export async function updateEnhanced(ctx: CallContext, id: RemoteId, edit: Edit): Promise<Outcome<Note>> {
  const operation = 'note.update';
  const unchanged = conditionOf(edit.options.expectedVersion);
  if (!unchanged.ok) return unchanged;
  const row = await rowOf(ctx, operation, id);
  if (!row.ok) return row;
  const links = await relinked(ctx, id, edit.changes.links);
  if (!links.ok) return links;
  const writes = [...checks(id, unchanged.value), ...changesOf(id, row.value, edit), ...links.value];
  if (writes.length > 0) {
    const done = await ctx.http.text(compositeRequest(ctx, operation, writes), classify);
    if (!done.ok) return done;
  }
  return getEnhanced(ctx, id);
}

/** Deletes the note. Its id is checked to be that of a note first: a delete takes the id of any file. */
export async function deleteEnhanced(
  ctx: CallContext,
  id: RemoteId,
  { expectedVersion }: { readonly expectedVersion?: string },
): Promise<Outcome<void>> {
  const operation = 'note.delete';
  const unchanged = conditionOf(expectedVersion);
  if (!unchanged.ok) return unchanged;
  const row = await rowOf(ctx, operation, id);
  if (!row.ok) return row;
  const alone: HttpRequest = { ...read(rest(ctx.credentials, note(id)), operation), method: 'DELETE' };
  const own: Subrequest = { method: 'DELETE', url: restPath(note(id)), referenceId: recordReference };
  const check = checks(id, unchanged.value);
  const request = check.length === 0 ? alone : compositeRequest(ctx, operation, [...check, own]);
  const done = await ctx.http.text(request, classify);
  return done.ok ? ok(undefined) : done;
}

/** The enhanced notes deleted since `since` that the recycle bin still holds. They have no delete log. */
export async function deletedEnhanced(
  ctx: CallContext,
  { since }: DeletedQuery,
): Promise<Outcome<readonly Deletion[]>> {
  const soql =
    'SELECT Id, LastModifiedDate FROM ContentNote ' +
    `WHERE IsDeleted = true AND LastModifiedDate >= ${soqlTime(since)}`;
  const got = await queryWhole(ctx, { operation: 'note.list_deleted', soql, resource: 'queryAll' }, DeletedRow);
  return got.ok ? ok(got.value.map(({ Id, LastModifiedDate }) => ({ id: Id, deletedAt: LastModifiedDate }))) : got;
}
