import { DealCreate, DealUpdate, FieldDefinition, RemoteId } from '@gimble/core';
import { type FieldCache, TenantSettings } from '@gimble/core/connector';
import { describe, expect, it } from 'vitest';
import { deals } from '../../src/deal.js';
import { callContext, fakeHttp } from './http.js';

const define = (key: string, type: string, rest: object = {}) =>
  FieldDefinition.parse({
    objectType: 'deal',
    key,
    label: key,
    type,
    custom: false,
    required: false,
    readOnly: false,
    ...rest,
  });

const definitions = [
  define('Id', 'text', { unifiedField: 'id', readOnly: true }),
  define('Name', 'text', { unifiedField: 'name' }),
  define('Amount', 'money', { unifiedField: 'amount' }),
  define('StageName', 'text', { unifiedField: 'stageId' }),
];
const cache: FieldCache = {
  definitions: async () => ({ ok: true, value: definitions }),
  settings: async () => ({ ok: true, value: TenantSettings.parse({ defaultCurrency: 'USD' }) }),
};
const id = RemoteId.parse('006000000000001AAA');
const record = { Id: id, Name: 'Example renewal', StageName: 'Prospecting', OpportunityContactRoles: null };
const one = (row: object) => ({ totalSize: 1, done: true, records: [row] });
const columns =
  'Id, Name, Amount, StageName, (SELECT ContactId, IsPrimary FROM OpportunityContactRoles), ' +
  '(SELECT StageName, CreatedDate FROM OpportunityHistories ORDER BY CreatedDate LIMIT 1)';
const stageQuery =
  'SELECT Id, ApiName, MasterLabel, IsClosed, IsWon, DefaultProbability, SortOrder FROM OpportunityStage' +
  ' WHERE IsActive = true ORDER BY SortOrder';
const closed = { ApiName: 'Closed Won', IsClosed: true, IsWon: true };
const noTypes = { recordTypeInfos: [] };
const renewals = '012000000000001AAA';
const typed = {
  recordTypeInfos: [
    {
      recordTypeId: renewals,
      name: 'R',
      active: true,
      available: true,
      defaultRecordTypeMapping: false,
      master: false,
    },
  ],
};
const unstaged = DealCreate.parse({ name: 'Example renewal', closeDate: '2026-06-30' });
const open = { ApiName: 'Prospecting', IsClosed: false, IsWon: false };

const contact = RemoteId.parse('003000000000001AAA');
const other = RemoteId.parse('003000000000002AAA');
const composite = 'https://example-co.my.salesforce.com/services/data/v67.0/composite';
const collection = '/services/data/v67.0/composite/sobjects';
const roleType = { type: 'OpportunityContactRole' };
const madeDeal = { compositeResponse: [{ body: { id }, httpStatusCode: 201, referenceId: 'record' }, {}] };
const roles = (...records: object[]) =>
  one({ Id: id, OpportunityContactRoles: { totalSize: records.length, done: true, records } });
const role = { Id: '00K000000000001AAA', ContactId: contact, IsPrimary: true };
const rolesQuery =
  'SELECT Id, AccountId, (SELECT Id, ContactId, IsPrimary FROM OpportunityContactRoles) FROM Opportunity' +
  ` WHERE Id = '${id}'`;
const edit = (changes: object, clear: string[] = []) => ({
  changes: DealUpdate.parse(changes),
  options: clear.length === 0 ? {} : { clear },
});

