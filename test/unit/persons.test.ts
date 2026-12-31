import { DealUpdate, FieldDefinition, Instant, type ObjectType, RemoteId } from '@gimble/core';
import { type FieldCache, TenantSettings } from '@gimble/core/connector';
import { describe, expect, it } from 'vitest';
import { contacts } from '../../src/contact.js';
import { deals } from '../../src/deal.js';
import { emails } from '../../src/email.js';
import { leads } from '../../src/lead.js';
import { notes } from '../../src/note.js';
import { organizations } from '../../src/organization.js';
import { tasks } from '../../src/task.js';
import { callContext, fakeHttp } from './http.js';

const person = '001000000000001AAA';
const company = '001000000000002AAA';
const contact = RemoteId.parse('003000000000001AAA');
const other = RemoteId.parse('003000000000002AAA');
const deal = RemoteId.parse('006000000000001AAA');

const field = (objectType: ObjectType, key: string, unifiedField?: string) =>
  FieldDefinition.parse({
    objectType,
    key,
    label: key,
    type: 'text',
    custom: false,
    required: false,
    readOnly: false,
    ...(unifiedField === undefined ? {} : { unifiedField }),
  });
const flag = (objectType: ObjectType) => ({ ...field(objectType, 'IsPersonAccount'), type: 'boolean' as const });

const known: Partial<Record<ObjectType, readonly FieldDefinition[]>> = {
  organization: [field('organization', 'Name', 'name'), flag('organization')],
  contact: [field('contact', 'Name', 'name'), field('contact', 'AccountId', 'organizationId'), flag('contact')],
  deal: [field('deal', 'Name', 'name'), field('deal', 'AccountId', 'organizationId')],
};

/** The fields of an org with person accounts. */
const cache: FieldCache = {
  definitions: async (objectType) => ({ ok: true, value: known[objectType] ?? [] }),
  settings: async () => ({ ok: true, value: TenantSettings.parse({}) }),
};
const rows = (...records: readonly object[]) => ({ totalSize: records.length, done: true, records });
const persons = rows({ Id: person, PersonContactId: contact });
const lookup = `SELECT Id, PersonContactId FROM Account WHERE IsPersonAccount = true AND Id IN ('${person}')`;
const queries = (sent: readonly { readonly query?: object }[]) => sent.map(({ query }) => query);

