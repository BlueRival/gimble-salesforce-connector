import { CallUpdate, FieldDefinition, MeetingUpdate, RemoteId, TaskCreate, TaskUpdate } from '@gimble/core';
import { type FieldCache, type HttpRequest, TenantSettings } from '@gimble/core/connector';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { calls } from '../../src/call.js';
import { meetings } from '../../src/meeting.js';
import { tasks } from '../../src/task.js';
import { callContext, fakeHttp } from './http.js';

// An org with Shared Activities on: an activity can be on several contacts. Such an org has the field WhoCount.
const define = (key: string, type: string, unifiedField: string) =>
  FieldDefinition.parse({
    objectType: 'task',
    key,
    label: key,
    type,
    custom: false,
    required: false,
    readOnly: false,
    unifiedField,
  });
const definitions = [define('Subject', 'text', 'subject'), define('WhoCount', 'number', 'links')];
const cache: FieldCache = {
  definitions: async () => ({ ok: true, value: definitions }),
  settings: async () => ({ ok: true, value: TenantSettings.parse({}) }),
};

const id = RemoteId.parse('00T000000000001AAA');
const [ada, sam] = ['003000000000001AAA', '003000000000002AAA'];
const lead = '00Q000000000001AAA';
const deal = '006000000000001AAA';
const toContacts = [ada, sam].map((contact) => ({ objectType: 'contact', id: contact }));
const toLead = [{ objectType: 'lead', id: lead }];
const one = (row: object) => ({ totalSize: 1, done: true, records: [row] });
const found = one({ Id: id });
const at = '2026-03-04T15:00:00.000+0000';
const meeting = one({ Id: id, StartDateTime: at, EndDateTime: at });
const open = { ApiName: 'Not Started', IsClosed: false, IsDefault: true };

const Own = z.looseObject({ value: z.json() });
const Composite = z.looseObject({
  value: z.looseObject({
    compositeRequest: z.array(z.looseObject({ body: z.json(), httpHeaders: z.json().optional() })),
  }),
});
const bodyOf = (request: HttpRequest | undefined) => Own.parse(request?.body).value;
const partsOf = (request: HttpRequest | undefined) => Composite.parse(request?.body).value.compositeRequest;

describe('an activity on several contacts', () => {
  it('is read with every contact', async () => {
    const row = { Id: id, WhoId: ada, Who: { Type: 'Contact' }, WhoCount: 2, TaskWhoIds: [ada, sam] };
    const { http, sent } = fakeHttp([one(row)]);
    const got = await tasks.get?.(callContext(http, cache), id, { fields: [] });
    expect(sent[0]?.query?.['q']).toContain('SELECT Id, Subject, WhoCount, TaskWhoIds, Owner.Type');
    expect(got).toMatchObject({ ok: true, value: { links: toContacts, customFields: {} } });
  });

  it('is created on all of them, each once', async () => {
    const { http, sent } = fakeHttp([{ totalSize: 1, done: true, records: [open] }, { id }, found]);
    const links = [...toContacts, ...toContacts, { objectType: 'deal', id: deal }];
    await tasks.create?.(callContext(http, cache), TaskCreate.parse({ subject: 'Hi', done: false, links }));
    expect(bodyOf(sent[1])).toMatchObject({ WhoId: ada, TaskWhoIds: [ada, sam], WhatId: deal });
  });

  it('loses every contact the links leave out', async () => {
    const { http, sent } = fakeHttp([found, {}, one({ Id: id, CreatedDate: at }), found, {}, meeting]);
    const ctx = callContext(http, cache);
    await calls.update?.(ctx, id, {
      changes: CallUpdate.parse({ links: [{ objectType: 'deal', id: deal }] }),
      options: {},
    });
    expect(bodyOf(sent[1])).toEqual({ WhoId: null, TaskWhoIds: [], WhatId: deal });
    await meetings.update?.(ctx, id, { changes: MeetingUpdate.parse({ links: toContacts }), options: {} });
    expect(bodyOf(sent[4])).toEqual({ WhoId: ada, EventWhoIds: [ada, sam], WhatId: null });
  });

  it('is taken off its contacts before it is put on a lead, in one call that checks the version first', async () => {
    const { http, sent } = fakeHttp([found, {}, found]);
    const changes = TaskUpdate.parse({ subject: 'Hi', links: toLead });
    const options = { expectedVersion: '2026-02-03T04:05:06.000+0000' };
    await tasks.update?.(callContext(http, cache), id, { changes, options });
    const [first, second, ...rest] = partsOf(sent[1]);
    expect(first?.body).toEqual({ Subject: 'Hi', WhoId: null, TaskWhoIds: [], WhatId: null });
    expect(first?.httpHeaders).toBeDefined();
    expect(second?.body).toEqual({ WhoId: lead });
    expect(second?.httpHeaders).toBeUndefined();
    expect(rest).toEqual([]);
  });

  it('is put on a lead after the writes of its attendees', async () => {
    const { http, sent } = fakeHttp([{ totalSize: 0, done: true, records: [] }, found, {}, meeting]);
    const attendees = [{ ref: { objectType: 'contact', id: ada } }];
    const changes = MeetingUpdate.parse({ links: toLead, attendees });
    await meetings.update?.(callContext(http, cache), id, { changes, options: {} });
    expect(partsOf(sent[2]).map(({ body }) => body)).toEqual([
      expect.objectContaining({ records: [expect.objectContaining({ RelationId: ada })] }),
      { WhoId: null, EventWhoIds: [], WhatId: null },
      { WhoId: lead },
    ]);
  });

  it('is on one lead at most, and on no contact beside it', async () => {
    const { http, sent } = fakeHttp([found]);
    const changes = TaskUpdate.parse({ links: [...toLead, ...toContacts] });
    const got = await tasks.update?.(callContext(http, cache), id, { changes, options: {} });
    expect(got).toMatchObject({ ok: false, error: { code: 'validation_failed', issues: [{ path: 'links' }] } });
    expect(sent).toHaveLength(1);
  });
});