describe('deals', () => {
  it('lists deals with their contact roles', async () => {
    const { http, sent } = fakeHttp([one(record)]);
    const got = await deals.list?.(callContext(http, cache), {});
    expect(sent[0]?.query).toEqual({ q: `SELECT ${columns} FROM Opportunity ORDER BY Id` });
    expect(got).toMatchObject({ ok: true, value: { items: [{ name: 'Example renewal', contactIds: [] }] } });
  });

  it('reads one deal', async () => {
    const { http, sent } = fakeHttp([one(record)]);
    const got = await deals.get?.(callContext(http, cache), id, {});
    expect(sent[0]?.query).toEqual({ q: `SELECT ${columns} FROM Opportunity WHERE Id = '${id}'` });
    expect(got).toMatchObject({ ok: true, value: { stageId: 'Prospecting', pipelineId: 'default' } });
  });

  it('creates a deal in the stage given, without reading the stages', async () => {
    const { http, sent } = fakeHttp([{ id }, one(record)]);
    const changes = DealCreate.parse({ name: 'Example renewal', closeDate: '2026-06-30', stageId: 'Prospecting' });
    const got = await deals.create?.(callContext(http, cache), changes);
    expect(sent[0]?.body).toEqual({
      kind: 'json',
      value: { Name: 'Example renewal', CloseDate: '2026-06-30', StageName: 'Prospecting' },
    });
    expect(got).toMatchObject({ ok: true });
  });

  it('creates a deal with no stage in the first open stage', async () => {
    const { http, sent } = fakeHttp([
      { totalSize: 2, done: true, records: [closed, open] },
      noTypes,
      { id },
      one(record),
    ]);
    const got = await deals.create?.(callContext(http, cache), unstaged);
    expect(sent[0]?.query).toEqual({ q: stageQuery });
    expect(sent[2]?.body).toMatchObject({ value: { StageName: 'Prospecting' } });
    expect(got).toMatchObject({ ok: true });
  });

  it('refuses a deal with no stage when no stage is open', async () => {
    const { http, sent } = fakeHttp([{ totalSize: 1, done: true, records: [closed] }, noTypes]);
    const got = await deals.create?.(callContext(http, cache), unstaged);
    expect(got).toMatchObject({ ok: false, error: { code: 'validation_failed', issues: [{ path: 'stageId' }] } });
    expect(sent).toHaveLength(2);
  });

  it('creates a deal in the first open stage of the pipeline it names, and refuses one that is not there', async () => {
    const stages = { totalSize: 2, done: true, records: [open, { ...open, ApiName: 'Quote' }, closed] };
    const offered = { values: [{ value: 'Quote' }, { value: 'Prospecting' }] };
    const fields = {
      ...cache,
      definitions: async () => ({
        ok: true as const,
        value: [...definitions, define('RecordTypeId', 'reference', { unifiedField: 'pipelineId' })],
      }),
    };
    const { http, sent } = fakeHttp([stages, typed, offered, { id }, one({ ...record, RecordTypeId: renewals })]);
    const input = { ...unstaged, pipelineId: RemoteId.parse(renewals) };
    const got = await deals.create?.(callContext(http, fields), input);
    expect(sent[3]?.body).toMatchObject({ value: { StageName: 'Quote', RecordTypeId: renewals } });
    expect(got).toMatchObject({ ok: true, value: { pipelineId: renewals } });
    const gone = await deals.create?.(callContext(fakeHttp([stages, noTypes]).http, fields), input);
    expect(gone).toMatchObject({ ok: false, error: { code: 'validation_failed', issues: [{ path: 'pipelineId' }] } });
  });

  describe('the pipeline of the deals without a record type', () => {
    const plain = RemoteId.parse('default');
    const fields = {
      ...cache,
      definitions: async () => ({
        ok: true as const,
        value: [...definitions, define('RecordTypeId', 'reference', { unifiedField: 'pipelineId' })],
      }),
    };
    const own = { recordTypeInfos: typed.recordTypeInfos.map((type) => ({ ...type, defaultRecordTypeMapping: true })) };
    const staged = DealCreate.parse({ ...unstaged, stageId: 'Prospecting', pipelineId: plain });
    const refused = { ok: false, error: { code: 'validation_failed', issues: [{ path: 'pipelineId' }] } };

    it('takes a new deal when the user has no record type of their own, without naming one', async () => {
      const { http, sent } = fakeHttp([typed, { id }, one(record)]);
      expect(await deals.create?.(callContext(http, fields), staged)).toMatchObject({ ok: true });
      expect(sent[1]?.body).toEqual({
        kind: 'json',
        value: { Name: 'Example renewal', CloseDate: '2026-06-30', StageName: 'Prospecting' },
      });
    });

    it('refuses a deal when Salesforce would give it the record type of the user', async () => {
      const making = fakeHttp([own]);
      expect(await deals.create?.(callContext(making.http, fields), staged)).toMatchObject(refused);
      const moving = fakeHttp([own, one({ Id: id, RecordTypeId: renewals })]);
      const got = await deals.update?.(callContext(moving.http, fields), id, edit({ pipelineId: plain }));
      expect(got).toMatchObject(refused);
      expect([...making.sent, ...moving.sent].every(({ method }) => method === 'GET')).toBe(true);
    });

    it('leaves a deal that is in it there, and sends the other changes', async () => {
      const { http, sent } = fakeHttp([own, one({ Id: id, RecordTypeId: null }), {}, one(record)]);
      const got = await deals.update?.(callContext(http, fields), id, edit({ name: 'Renewal', pipelineId: plain }));
      expect(sent[2]).toMatchObject({ method: 'PATCH', body: { value: { Name: 'Renewal' } } });
      expect(JSON.stringify(sent[2]?.body)).not.toContain('RecordTypeId');
      expect(got).toMatchObject({ ok: true });
    });

    it('takes a deal out of its record type when the user has none of their own', async () => {
      const { http, sent } = fakeHttp([typed, {}, one(record)]);
      await deals.update?.(callContext(http, fields), id, edit({ pipelineId: plain }));
      expect(sent[1]).toMatchObject({ method: 'PATCH', body: { value: { RecordTypeId: null } } });
    });

    it('gives the error of a failed read, and finds no deal that is not there', async () => {
      const cases = [
        [[], 'response_invalid'],
        [[own], 'response_invalid'],
        [[own, { totalSize: 0, done: true, records: [] }], 'not_found'],
      ] as const;
      for (const [answers, code] of cases) {
        const ctx = callContext(fakeHttp(answers).http, fields);
        const got = await deals.update?.(ctx, id, edit({ pipelineId: plain }));
        expect(got).toMatchObject({ ok: false, error: { code } });
      }
    });
  });

  it('updates a deal without a check when the amount does not change', async () => {
    const { http, sent } = fakeHttp([{}, one(record)]);
    const got = await deals.update?.(callContext(http, cache), id, {
      changes: DealUpdate.parse({ name: 'Renewal' }),
      options: {},
    });
    expect(sent[0]?.method).toBe('PATCH');
    expect(got).toMatchObject({ ok: true });
  });

  it('changes the amount of a deal with no products', async () => {
    const { http, sent } = fakeHttp([one({ Id: id, HasOpportunityLineItem: false }), {}, one(record)]);
    const changes = DealUpdate.parse({ amount: { amount: '10' } });
    const got = await deals.update?.(callContext(http, cache), id, { changes, options: {} });
    expect(sent[0]?.query).toEqual({ q: `SELECT Id, HasOpportunityLineItem FROM Opportunity WHERE Id = '${id}'` });
    expect(sent[1]?.body).toEqual({ kind: 'json', value: { Amount: 10 } });
    expect(got).toMatchObject({ ok: true });
  });

  it('refuses to change or clear the amount of a deal with products', async () => {
    const products = one({ Id: id, HasOpportunityLineItem: true });
    const { http, sent } = fakeHttp([products, products]);
    const ctx = callContext(http, cache);
    const changed = await deals.update?.(ctx, id, {
      changes: DealUpdate.parse({ amount: { amount: '10' } }),
      options: {},
    });
    const cleared = await deals.update?.(ctx, id, { changes: DealUpdate.parse({}), options: { clear: ['amount'] } });
    for (const got of [changed, cleared])
      expect(got).toMatchObject({ ok: false, error: { code: 'validation_failed', issues: [{ path: 'amount' }] } });
    expect(sent).toHaveLength(2);
  });

  it('finds no deal to change the amount of when there is none', async () => {
    const { http } = fakeHttp([{ totalSize: 0, done: true, records: [] }]);
    const got = await deals.update?.(callContext(http, cache), id, {
      changes: DealUpdate.parse({ amount: { amount: '1' } }),
      options: {},
    });
    expect(got).toMatchObject({ ok: false, error: { code: 'not_found' } });
  });

  it('gives the error of a failed read of the stages or of the products, and finds no deal with a bad id', async () => {
    const { http, sent } = fakeHttp([{}, {}]);
    const ctx = callContext(http, cache);
    const amount = { changes: DealUpdate.parse({ amount: { amount: '1' } }), options: {} };
    expect(await deals.create?.(ctx, unstaged)).toMatchObject({ ok: false, error: { code: 'response_invalid' } });
    expect(await deals.update?.(ctx, id, amount)).toMatchObject({ ok: false, error: { code: 'response_invalid' } });
    const bad = await deals.update?.(ctx, RemoteId.parse('x'), amount);
    expect(bad).toMatchObject({ ok: false, error: { code: 'not_found' } });
    expect(sent).toHaveLength(2);
  });

  describe('contacts', () => {
    it('creates a deal and its contact roles in one call that fails whole', async () => {
      const { http, sent } = fakeHttp([madeDeal, one(record)]);
      const changes = DealCreate.parse({ name: 'Example renewal', closeDate: '2026-06-30', stageId: 'Prospecting' });
      const got = await deals.create?.(callContext(http, cache), { ...changes, contactIds: [contact, other] });
      expect(sent[0]).toMatchObject({ method: 'POST', url: composite, retrySafe: false });
      expect(sent[0]?.body).toEqual({
        kind: 'json',
        value: {
          allOrNone: true,
          collateSubrequests: false,
          compositeRequest: [
            {
              method: 'POST',
              url: '/services/data/v67.0/sobjects/Opportunity',
              referenceId: 'record',
              body: { Name: 'Example renewal', CloseDate: '2026-06-30', StageName: 'Prospecting' },
            },
            {
              method: 'POST',
              url: collection,
              referenceId: 'addedRoles',
              body: {
                allOrNone: true,
                records: [
                  { attributes: roleType, OpportunityId: '@{record.id}', ContactId: contact, IsPrimary: true },
                  { attributes: roleType, OpportunityId: '@{record.id}', ContactId: other, IsPrimary: false },
                ],
              },
            },
          ],
        },
      });
      expect(sent[1]?.query).toEqual({ q: `SELECT ${columns} FROM Opportunity WHERE Id = '${id}'` });
      expect(got).toMatchObject({ ok: true });
    });

    it('gives the error of a failed create with contacts, or of a failed read of the roles', async () => {
      const { http, sent } = fakeHttp([{}, {}]);
      const ctx = callContext(http, cache);
      const changes = DealCreate.parse({ name: 'Example renewal', closeDate: '2026-06-30', stageId: 'Prospecting' });
      const made = await deals.create?.(ctx, { ...changes, contactIds: [contact] });
      expect(made).toMatchObject({ ok: false, error: { code: 'response_invalid' } });
      const changed = await deals.update?.(ctx, id, edit({ contactIds: [contact] }));
      expect(changed).toMatchObject({ ok: false, error: { code: 'response_invalid' } });
      expect(sent).toHaveLength(2);
    });

    it('checks the version in the same call when only the contacts change', async () => {
      const { http, sent } = fakeHttp([roles(), {}, one(record)]);
      const options = { expectedVersion: '2026-03-04T05:06:07.000+0000' };
      const { changes } = edit({ contactIds: [contact] });
      expect(await deals.update?.(callContext(http, cache), id, { changes, options })).toMatchObject({ ok: true });
      const httpHeaders = { 'If-Unmodified-Since': 'Wed, 04 Mar 2026 05:06:07 GMT' };
      expect(sent[1]).toMatchObject({
        url: composite,
        body: { value: { compositeRequest: [{ method: 'PATCH', body: {}, httpHeaders }, { url: collection }] } },
      });
    });

    it('refuses too many contacts before sending anything', async () => {
      const { http, sent } = fakeHttp([]);
      const many = Array.from({ length: 201 }, (_, index) =>
        RemoteId.parse(`003${String(index).padStart(12, '0')}AAA`),
      );
      const changes = DealCreate.parse({ name: 'Big', closeDate: '2026-06-30', stageId: 'Prospecting' });
      const got = await deals.create?.(callContext(http, cache), { ...changes, contactIds: many });
      expect(got).toMatchObject({ ok: false, error: { code: 'validation_failed', issues: [{ path: 'contactIds' }] } });
      expect(sent).toHaveLength(0);
    });

    it('reads the roles, then changes the deal and its roles in one call', async () => {
      const { http, sent } = fakeHttp([roles(role), { compositeResponse: [] }, one(record)]);
      const got = await deals.update?.(callContext(http, cache), id, edit({ name: 'Renewal', contactIds: [other] }));
      expect(sent[0]?.query).toEqual({ q: rolesQuery });
      expect(sent[1]?.body).toMatchObject({
        value: {
          compositeRequest: [
            { method: 'PATCH', url: `/services/data/v67.0/sobjects/Opportunity/${id}`, body: { Name: 'Renewal' } },
            { method: 'DELETE', url: `${collection}?ids=${role.Id}&allOrNone=true` },
            { method: 'POST', body: { records: [{ OpportunityId: id, ContactId: other, IsPrimary: true }] } },
          ],
        },
      });
      expect(got).toMatchObject({ ok: true });
    });

    it('changes only the roles when no field of the deal changes, and clears them all', async () => {
      const { http, sent } = fakeHttp([roles(role), {}, one(record)]);
      const got = await deals.update?.(callContext(http, cache), id, edit({}, ['contactIds']));
      expect(sent[1]?.body).toMatchObject({
        value: { compositeRequest: [{ method: 'DELETE', url: `${collection}?ids=${role.Id}&allOrNone=true` }] },
      });
      expect(got).toMatchObject({ ok: true });
    });

    it('sends the deal alone when its contacts stay the same', async () => {
      const { http, sent } = fakeHttp([roles(role), {}, one(record)]);
      await deals.update?.(callContext(http, cache), id, edit({ name: 'Renewal', contactIds: [contact] }));
      expect(sent[1]).toMatchObject({ method: 'PATCH', body: { value: { Name: 'Renewal' } } });
    });

    it('finds no deal to change the contacts of when there is none, or when the id is not one', async () => {
      const { http, sent } = fakeHttp([{ totalSize: 0, done: true, records: [] }]);
      const ctx = callContext(http, cache);
      expect(await deals.update?.(ctx, id, edit({ contactIds: [contact] }))).toMatchObject({
        ok: false,
        error: { code: 'not_found' },
      });
      const bad = await deals.update?.(ctx, RemoteId.parse('x'), edit({ contactIds: [contact] }));
      expect(bad).toMatchObject({ ok: false, error: { code: 'not_found' } });
      expect(sent).toHaveLength(1);
    });

    it('reads a deal with no contact roles as having none to remove', async () => {
      const { http, sent } = fakeHttp([one({ Id: id, OpportunityContactRoles: null }), madeDeal, one(record)]);
      await deals.update?.(callContext(http, cache), id, edit({ contactIds: [contact] }));
      expect(sent[1]?.body).toMatchObject({
        value: { compositeRequest: [{ method: 'POST', body: { records: [{ ContactId: contact, IsPrimary: true }] } }] },
      });
    });
  });

  it('deletes a deal', async () => {
    const { http, sent } = fakeHttp([{}]);
    expect(await deals.delete?.(callContext(http, cache), id, {})).toEqual({ ok: true, value: undefined });
    expect(sent[0]?.method).toBe('DELETE');
  });
});
