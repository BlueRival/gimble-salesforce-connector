// Reading records with SOQL, page by page, written from:
// https://developer.salesforce.com/docs/atlas.en-us.api_rest.meta/api_rest/dome_query.htm (GET query/?q=, and the
// nextRecordsUrl of a page, such as /services/data/v67.0/query/01gD0000002HU6KIAW-2000, read with no parameters)
// https://developer.salesforce.com/docs/atlas.en-us.api_rest.meta/api_rest/resources_queryall.htm (GET queryAll/?q=,
// which also reads records that were deleted or merged away, until they leave the recycle bin)
// https://developer.salesforce.com/docs/atlas.en-us.api_rest.meta/api_rest/resources_composite_composite_post.htm (a
// subrequest may be a query)
import type { Page } from '@gimble/server';
import { type FieldsContext, fail, type HttpRequest, type Outcome } from '@gimble/server/connector';
import type { z } from 'zod';
import { given, rest, restPath } from './api.js';
import { classify } from './classify.js';
import { compositeQueryOf, queryOf } from './vendor/query.js';

const nextRecords = /^\/services\/data\/v\d+\.\d+\/query(?:All)?\/[A-Za-z0-9-]+$/;

export const read = (url: string, operation: string): HttpRequest => ({
  method: 'GET',
  url,
  operation,
  retrySafe: true,
  auth: 'grant',
});

/** A query and the page of it to read: the first one, or the one a cursor names. */
interface Query {
  readonly operation: string;
  readonly soql: string;
  readonly cursor?: string;
}

/** The answer to a cursor that did not come from the list it is given to. */
export const foreignCursor = () =>
  fail('validation_failed', 'This cursor did not come from this list. Start the list again without it.', {
    issues: [{ path: 'cursor', message: 'Use the nextCursor of the page before.' }],
  });

/**
 * The longest query to send in the address of a request. No limit is documented. Seen in an org: an address of 20,761
 * characters passed and one of 23,061 was refused, and the headers count too.
 */
const longestInAddress = 15_000;

interface Soql {
  readonly operation: string;
  readonly soql: string;
  /** `queryAll` also reads deleted records, while the recycle bin holds them. */
  readonly resource?: 'query' | 'queryAll';
}

/**
 * Sends a query and gives its first page. A query with the names of very many fields is too long for an address, so it
 * goes in the body of a composite call, which reads the same.
 */
async function firstPage<Raw>(
  ctx: FieldsContext,
  { operation, soql, resource = 'query' }: Soql,
  schema: z.ZodType<Raw>,
) {
  const encoded = encodeURIComponent(soql);
  if (encoded.length <= longestInAddress) {
    const request = { ...read(rest(ctx.credentials, resource), operation), query: { q: soql } };
    const got = await ctx.http.json(request, queryOf(schema), classify);
    return got.ok ? { ok: true as const, value: got.value.value } : got;
  }
  const part = { method: 'GET', url: `${restPath(resource)}?q=${encoded}`, referenceId: 'query' };
  const request: HttpRequest = {
    ...read(rest(ctx.credentials, 'composite'), operation),
    method: 'POST',
    body: { kind: 'json', value: { compositeRequest: [part] } },
  };
  const got = await ctx.http.json(request, compositeQueryOf(schema), classify);
  return got.ok ? { ok: true as const, value: got.value.value.compositeResponse[0].body } : got;
}

/** The page a cursor names. */
async function laterPage<Raw>(
  ctx: FieldsContext,
  { operation, cursor }: { readonly operation: string; readonly cursor: string },
  schema: z.ZodType<Raw>,
) {
  if (nextRecords.exec(cursor) === null) return foreignCursor();
  const got = await ctx.http.json(read(given(ctx.credentials, cursor), operation), queryOf(schema), classify);
  return got.ok ? { ok: true as const, value: got.value.value } : got;
}

/** One page of the records a SOQL query finds. The cursor is the next records URL of the page before. */
export async function queryPage<Raw, Unified>(
  ctx: FieldsContext,
  { operation, soql, cursor }: Query,
  { schema, map }: { readonly schema: z.ZodType<Raw>; readonly map: (raw: Raw) => Unified },
): Promise<Outcome<Page<Unified>>> {
  const got = await (cursor === undefined
    ? firstPage(ctx, { operation, soql }, schema)
    : laterPage(ctx, { operation, cursor }, schema));
  if (!got.ok) return got;
  const { records, nextRecordsUrl } = got.value;
  return { ok: true, value: { items: records.map(map), ...(nextRecordsUrl ? { nextCursor: nextRecordsUrl } : {}) } };
}

/** The first record a SOQL query finds, read in one call. */
export async function queryFirst<Raw>(
  ctx: FieldsContext,
  query: Soql,
  schema: z.ZodType<Raw>,
): Promise<Outcome<Raw | undefined>> {
  const got = await firstPage(ctx, query, schema);
  return got.ok ? { ok: true, value: got.value.records[0] } : got;
}

/** A query that is read in one call. */
interface WholeQuery extends Soql {
  /** What the records are, for the message when there are too many. */
  readonly what: string;
}

/** Every record a SOQL query finds, read in one call, or `unsupported` when there are more than one call returns. */
export async function queryEvery<Raw>(
  ctx: FieldsContext,
  { what, ...query }: WholeQuery,
  schema: z.ZodType<Raw>,
): Promise<Outcome<readonly Raw[]>> {
  const got = await firstPage(ctx, query, schema);
  if (!got.ok) return got;
  const { records, nextRecordsUrl } = got.value;
  if (nextRecordsUrl) return fail('unsupported', `This account has more ${what} than this connection reads at once.`);
  return { ok: true, value: records };
}

/** Every record a SOQL query finds, page after page. For a query whose number of records has a bound. */
export async function queryWhole<Raw>(
  ctx: FieldsContext,
  query: Soql,
  schema: z.ZodType<Raw>,
): Promise<Outcome<readonly Raw[]>> {
  const found: Raw[] = [];
  let page = await firstPage(ctx, query, schema);
  while (page.ok) {
    found.push(...page.value.records);
    const cursor = page.value.nextRecordsUrl;
    if (cursor === undefined) return { ok: true, value: found };
    page = await laterPage(ctx, { operation: query.operation, cursor }, schema);
  }
  return page;
}
