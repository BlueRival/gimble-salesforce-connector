// The handlers every Salesforce record object shares: list, get, create, update and delete. Written from:
// https://developer.salesforce.com/docs/atlas.en-us.api_rest.meta/api_rest/dome_query.htm (list and get with SOQL; a
// get is a query on the id, so that it reads the same columns as a list, related fields included)
// https://developer.salesforce.com/docs/atlas.en-us.api_rest.meta/api_rest/dome_sobject_create.htm (POST
// sobjects/{object}/, which answers with the new id)
// https://developer.salesforce.com/docs/atlas.en-us.api_rest.meta/api_rest/dome_update_fields.htm (PATCH
// sobjects/{object}/{id}, which answers with no body)
// https://developer.salesforce.com/docs/atlas.en-us.api_rest.meta/api_rest/dome_delete_record.htm (DELETE
// sobjects/{object}/{id}, which answers with no body)
// Deleted records are read from the delete log of the object (deleted.ts).
// https://developer.salesforce.com/docs/atlas.en-us.object_reference.meta/object_reference/system_fields.htm
// (SystemModstamp misses some changes, so modified-since is best effort)
// A search is a query with the object's condition, such as one on the name (organization.ts).
// A write that comes with other writes, such as a deal with its contact roles, is one composite call (composite.ts).
import type { FieldKey, JsonObject, ListQuery, ObjectType, Page, RemoteId } from '@gimble/core';
import { type CallContext, type DeletedQuery, fail, type HttpRequest, type Outcome } from '@gimble/core/connector';
import { z } from 'zod';
import { rest, restPath, salesforceId } from './api.js';
import { classify, messages } from './classify.js';
import { CompositeCreated, compositeRequest, patches, recordReference, type Subrequest } from './composite.js';
import { deletedPage } from './deleted.js';
import { entry, type Fields, text, type View } from './map/record.js';
import { soqlTime } from './map/time.js';
import { personsAmong } from './persons.js';
import { queryFirst, queryPage, read } from './query.js';
import type { Condition } from './search.js';
import { Created, SObject } from './vendor/sobject.js';
import { type Condition as Unchanged, conditionOf, versionColumn } from './version.js';

/** One kind of record: the object that holds it and how it becomes a unified record and back. */
export interface RecordKind<Unified, Changes> {
  readonly objectType: ObjectType;
  /** The API name of the object, such as `Account`. */
  readonly sobject: string;
  readonly read: (record: SObject, view: View) => Unified;
  readonly sent: (changes: Changes, view: View, clear: readonly string[]) => Outcome<JsonObject>;
  /** The columns to query, from the fields to read, when they differ: such as a field that is not a column. */
  readonly columns?: (fields: readonly string[]) => readonly string[];
  /** The changes that make a change of a record, in order, when the vendor does not take every change at once. */
  readonly steps?: (body: JsonObject) => readonly [JsonObject, ...JsonObject[]];
  /** The SOQL condition a row of the object meets to be one of these records, when not every row is. */
  readonly where?: string | ((fields: Fields) => string | undefined);
  /** The column that can hold the id of an account, which may be that of a person. */
  readonly accountColumn?: string;
  /** The account to delete in place of the record, when the vendor deletes it that way only. */
  readonly deletedThrough?: (ctx: CallContext, id: RemoteId, fields: Fields) => Promise<Outcome<string | undefined>>;
  /** The column that names the record a deleted record was merged into, when the object can be merged. */
  readonly mergeColumn?: string;
  /** False when the vendor lets no one change the fields a write would check the version with. */
  readonly versioned?: false;
}

/** The unified record, with the time of its last change as its version. */
function unified<Unified, Changes>(kind: RecordKind<Unified, Changes>, record: SObject, view: View): Unified {
  const version = kind.versioned === false ? undefined : text(record, versionColumn);
  return { ...kind.read(record, view), ...entry('version', version) };
}