describe('person accounts', () => {
  it('are left out of organizations, and out of the deleted ones', async () => {
    const { http, sent } = fakeHttp([rows()]);
    await organizations.list?.(callContext(http, cache), {});
    expect(sent[0]?.query).toEqual({
      q: 'SELECT Id, Name, IsPersonAccount FROM Account WHERE IsPersonAccount = false ORDER BY Id',
    });
    const log = {
      earliestDateAvailable: '2025-12-01T00:00:00.000+0000',
      latestDateCovered: '2026-01-01T00:00:00.000+0000',
      deletedRecords: [person, company].map((id) => ({ id, deletedDate: '2025-12-31T00:00:00.000+0000' })),
    };
    const deleted = fakeHttp([log, rows({ Id: person }, { Id: company }), rows({ Id: company })]);
    const since = Instant.parse('2025-12-30T00:00:00Z');
    const got = await organizations.listDeleted?.(callContext(deleted.http, cache), { since });
    expect(got).toMatchObject({ ok: true, value: { items: [{ id: company }] } });
  });

  it('are never changed or deleted as an organization', async () => {
    const { http, sent } = fakeHttp([rows()]);
    const got = await organizations.delete?.(callContext(http, cache), RemoteId.parse(person), {});
    expect(got).toMatchObject({ ok: false, error: { code: 'not_found' } });
    expect(sent).toHaveLength(1);
  });

  it('are contacts without an organization', async () => {
    const row = { Name: 'Ada Example', AccountId: person };
    const { http } = fakeHttp([
      rows(
        { ...row, Id: contact, IsPersonAccount: true },
        { ...row, Id: other, AccountId: company, IsPersonAccount: false },
      ),
    ]);
    const got = await contacts.list?.(callContext(http, cache), {});
    const items = got?.ok === true ? got.value.items : [];
    expect(items.map(({ id, organizationId }) => [id, organizationId])).toEqual([
      [contact, undefined],
      [other, company],
    ]);
  });

  it('are deleted through the account, with the version checked on the contact', async () => {
    const found = rows({ AccountId: person, IsPersonAccount: true });
    const plain = fakeHttp([found]);
    await contacts.delete?.(callContext(plain.http, cache), contact, {});
    expect(plain.sent[1]).toMatchObject({
      method: 'DELETE',
      url: expect.stringMatching(`/sobjects/Account/${person}$`),
    });
    const checked = fakeHttp([found]);
    const expectedVersion = '2026-01-01T00:00:00.000+0000';
    await contacts.delete?.(callContext(checked.http, cache), contact, { expectedVersion });
    expect(checked.sent[1]?.body).toMatchObject({
      value: {
        compositeRequest: [
          { method: 'PATCH', url: expect.stringContaining(`/Contact/${contact}`) },
          { method: 'DELETE', url: expect.stringContaining(`/Account/${person}`) },
        ],
      },
    });
  });

  it('leave the delete of any other contact as it was', async () => {
    const { http, sent } = fakeHttp([rows({ AccountId: company, IsPersonAccount: false })]);
    await contacts.delete?.(callContext(http, cache), contact, {});
    expect(sent[1]).toMatchObject({ method: 'DELETE', url: expect.stringMatching(`/sobjects/Contact/${contact}$`) });
  });

  it('are contacts of their deals, after the primary one', async () => {
    const role = { ContactId: other, IsPrimary: true };
    const row = { Id: deal, Name: 'Boat', StageName: 'New', AccountId: person, OpportunityContactRoles: rows(role) };
    const { http, sent } = fakeHttp([rows(row), persons]);
    const got = await deals.get?.(callContext(http, cache), deal, {});
    expect(queries(sent)[1]).toEqual({ q: lookup });
    expect(got).toMatchObject({ ok: true, value: { contactIds: [other, contact] } });
    expect(got?.ok === true && 'organizationId' in got.value).toBe(false);
  });

  it('leave a deal whose contacts are written without them, and stay on one written with them', async () => {
    const linked = rows({ Id: deal, AccountId: person, OpportunityContactRoles: null });
    const bodyFor = async (id: RemoteId) => {
      const { http, sent } = fakeHttp([linked, persons]);
      const changes = DealUpdate.parse({ contactIds: [id] });
      await deals.update?.(callContext(http, cache), deal, { changes, options: {} });
      return JSON.stringify(sent[2]?.body);
    };
    expect(await bodyFor(other)).toContain('"body":{"AccountId":null}');
    expect(await bodyFor(contact)).not.toContain('AccountId');
  });

  it('are contacts in the links of tasks, notes and emails, each once', async () => {
    const links = [{ objectType: 'contact', id: contact }];
    const id = RemoteId.parse('00T000000000001AAA');
    const what = { Id: id, WhatId: person, What: { Type: 'Account' }, WhoId: contact, Who: { Type: 'Contact' } };
    const task = await tasks.get?.(callContext(fakeHttp([rows(what), persons]).http, cache), id, {});
    expect(task).toMatchObject({ ok: true, value: { links } });
    const parent = { Id: id, ParentId: person, Parent: { Type: 'Account' } };
    const note = await notes.get?.(callContext(fakeHttp([rows(parent), persons]).http, cache), id, {});
    expect(note).toMatchObject({ ok: true, value: { links } });
    const about = { Id: id, RelatedToId: person, RelatedTo: { Type: 'Account' }, MessageDate: '2026-01-01T00:00:00Z' };
    const email = await emails.get?.(callContext(fakeHttp([rows(about), persons]).http, cache), id, {});
    expect(email).toMatchObject({ ok: true, value: { links } });
  });

  it('are not the organization a lead became', async () => {
    const id = RemoteId.parse('00Q000000000001AAA');
    const row = { Id: id, Name: 'Ada', IsConverted: true, ConvertedAccountId: person, ConvertedContactId: contact };
    const got = await leads.get?.(callContext(fakeHttp([rows(row), persons]).http, cache), id, {});
    expect(got).toMatchObject({ ok: true, value: { convertedContactId: contact } });
    expect(got?.ok === true && 'convertedOrganizationId' in got.value).toBe(false);
  });

  it('cost an org without them no query', async () => {
    const fields: FieldCache = { ...cache, definitions: async () => ({ ok: true, value: [] }) };
    const { http, sent } = fakeHttp([rows({ Id: deal, Name: 'Boat', StageName: 'New', AccountId: company })]);
    const got = await deals.get?.(callContext(http, fields), deal, {});
    expect(got).toMatchObject({ ok: true, value: { organizationId: company } });
    expect(sent).toHaveLength(1);
  });
});
