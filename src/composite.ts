// Several writes in one call that succeeds or fails whole. Written from:
// https://developer.salesforce.com/docs/atlas.en-us.api_rest.meta/api_rest/resources_composite_composite_post.htm and
// requests_composite.htm (POST composite with allOrNone, collateSubrequests and compositeRequest; each subrequest has
// a method, a url that starts with /services/data/vXX.X/, a referenceId, a body and httpHeaders; a later subrequest can
// name the id an earlier one made as @{referenceId.id}; it answers compositeResponse, one result per
// subrequest, in order)
// https://developer.salesforce.com/docs/atlas.en-us.api_rest.meta/api_rest/resources_composite_allornone.htm (with
// allOrNone the whole call is rolled back when one subrequest fails)
// https://developer.salesforce.com/docs/atlas.en-us.api_rest.meta/api_rest/ (the REST API Developer Guide), pages
// resources_composite_sobjects_collections_create.htm, resources_composite_sobjects_collections_update.htm and
// resources_composite_sobjects_collections_delete.htm (POST and PATCH composite/sobjects with allOrNone and records,
// each with attributes.type, the update with the id; DELETE composite/sobjects?ids=...&allOrNone=true; up to 200
// records or ids each)
import type { JsonObject } from '@gimble/core';
import type { CallContext, HttpRequest } from '@gimble/core/connector';
import { z } from 'zod';
import { rest, restPath } from './api.js';
import { Created } from './vendor/sobject.js';

/** One write of a composite call. The url is a REST path from the root of the host. */
export type Subrequest = Readonly<{
  method: 'POST' | 'PATCH' | 'DELETE';
  url: string;
  referenceId: string;
  body?: JsonObject;
  httpHeaders?: Readonly<Record<string, string>>;
}>;

/** The reference of the record a composite call writes first. */
export const recordReference = 'record';

/** The id of the record the first subrequest creates, for a later subrequest to name. */
export const createdId = `@{${recordReference}.id}`;

/** The most records one sObject Collections call takes. */
export const collectionLimit = 200;

const collection = restPath('composite/sobjects');
const all = (sobject: string, rows: readonly JsonObject[]): JsonObject => ({
  allOrNone: true,
  records: rows.map((row) => ({ attributes: { type: sobject }, ...row })),
});

// Each of these is one write of several records, all or none, or no write when there are no records.

/** Creates records of one object. */
export const creating = (sobject: string, referenceId: string, rows: readonly JsonObject[]): readonly Subrequest[] =>
  rows.length === 0 ? [] : [{ method: 'POST', url: collection, referenceId, body: all(sobject, rows) }];

/** Changes records of one object, each row with its id. */
export const changing = (sobject: string, referenceId: string, rows: readonly JsonObject[]): readonly Subrequest[] =>
  rows.length === 0 ? [] : [{ method: 'PATCH', url: collection, referenceId, body: all(sobject, rows) }];

/** Deletes the records with these ids. */
export const removing = (referenceId: string, ids: readonly string[]): readonly Subrequest[] =>
  ids.length === 0 ? [] : [{ method: 'DELETE', url: `${collection}?ids=${ids.join(',')}&allOrNone=true`, referenceId }];

/** Changes to one record in order, one write for each body. */
export const patches = (
  sobject: string,
  id: string,
  { referenceId, bodies }: { readonly referenceId: string; readonly bodies: readonly JsonObject[] },
): readonly Subrequest[] =>
  bodies.map((body, index) => ({
    method: 'PATCH',
    url: restPath(`sobjects/${sobject}/${id}`),
    referenceId: `${referenceId}${index}`,
    body,
  }));

/** One call that sends the subrequests in order, and rolls them all back when one fails. */
export const compositeRequest = (ctx: CallContext, operation: string, subrequests: readonly Subrequest[]) =>
  ({
    method: 'POST',
    url: rest(ctx.credentials, 'composite'),
    operation,
    retrySafe: false,
    auth: 'grant',
    body: { kind: 'json', value: { allOrNone: true, collateSubrequests: false, compositeRequest: subrequests } },
  }) satisfies HttpRequest;

/** The answer of a composite call whose first subrequest created a record. */
export const CompositeCreated = z.looseObject({
  compositeResponse: z.tuple([z.looseObject({ body: Created })], z.looseObject({})),
});