/** The unified records of rows, with their links to person accounts made links to contacts. */
async function mapped<Unified, Changes>(
  kind: RecordKind<Unified, Changes>,
  ctx: CallContext,
  { operation, rows, view }: { readonly operation: string; readonly rows: readonly SObject[]; readonly view: View },
): Promise<Outcome<readonly Unified[]>> {
  const { accountColumn: column } = kind;
  const accounts = column === undefined ? [] : rows.map((row) => text(row, column));
  const persons = await personsAmong(ctx, operation, accounts);
  if (!persons.ok) return persons;
  const known = { ...view, persons: persons.value };
  return { ok: true, value: rows.map((row) => unified(kind, row, known)) };
}

/** The condition a row meets to be one of these records, in this org. */
const whereIn = <Unified, Changes>({ where }: RecordKind<Unified, Changes>, fields: Fields) =>
  typeof where === 'function' ? where(fields) : where;

/** The fields of the org when the kind depends on them, for an operation that needs no field otherwise. */
async function fieldsFor<Unified, Changes>(
  { objectType, where, deletedThrough }: RecordKind<Unified, Changes>,
  ctx: CallContext,
): Promise<Outcome<Fields>> {
  if (typeof where !== 'function' && deletedThrough === undefined) return { ok: true, value: { definitions: [] } };
  const definitions = await ctx.fields.definitions(objectType);
  return definitions.ok ? { ok: true, value: { definitions: definitions.value } } : definitions;
}

/** What the mapping of one kind of record needs to know of the org. */
export async function viewOf(ctx: CallContext, objectType: ObjectType): Promise<Outcome<View>> {
  const definitions = await ctx.fields.definitions(objectType);
  if (!definitions.ok) return definitions;
  const settings = await ctx.fields.settings();
  if (!settings.ok) return settings;
  return { ok: true, value: { definitions: definitions.value, settings: settings.value } };
}

/**
 * The fields to read: every field the org has that Gimble can read, with only the custom fields asked for when
 * `wanted` names some. A field that backs a unified field, and the version, are always read.
 */
function columnsOf({ definitions }: View, wanted: readonly FieldKey[] | undefined): readonly string[] {
  const kept = definitions.filter(
    ({ key, type, unifiedField }) =>
      type !== 'unsupported' &&
      (unifiedField !== undefined || key === versionColumn || wanted === undefined || wanted.includes(key)),
  );
  return ['Id', ...kept.map(({ key }) => key).filter((key) => key !== 'Id')];
}

const notFound = () => fail('not_found', messages[404]);

function selectOf<Unified, Changes>(
  { sobject, columns = (fields) => fields }: RecordKind<Unified, Changes>,
  view: View,
  wanted: readonly FieldKey[] | undefined,
): string {
  return `SELECT ${columns(columnsOf(view, wanted)).join(', ')} FROM ${sobject}`;
}

/** The conditions joined into a WHERE clause, or nothing when there are none. */
function whereOf(conditions: readonly (string | undefined)[]): string {
  const kept = conditions.filter((condition) => condition !== undefined);
  return kept.length === 0 ? '' : ` WHERE ${kept.join(' AND ')}`;
}

/** What a paged query reads: the rows that meet the condition, from the cursor on. */
interface Selection {
  readonly operation: string;
  readonly condition: Condition | undefined;
  readonly fields?: readonly FieldKey[];
  readonly cursor?: string;
}

async function selected<Unified, Changes>(
  kind: RecordKind<Unified, Changes>,
  ctx: CallContext,
  { operation, condition, fields, cursor }: Selection,
): Promise<Outcome<Page<Unified>>> {
  const view = await viewOf(ctx, kind.objectType);
  if (!view.ok) return view;
  const wanted = typeof condition === 'function' ? condition(view.value) : condition;
  const page = {
    operation,
    soql: `${selectOf(kind, view.value, fields)}${whereOf([whereIn(kind, view.value), wanted])} ORDER BY Id`,
    ...(cursor === undefined ? {} : { cursor }),
  };
  const got = await queryPage(ctx, page, { schema: SObject, map: (record) => record });
  if (!got.ok) return got;
  const items = await mapped(kind, ctx, { operation, rows: got.value.items, view: view.value });
  return items.ok ? { ok: true, value: { ...got.value, items: items.value } } : items;
}

