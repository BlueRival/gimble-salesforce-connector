import { describe, expect, it } from 'vitest';
import { fields } from '../../src/fields.js';
import { callContext, fakeHttp, instanceUrl } from './http.js';

const org = (zone: string | null) => ({
  done: true,
  totalSize: 1,
  records: [{ attributes: { type: 'Organization' }, TimeZoneSidKey: zone }],
});

describe('fields', () => {
  it('reads the time zone and the currency of the org', async () => {
    const { http, sent } = fakeHttp([org('America/Los_Angeles'), { features: { defaultCurrencyIsoCode: 'USD' } }]);
    const got = await fields.settings(callContext(http));
    expect(sent[0]?.url).toBe(`${instanceUrl}/services/data/v67.0/query`);
    expect(sent[0]?.query).toEqual({ q: 'SELECT TimeZoneSidKey FROM Organization' });
    expect(sent[1]?.url).toBe(`${instanceUrl}/services/data/v67.0/connect/organization`);
    expect(got).toEqual({ ok: true, value: { timeZone: 'America/Los_Angeles', defaultCurrency: 'USD' } });
  });

  it('gives no settings when the org has no time zone and names no currency', async () => {
    const { http } = fakeHttp([org(null), { features: {} }]);
    expect(await fields.settings(callContext(http))).toEqual({ ok: true, value: {} });
  });

  it.each([
    ['leaves out the currency when the user may not read it', 'permission_denied', { ok: true, value: {} }],
    ['fails when the CRM is down, so that the settings are read again', 'unavailable', { ok: false }],
  ] as const)('%s', async (_, code, expected) => {
    const { http } = fakeHttp([org(null)]);
    let calls = 0;
    const json: typeof http.json = async (...call) => {
      calls += 1;
      return calls === 1 ? http.json(...call) : { ok: false, error: { code, message: 'No.', retryable: false } };
    };
    expect(await fields.settings(callContext({ ...http, json }))).toMatchObject(expected);
  });

  it('gives users and pipelines no custom fields, without a call', async () => {
    const { http, sent } = fakeHttp([]);
    expect(await fields.list(callContext(http), 'user', undefined)).toEqual({ ok: true, value: { items: [] } });
    expect(await fields.list(callContext(http), 'pipeline', undefined)).toEqual({ ok: true, value: { items: [] } });
    expect(sent).toEqual([]);
  });

  it('adds the queue field, which no lead holds, to the fields of a lead', async () => {
    const lastName = { name: 'LastName', label: 'Last Name', type: 'string', custom: false, nillable: false };
    const { http, sent } = fakeHttp([
      { name: 'Lead', fields: [{ ...lastName, createable: true, updateable: true, defaultedOnCreate: false }] },
    ]);
    const got = await fields.list(callContext(http), 'lead', undefined);
    expect(sent[0]?.url).toBe(`${instanceUrl}/services/data/v67.0/sobjects/Lead/describe`);
    expect(got).toMatchObject({
      ok: true,
      value: {
        items: [
          { key: 'LastName', unifiedField: 'lastName' },
          { key: 'owner_queue', readOnly: true },
        ],
      },
    });
  });

  it('reads the fields of a deal from the opportunity, with the stage behind the stage of the deal', async () => {
    const stage = { name: 'StageName', label: 'Stage', type: 'picklist', custom: false, nillable: false };
    const { http, sent } = fakeHttp([
      { name: 'Opportunity', fields: [{ ...stage, createable: true, updateable: true, defaultedOnCreate: false }] },
    ]);
    const got = await fields.list(callContext(http), 'deal', undefined);
    expect(sent[0]?.url).toBe(`${instanceUrl}/services/data/v67.0/sobjects/Opportunity/describe`);
    expect(got).toMatchObject({ ok: true, value: { items: [{ key: 'StageName', unifiedField: 'stageId' }] } });
  });

  it('says that an org has enhanced notes, and keeps a field that only classic notes have read only', async () => {
    const field = { type: 'boolean', custom: false, nillable: false, createable: true, updateable: true };
    const note = { name: 'Note', fields: [{ name: 'IsPrivate', label: 'Private', ...field, defaultedOnCreate: true }] };
    const { http, sent } = fakeHttp([note, { name: 'ContentNote', fields: [] }]);
    const got = await fields.list(callContext(http), 'note', undefined);
    expect(sent[1]?.url).toBe(`${instanceUrl}/services/data/v67.0/sobjects/ContentNote/describe`);
    const items = [
      { key: 'IsPrivate', readOnly: true },
      { key: 'Content', unifiedField: 'bodyHtml' },
    ];
    expect(got).toMatchObject({ ok: true, value: { items } });
  });

  it('gives the error of a describe that fails', async () => {
    const { http } = fakeHttp([{ name: 'Lead' }]);
    const got = await fields.list(callContext(http), 'lead', undefined);
    expect(got).toMatchObject({ ok: false, error: { code: 'response_invalid' } });
  });
});
