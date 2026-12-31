import { OrganizationCreate, OrganizationUpdate, FieldDefinition, FieldKey, Instant, RemoteId } from '@gimble/core';
import { type FieldCache, type HttpClient, TenantSettings } from '@gimble/core/connector';
import { describe, expect, it } from 'vitest';
import { organizations } from '../../src/organization.js';
import { callContext, fakeHttp, instanceUrl } from './http.js';

const define = (key: string, type: string, rest: object = {}) =>
  FieldDefinition.parse({
    objectType: 'organization',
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
  define('Phone', 'phone', { unifiedField: 'phones' }),
  define('Fax', 'phone', { unifiedField: 'phones' }),
  define('BillingAddress', 'unsupported', { unifiedField: 'addresses' }),
  define('Tier__c', 'text', { custom: true }),
  define('Size__c', 'number', { custom: true }),
];
const cache: FieldCache = {
  definitions: async () => ({ ok: true, value: definitions }),
  settings: async () => ({ ok: true, value: TenantSettings.parse({ defaultCurrency: 'USD' }) }),
};

const base = `${instanceUrl}/services/data/v67.0`;
const id = RemoteId.parse('001000000000001AAA');
const account = {
  attributes: { type: 'Account' },
  Id: id,
  Name: 'Example Ltd',
  Phone: null,
  Tier__c: 'Gold',
  Size__c: 3,
};
const example = {
  id,
  name: 'Example Ltd',
  emails: [],
  phones: [],
  addresses: [],
  type: 'company',
  status: 'active',
  customFields: { Tier__c: { type: 'text', value: 'Gold' }, Size__c: { type: 'number', value: '3' } },
};
const columns = 'Id, Name, Phone, Fax, Tier__c, Size__c';
const found = { totalSize: 1, done: true, records: [account] };
const byId = (fields: string) => ({ q: `SELECT ${fields} FROM Account WHERE Id = '${id}'` });

describe('organizations.list', () => {
  it('selects the fields the org has, ordered by id, and gives the next records URL as the cursor', async () => {
    const next = '/services/data/v67.0/query/01g000000000001AAA-2000';
    const { http, sent } = fakeHttp([{ totalSize: 3, done: false, records: [account], nextRecordsUrl: next }]);
    const got = await organizations.list?.(callContext(http, cache), {});
    expect(got).toEqual({ ok: true, value: { items: [example], nextCursor: next } });
    expect(sent[0]).toMatchObject({
      method: 'GET',
      url: `${base}/query`,
      operation: 'organization.list',
      query: { q: `SELECT ${columns} FROM Account ORDER BY Id` },
    });
  });

  it('lists the accounts changed since a time, and selects only the custom fields asked for', async () => {
    const { http, sent } = fakeHttp([{ totalSize: 0, done: true, records: [] }]);
    const since = Instant.parse('2026-03-04T05:06:07.890Z');
    const query = { modifiedSince: since, fields: [FieldKey.parse('Size__c')] };
    expect(await organizations.list?.(callContext(http, cache), query)).toEqual({ ok: true, value: { items: [] } });
    const soql = 'SELECT Id, Name, Phone, Fax, Size__c FROM Account WHERE SystemModstamp >= 2026-03-04T05:06:07Z';
    expect(sent[0]?.query).toEqual({ q: `${soql} ORDER BY Id` });
  });

  it('reads the next page from the cursor', async () => {
    const next = '/services/data/v67.0/query/01g000000000001AAA-2000';
    const { http, sent } = fakeHttp([{ totalSize: 3, done: true, records: [account] }]);
    await organizations.list?.(callContext(http, cache), { cursor: next });
    expect(sent[0]).toMatchObject({ url: `${instanceUrl}${next}` });
    expect(sent[0]?.query).toBeUndefined();
  });

  it('returns the failure of the field definitions without a request', async () => {
    const failing: FieldCache = {
      ...cache,
      definitions: async () => ({ ok: false, error: { code: 'unavailable', message: 'down', retryable: true } }),
    };
    const { http, sent } = fakeHttp([]);
    expect(await organizations.list?.(callContext(http, failing), {})).toMatchObject({
      ok: false,
      error: { code: 'unavailable' },
    });
    expect(sent).toEqual([]);
  });
});

describe('organizations.get', () => {
  it('reads one account with the fields the org has', async () => {
    const { http, sent } = fakeHttp([found]);
    expect(await organizations.get?.(callContext(http, cache), id, {})).toEqual({ ok: true, value: example });
    expect(sent[0]).toMatchObject({
      method: 'GET',
      url: `${base}/query`,
      operation: 'organization.get',
      query: byId(columns),
    });
  });

  it('finds nothing when the query finds no account', async () => {
    const { http } = fakeHttp([{ totalSize: 0, done: true, records: [] }]);
    const got = await organizations.get?.(callContext(http, cache), id, {});
    expect(got).toMatchObject({ ok: false, error: { code: 'not_found' } });
  });

  it('finds nothing for an id that is not a Salesforce id, without a request', async () => {
    const { http, sent } = fakeHttp([]);
    const got = await organizations.get?.(callContext(http, cache), RemoteId.parse('42'), {});
    expect(got).toMatchObject({ ok: false, error: { code: 'not_found' } });
    expect(sent).toEqual([]);
  });
});

describe('organizations.create', () => {
  it('posts the account and reads back the new record', async () => {
    const { http, sent } = fakeHttp([{ id, errors: [], success: true }, found]);
    const input = OrganizationCreate.parse({
      name: 'Example Ltd',
      customFields: { Tier__c: { type: 'text', value: 'Gold' } },
    });
    expect(await organizations.create?.(callContext(http, cache), input)).toEqual({ ok: true, value: example });
    expect(sent[0]).toMatchObject({
      method: 'POST',
      url: `${base}/sobjects/Account`,
      operation: 'organization.create',
      retrySafe: false,
      body: { kind: 'json', value: { Name: 'Example Ltd', Tier__c: 'Gold' } },
    });
    expect(sent[1]).toMatchObject({
      method: 'GET',
      url: `${base}/query`,
      operation: 'organization.get',
      query: byId(columns),
    });
  });

  it('does not read back a new record whose id is not a Salesforce id', async () => {
    const { http, sent } = fakeHttp([{ id: "x' OR Name != '", errors: [], success: true }]);
    const got = await organizations.create?.(
      callContext(http, cache),
      OrganizationCreate.parse({ name: 'Example Ltd' }),
    );
    expect(got).toMatchObject({ ok: false, error: { code: 'response_invalid' } });
    expect(sent).toHaveLength(1);
  });

  it('refuses a body it cannot send, without a request', async () => {
    const { http, sent } = fakeHttp([]);
    const input = OrganizationCreate.parse({
      name: 'Example Ltd',
      phones: [{ number: '1', kind: 'home', primary: true }],
    });
    expect(await organizations.create?.(callContext(http, cache), input)).toMatchObject({
      ok: false,
      error: { code: 'validation_failed' },
    });
    expect(sent).toEqual([]);
  });
});

describe('organizations.update', () => {
  it('patches the account, with the fields to clear emptied, and reads it back', async () => {
    const { http, sent } = fakeHttp([{}, found]);
    const changes = OrganizationUpdate.parse({ customFields: { Size__c: { type: 'number', value: '3' } } });
    const got = await organizations.update?.(callContext(http, cache), id, { changes, options: { clear: ['phones'] } });
    expect(got).toEqual({ ok: true, value: example });
    expect(sent[0]).toMatchObject({
      method: 'PATCH',
      url: `${base}/sobjects/Account/${id}`,
      operation: 'organization.update',
      body: { kind: 'json', value: { Phone: null, Fax: null, Size__c: 3 } },
    });
    expect(sent[1]).toMatchObject({ method: 'GET', operation: 'organization.get' });
  });

  it('finds nothing to update for an id that is not a Salesforce id', async () => {
    const { http, sent } = fakeHttp([]);
    const got = await organizations.update?.(callContext(http, cache), RemoteId.parse('x'), {
      changes: {},
      options: {},
    });
    expect(got).toMatchObject({ ok: false, error: { code: 'not_found' } });
    expect(sent).toEqual([]);
  });
});

describe('organizations.delete', () => {
  it('deletes the account', async () => {
    const { http, sent } = fakeHttp([{}]);
    expect(await organizations.delete?.(callContext(http, cache), id, {})).toEqual({ ok: true, value: undefined });
    expect(sent[0]).toMatchObject({
      method: 'DELETE',
      url: `${base}/sobjects/Account/${id}`,
      operation: 'organization.delete',
    });
  });
});

/** `fakeHttp`, refusing every request from the `at`th on, counted from 0. */
function refusingFrom(at: number, bodies: readonly object[]) {
  const { http, sent } = fakeHttp(bodies);
  const refused = { ok: false, error: { code: 'rejected', message: 'refused', retryable: false } } as const;
  const broken: HttpClient = {
    json: async (request, schema, classify) => {
      if (sent.length < at) return http.json(request, schema, classify);
      sent.push(request);
      return refused;
    },
    text: async (request, classify) => {
      if (sent.length < at) return http.text(request, classify);
      sent.push(request);
      return refused;
    },
  };
  return { http: broken, sent };
}

const noSettings: FieldCache = {
  ...cache,
  settings: async () => ({ ok: false, error: { code: 'unavailable', message: 'down', retryable: true } }),
};

describe('organizations, when a step fails', () => {
  it('reads only the fields asked for, and returns the failure of the settings without a request', async () => {
    const { http, sent } = fakeHttp([found]);
    await organizations.get?.(callContext(http, cache), id, { fields: [FieldKey.parse('Tier__c')] });
    expect(sent[0]?.query).toEqual(byId('Id, Name, Phone, Fax, Tier__c'));
    const got = await organizations.get?.(callContext(http, noSettings), id, {});
    expect(got).toMatchObject({ ok: false, error: { code: 'unavailable' } });
    expect(sent).toHaveLength(1);
  });

  it('returns a refused create without reading back, and a failed read back', async () => {
    const input = OrganizationCreate.parse({ name: 'Example Ltd' });
    const post = refusingFrom(0, []);
    expect(await organizations.create?.(callContext(post.http, cache), input)).toMatchObject({ ok: false });
    expect(post.sent).toHaveLength(1);
    const back = refusingFrom(1, [{ id, errors: [], success: true }]);
    expect(await organizations.create?.(callContext(back.http, cache), input)).toMatchObject({ ok: false });
    expect(back.sent).toHaveLength(2);
  });

  it('sends no create or update when the definitions fail', async () => {
    const { http, sent } = fakeHttp([]);
    const create = OrganizationCreate.parse({ name: 'Example Ltd' });
    expect(await organizations.create?.(callContext(http, noSettings), create)).toMatchObject({ ok: false });
    const update = await organizations.update?.(callContext(http, noSettings), id, { changes: {}, options: {} });
    expect(update).toMatchObject({ ok: false });
    expect(sent).toEqual([]);
  });

  it('sends no update for changes it cannot send, and does not read back a refused update', async () => {
    const { http, sent } = fakeHttp([]);
    const changes = OrganizationUpdate.parse({ phones: [{ number: '1', kind: 'home', primary: true }] });
    const got = await organizations.update?.(callContext(http, cache), id, { changes, options: {} });
    expect(got).toMatchObject({ ok: false, error: { code: 'validation_failed' } });
    expect(sent).toEqual([]);
    const patch = refusingFrom(0, []);
    const refused = await organizations.update?.(callContext(patch.http, cache), id, { changes: {}, options: {} });
    expect(refused).toMatchObject({ ok: false, error: { code: 'rejected' } });
    expect(patch.sent).toHaveLength(1);
  });

  it('returns a refused delete, and finds nothing to delete for an id that is not a Salesforce id', async () => {
    const { http, sent } = refusingFrom(0, []);
    expect(await organizations.delete?.(callContext(http, cache), id, {})).toMatchObject({ ok: false });
    const missing = await organizations.delete?.(callContext(http, cache), RemoteId.parse('x'), {});
    expect(missing).toMatchObject({ ok: false, error: { code: 'not_found' } });
    expect(sent).toHaveLength(1);
  });
});

describe('the version of an organization', () => {
  const versioned: FieldCache = {
    ...cache,
    definitions: async () => ({
      ok: true,
      value: [...definitions, define('LastModifiedDate', 'datetime', { readOnly: true })],
    }),
  };
  const version = '2026-03-04T05:06:07.000+0000';
  const header = { 'If-Unmodified-Since': 'Wed, 04 Mar 2026 05:06:07 GMT' };
  const row = { totalSize: 1, done: true, records: [{ ...account, LastModifiedDate: version }] };

  it('is the time of the last change, read even when only other custom fields are asked for', async () => {
    const { http, sent } = fakeHttp([row]);
    const got = await organizations.get?.(callContext(http, versioned), id, { fields: [FieldKey.parse('Size__c')] });
    expect(got).toMatchObject({ ok: true, value: { version } });
    expect(sent[0]?.query).toEqual(byId('Id, Name, Phone, Fax, Size__c, LastModifiedDate'));
  });

  it('goes with an update as a condition, which is not sent twice', async () => {
    const { http, sent } = fakeHttp([{}, row]);
    const edit = { changes: OrganizationUpdate.parse({ name: 'New' }), options: { expectedVersion: version } };
    expect(await organizations.update?.(callContext(http, versioned), id, edit)).toMatchObject({ ok: true });
    expect(sent[0]).toMatchObject({ method: 'PATCH', headers: header, retrySafe: false });
  });

  it('is checked by a change of nothing in the same call as a delete', async () => {
    const { http, sent } = fakeHttp([{}]);
    const url = `/services/data/v67.0/sobjects/Account/${id}`;
    expect(await organizations.delete?.(callContext(http, versioned), id, { expectedVersion: version })).toMatchObject({
      ok: true,
    });
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({
      method: 'POST',
      url: `${base}/composite`,
      operation: 'organization.delete',
      body: {
        value: {
          allOrNone: true,
          compositeRequest: [
            { method: 'PATCH', url, body: {}, httpHeaders: header },
            { method: 'DELETE', url },
          ],
        },
      },
    });
  });

  it('is refused without a request when it is not a time', async () => {
    const { http, sent } = fakeHttp([]);
    const ctx = callContext(http, versioned);
    const expectedVersion = 'x';
    const got = [
      await organizations.update?.(ctx, id, { changes: OrganizationUpdate.parse({}), options: { expectedVersion } }),
      await organizations.delete?.(ctx, id, { expectedVersion }),
    ];
    for (const one of got)
      expect(one).toMatchObject({
        ok: false,
        error: { code: 'validation_failed', issues: [{ path: 'expectedVersion' }] },
      });
    expect(sent).toEqual([]);
  });
});