function list<Unified, Changes>(
  kind: RecordKind<Unified, Changes>,
  ctx: CallContext,
  { modifiedSince, fields, cursor }: ListQuery,
): Promise<Outcome<Page<Unified>>> {
  return selected(kind, ctx, {
    operation: `${kind.objectType}.list`,
    condition: modifiedSince === undefined ? undefined : `SystemModstamp >= ${soqlTime(modifiedSince)}`,
    ...(fields === undefined ? {} : { fields }),
    ...(cursor === undefined ? {} : { cursor }),
  });
}

/** The address of one record, or of the object when there is no id. */
const recordUrl = (ctx: CallContext, sobject: string, id?: RemoteId) =>
  rest(ctx.credentials, id === undefined ? `sobjects/${sobject}` : `sobjects/${sobject}/${id}`);

async function readBack<Unified, Changes>(
  kind: RecordKind<Unified, Changes>,
  ctx: CallContext,
  { id, view, wanted }: { readonly id: RemoteId; readonly view: View; readonly wanted?: readonly FieldKey[] },
): Promise<Outcome<Unified>> {
  // The id is a Salesforce id: get and update check it, and a create's answer is parsed with the same pattern.
  const soql = `${selectOf(kind, view, wanted)}${whereOf([`Id = '${id}'`, whereIn(kind, view)])}`;
  const operation = `${kind.objectType}.get`;
  const got = await queryFirst(ctx, { operation, soql }, SObject);
  if (!got.ok) return got;
  if (got.value === undefined) return notFound();
  const items = await mapped(kind, ctx, { operation, rows: [got.value], view });
  if (!items.ok) return items;
  const [found] = items.value;
  return found === undefined ? notFound() : { ok: true, value: found };
}

async function get<Unified, Changes>(
  kind: RecordKind<Unified, Changes>,
  ctx: CallContext,
  { id, fields }: { readonly id: RemoteId; readonly fields: readonly FieldKey[] | undefined },
): Promise<Outcome<Unified>> {
  if (salesforceId.exec(id) === null) return notFound();
  const view = await viewOf(ctx, kind.objectType);
  if (!view.ok) return view;
  return readBack(kind, ctx, { id, view: view.value, ...(fields === undefined ? {} : { wanted: fields }) });
}

const sending = (request: HttpRequest, body: JsonObject): HttpRequest => ({
  ...request,
  body: { kind: 'json', value: body },
});

/** The object a write goes to. */
type Target = Readonly<{ objectType: ObjectType; sobject: string }>;

/** The writes of a record that come after its own, in the same call. */
type Alongside = readonly Subrequest[];

/** Creates the record, in one composite call with the writes alongside when there are any, and gives its id. */
async function created(
  { objectType, sobject }: Target,
  ctx: CallContext,
  { body, alongside }: { readonly body: JsonObject; readonly alongside: Alongside },
): Promise<Outcome<RemoteId>> {
  const operation = `${objectType}.create`;
  if (alongside.length > 0) {
    const first: Subrequest = {
      method: 'POST',
      url: restPath(`sobjects/${sobject}`),
      referenceId: recordReference,
      body,
    };
    const made = await ctx.http.json(
      compositeRequest(ctx, operation, [first, ...alongside]),
      CompositeCreated,
      classify,
    );
    return made.ok ? { ok: true, value: made.value.value.compositeResponse[0].body.id } : made;
  }
  const request = { ...read(recordUrl(ctx, sobject), operation), method: 'POST', retrySafe: false } as const;
  const made = await ctx.http.json(sending(request, body), Created, classify);
  return made.ok ? { ok: true, value: made.value.value.id } : made;
}

async function create<Unified, Changes>(
  kind: RecordKind<Unified, Changes>,
  ctx: CallContext,
  { changes, alongside }: { readonly changes: Changes; readonly alongside: Alongside },
): Promise<Outcome<Unified>> {
  const view = await viewOf(ctx, kind.objectType);
  if (!view.ok) return view;
  const body = kind.sent(changes, view.value, []);
  if (!body.ok) return body;
  const made = await created(kind, ctx, { body: body.value, alongside });
  if (!made.ok) return made;
  return readBack(kind, ctx, { id: made.value, view: view.value });
}

const Row = z.looseObject({ Id: z.string() });

/**
 * Whether the record with this id is one of these records, checked only when not every row of the object is: so that
 * a change or a delete never reaches a row of another kind.
 */
