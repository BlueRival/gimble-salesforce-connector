import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { queryEvery, queryFirst, queryPage } from '../../src/query.js';
import { callContext, fakeHttp, instanceUrl } from './http.js';

const Row = z.looseObject({ Id: z.string() });
const next = '/services/data/v67.0/query/01g000000000001AAA-2000';
const answer = { done: false, totalSize: 3, nextRecordsUrl: next, records: [{ Id: 'a' }] };
const whole = { done: true, totalSize: 1, records: [{ Id: 'a' }] };
const inComposite = (body: object) => ({
  compositeResponse: [{ body, httpHeaders: {}, httpStatusCode: 200, referenceId: 'query' }],
});
/** A query with the names of `count` custom fields. */
const names = (count: number) => Array.from({ length: count }, (_, index) => `Custom_Field_${String(index)}__c`);
const soqlOf = (count: number) => `SELECT Id, ${names(count).join(', ')} FROM Account`;
const long = soqlOf(800);
const page = { schema: Row, map: ({ Id }: { Id: string }) => Id };

describe('a query', () => {
  it('is sent in the address when it is short', async () => {
    const { http, sent } = fakeHttp([answer]);
    await queryPage(callContext(http), { operation: 'x.list', soql: soqlOf(100) }, page);
    expect(sent[0]).toMatchObject({ method: 'GET', url: `${instanceUrl}/services/data/v67.0/query` });
    expect(sent[0]?.query).toEqual({ q: soqlOf(100) });
  });

  it('goes in the body of a composite call when its address would be too long, as a read', async () => {
    const { http, sent } = fakeHttp([inComposite(answer)]);
    const got = await queryPage(callContext(http), { operation: 'x.list', soql: long }, page);
    expect(got).toEqual({ ok: true, value: { items: ['a'], nextCursor: next } });
    const url = `/services/data/v67.0/query?q=${encodeURIComponent(long)}`;
    expect(sent).toMatchObject([
      {
        method: 'POST',
        url: `${instanceUrl}/services/data/v67.0/composite`,
        operation: 'x.list',
        retrySafe: true,
        body: { kind: 'json', value: { compositeRequest: [{ method: 'GET', url, referenceId: 'query' }] } },
      },
    ]);
    expect(sent[0]?.query).toBeUndefined();
  });

  it('gives the first record, or every record, of a long query as of a short one', async () => {
    const { http, sent } = fakeHttp([inComposite(whole), inComposite(whole)]);
    const ctx = callContext(http);
    expect(await queryFirst(ctx, { operation: 'x.get', soql: long }, Row)).toEqual({ ok: true, value: { Id: 'a' } });
    const every = { operation: 'x.deleted', soql: long, what: 'records', resource: 'queryAll' } as const;
    expect(await queryEvery(ctx, every, Row)).toEqual({ ok: true, value: [{ Id: 'a' }] });
    expect(JSON.stringify(sent[1]?.body)).toContain('/services/data/v67.0/queryAll?q=');
  });

  it('gives the error of an answer that is not one of a query, short, long or a later page', async () => {
    const { http } = fakeHttp([{}, {}, {}]);
    const refused = { ok: false, error: { code: 'response_invalid' } };
    const list = { operation: 'x.list' };
    expect(await queryPage(callContext(http), { ...list, soql: soqlOf(1) }, page)).toMatchObject(refused);
    expect(await queryPage(callContext(http), { ...list, soql: long }, page)).toMatchObject(refused);
    expect(await queryPage(callContext(http), { ...list, soql: long, cursor: next }, page)).toMatchObject(refused);
  });
});