async function isOne<Unified, Changes>(
  kind: RecordKind<Unified, Changes>,
  ctx: CallContext,
  { id, operation, fields }: { readonly id: RemoteId; readonly operation: string; readonly fields: Fields },
): Promise<Outcome<void>> {
  const { objectType, sobject } = kind;
  const where = whereIn(kind, fields);
  if (where === undefined) return { ok: true, value: undefined };
  const soql = `SELECT Id FROM ${sobject}${whereOf([`Id = '${id}'`, where])}`;
  const got = await queryFirst(ctx, { operation: `${objectType}.${operation}`, soql }, Row);
  if (!got.ok) return got;
  return got.value === undefined ? notFound() : { ok: true, value: undefined };
}

interface Edit<Changes> {
  readonly changes: Changes;
  readonly clear: readonly string[];
  /** Writes to send with the change, in the same call. */
  readonly alongside?: Alongside;
  /** The version the record must still have. */
  readonly expectedVersion?: string | undefined;
}

/** What a change sends: the fields, the writes beside it, and the condition on the version. */
interface Sent {
  readonly id: RemoteId;
  readonly body: JsonObject;
  readonly alongside: Alongside;
  readonly unchanged: Unchanged | undefined;
}

/**
 * Changes the record, in one composite call with the writes alongside when there are any. There the record's own
 * change is left out when it changes no field and has no version to check.
 */
async function changed(
  { objectType, sobject }: Target,
  ctx: CallContext,
  { id, body, alongside, unchanged }: Sent,
): Promise<Outcome<void>> {
  const operation = `${objectType}.update`;
  const own: Subrequest = {
    method: 'PATCH',
    url: restPath(`sobjects/${sobject}/${id}`),
    referenceId: recordReference,
    body,
    ...entry('httpHeaders', unchanged),
  };
  const needed = Object.keys(body).length > 0 || unchanged !== undefined;
  // Sent again after it was done, a change with a condition would find the record newer and report a conflict.
  const alone = { ...read(recordUrl(ctx, sobject, id), operation), method: 'PATCH' } as const;
  const request =
    alongside.length > 0
      ? compositeRequest(ctx, operation, [...(needed ? [own] : []), ...alongside])
      : sending(unchanged === undefined ? alone : { ...alone, headers: unchanged, retrySafe: false }, body);
  const done = await ctx.http.text(request, classify);
  return done.ok ? { ok: true, value: undefined } : done;
}

/** The first change of a record, and the ones that follow it in the same call. */
function inSteps<Unified, Changes>(
  { sobject, steps = (whole) => [whole] }: RecordKind<Unified, Changes>,
  id: RemoteId,
  whole: JsonObject,
) {
  const [body, ...bodies] = steps(whole);
  return { body, later: patches(sobject, id, { referenceId: 'step', bodies }) };
}

async function update<Unified, Changes>(
  kind: RecordKind<Unified, Changes>,
  ctx: CallContext,
  { id, changes, clear, alongside = [], expectedVersion }: Edit<Changes> & { readonly id: RemoteId },
): Promise<Outcome<Unified>> {
  if (salesforceId.exec(id) === null) return notFound();
  const unchanged = conditionOf(expectedVersion);
  if (!unchanged.ok) return unchanged;
  const view = await viewOf(ctx, kind.objectType);
  if (!view.ok) return view;
  const one = await isOne(kind, ctx, { id, operation: 'update', fields: view.value });
  if (!one.ok) return one;
  const body = kind.sent(changes, view.value, clear);
  if (!body.ok) return body;
  const sent = { ...inSteps(kind, id, body.value), id, unchanged: unchanged.value };
  const done = await changed(kind, ctx, { ...sent, alongside: [...sent.later, ...alongside] });
  if (!done.ok) return done;
  return readBack(kind, ctx, { id, view: view.value });
}

/** The delete of a record, behind a change of nothing that fails the whole call when the record is newer. */
function deleting(
  ctx: CallContext,
  {
    target,
    id,
    account,
    unchanged,
  }: {
    readonly target: Target;
    readonly id: RemoteId;
    /** The account to delete in place of the record. */
    readonly account: string | undefined;
    readonly unchanged: Unchanged | undefined;
  },
) {
  const { objectType, sobject } = target;
  const operation = `${objectType}.delete`;
  const own = `sobjects/${sobject}/${id}`;
  const gone = account === undefined ? own : `sobjects/Account/${account}`;
  if (unchanged === undefined) {
    return { ...read(rest(ctx.credentials, gone), operation), method: 'DELETE' } satisfies HttpRequest;
  }
  return compositeRequest(ctx, operation, [
    { method: 'PATCH', url: restPath(own), referenceId: 'check', body: {}, httpHeaders: unchanged },
    { method: 'DELETE', url: restPath(gone), referenceId: recordReference },
  ]);
}

/** The request that deletes a record of this kind, once it is known to be one. */
async function removal<Unified, Changes>(
  kind: RecordKind<Unified, Changes>,
  ctx: CallContext,
  { id, unchanged }: { readonly id: RemoteId; readonly unchanged: Unchanged | undefined },
): Promise<Outcome<HttpRequest>> {
  const fields = await fieldsFor(kind, ctx);
  if (!fields.ok) return fields;
  const one = await isOne(kind, ctx, { id, operation: 'delete', fields: fields.value });
  if (!one.ok) return one;
  const account = await kind.deletedThrough?.(ctx, id, fields.value);
  if (account?.ok === false) return account;
  return { ok: true, value: deleting(ctx, { target: kind, id, account: account?.value, unchanged }) };
}

async function remove<Unified, Changes>(
  kind: RecordKind<Unified, Changes>,
  ctx: CallContext,
  { id, expectedVersion }: { readonly id: RemoteId; readonly expectedVersion: string | undefined },
): Promise<Outcome<void>> {
  if (salesforceId.exec(id) === null) return notFound();
  const unchanged = conditionOf(expectedVersion);
  if (!unchanged.ok) return unchanged;
  const request = await removal(kind, ctx, { id, unchanged: unchanged.value });
  if (!request.ok) return request;
  const done = await ctx.http.text(request.value, classify);
  return done.ok ? { ok: true, value: undefined } : done;
}

async function listDeleted<Unified, Changes>(
  kind: RecordKind<Unified, Changes>,
  ctx: CallContext,
  query: DeletedQuery,
) {
  const { objectType, sobject, mergeColumn } = kind;
  const fields = await fieldsFor(kind, ctx);
  if (!fields.ok) return fields;
  const where = whereIn(kind, fields.value);
  return deletedPage(
    { objectType, sobject, ...entry('where', where), ...entry('mergeColumn', mergeColumn) },
    ctx,
    query,
  );
}

/** The handlers of one kind of record, with the operations named `<objectType>.<operation>`. */
export function recordHandlers<Unified, Changes>(kind: RecordKind<Unified, Changes>) {
  return {
    list: (ctx: CallContext, query: ListQuery) => list(kind, ctx, query),
    /** The records that meet a SOQL condition, read from the cursor on. */
    search: (ctx: CallContext, { condition, cursor }: { readonly condition: Condition; readonly cursor?: string }) =>
      selected(kind, ctx, {
        operation: `${kind.objectType}.search`,
        condition,
        ...(cursor === undefined ? {} : { cursor }),
      }),
    get: (ctx: CallContext, id: RemoteId, fields: readonly FieldKey[] | undefined) => get(kind, ctx, { id, fields }),
    create: (ctx: CallContext, changes: Changes, alongside: Alongside = []) =>
      create(kind, ctx, { changes, alongside }),
    update: (ctx: CallContext, id: RemoteId, edit: Edit<Changes>) => update(kind, ctx, { id, ...edit }),
    remove: (ctx: CallContext, id: RemoteId, { expectedVersion }: { readonly expectedVersion?: string }) =>
      remove(kind, ctx, { id, expectedVersion }),
    listDeleted: (ctx: CallContext, query: DeletedQuery) => listDeleted(kind, ctx, query),
  };
}

/** The part of an update that every object takes the same way. */
export const editOf = <Changes>({ changes, options }: Given<Changes>): Edit<Changes> => ({
  changes,
  clear: options.clear ?? [],
  expectedVersion: options.expectedVersion,
});
interface Given<Changes> {
  readonly changes: Changes;
  readonly options: { readonly clear?: readonly string[]; readonly expectedVersion?: string };
}
