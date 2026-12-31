import { FieldDefinition, Instant, MeetingCreate, MeetingUpdate, RemoteId } from '@gimble/core';
import { type FieldCache, type HttpRequest, TenantSettings } from '@gimble/core/connector';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { meetings } from '../../src/meeting.js';
import { callContext, fakeHttp } from './http.js';

const define = (key: string, type: string, rest: object = {}) =>
  FieldDefinition.parse({
    objectType: 'meeting',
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
  define('Subject', 'text', { unifiedField: 'subject' }),
  define('StartDateTime', 'datetime', { unifiedField: 'startAt' }),
  define('EndDateTime', 'datetime', { unifiedField: 'endAt' }),
  define('IsAllDayEvent', 'boolean', { unifiedField: 'allDay' }),
];
/** The parts of a composite call. */
const Part = z.looseObject({
  method: z.string(),
  body: z.looseObject({ records: z.array(z.json()).optional() }).optional(),
});
const Composite = z.looseObject({ value: z.looseObject({ compositeRequest: z.array(Part) }) });
const cache: FieldCache = {
  definitions: async () => ({ ok: true, value: definitions }),
  settings: async () => ({ ok: true, value: TenantSettings.parse({ defaultCurrency: 'USD' }) }),
};
const id = RemoteId.parse('00U000000000002AAA');
const contact = '003000000000001AAA';
const record = {
  Id: id,
  Subject: 'Renewal review',
  IsAllDayEvent: false,
  StartDateTime: '2026-03-04T15:00:00.000+0000',
  EndDateTime: '2026-03-04T16:00:00.000+0000',
};
const one = (row: object) => ({ totalSize: 1, done: true, records: [row] });
const none = { totalSize: 0, done: true, records: [] };
const people = '(SELECT RelationId, Relation.Type, Relation.Name, Status FROM EventRelations)';
const columns = 'Id, Subject, StartDateTime, EndDateTime, IsAllDayEvent, Owner.Type, Who.Type, What.Type';
const select = `SELECT ${columns}, ${people} FROM Event`;
/** The check that the event is a meeting and not the copy of one that an invited user has. */
const check = `SELECT Id FROM Event WHERE Id = '${id}' AND IsChild = false`;
const found = one({ Id: id });

describe('meetings', () => {
  it('reads one meeting from the events, and not the copies that invited users have', async () => {
    const { http, sent } = fakeHttp([one(record)]);
    const got = await meetings.get?.(callContext(http, cache), id, {});
    expect(sent[0]?.query).toEqual({ q: `${select} WHERE Id = '${id}' AND IsChild = false` });
    expect(got).toMatchObject({ ok: true, value: { startAt: '2026-03-04T15:00:00.000Z', attendees: [] } });
  });

  it('creates an event with its whole timing', async () => {
    const { http, sent } = fakeHttp([{ id }, one(record)]);
    const input = MeetingCreate.parse({
      subject: 'Renewal review',
      startAt: '2026-03-04T15:00:00Z',
      endAt: '2026-03-04T16:00:00Z',
      allDay: false,
      attendees: [],
      links: [{ objectType: 'contact', id: contact }],
    });
    const got = await meetings.create?.(callContext(http, cache), input);
    expect(sent[0]).toMatchObject({ method: 'POST', url: expect.stringMatching(/\/sobjects\/Event$/u) });
    expect(sent[0]?.body).toEqual({
      kind: 'json',
      value: {
        Subject: 'Renewal review',
        IsAllDayEvent: false,
        StartDateTime: '2026-03-04T15:00:00.000Z',
        EndDateTime: '2026-03-04T16:00:00.000Z',
        WhoId: contact,
        WhatId: null,
      },
    });
    expect(got).toMatchObject({ ok: true, value: { id } });
  });

  it('lists the events from a moment on', async () => {
    const { http, sent } = fakeHttp([one(record)]);
    const got = await meetings.list?.(callContext(http, cache), {
      modifiedSince: Instant.parse('2026-01-01T00:00:00.000Z'),
    });
    expect(sent[0]?.query).toEqual({
      q: `${select} WHERE IsChild = false AND SystemModstamp >= 2026-01-01T00:00:00Z ORDER BY Id`,
    });
    expect(got).toMatchObject({ ok: true, value: { items: [{ subject: 'Renewal review' }] } });
  });

  it('reads the meeting first when a change moves it, and keeps its length', async () => {
    const { http, sent } = fakeHttp([one(record), found, {}, one(record)]);
    const got = await meetings.update?.(callContext(http, cache), id, {
      changes: { startAt: Instant.parse('2026-03-05T09:00:00Z') },
      options: {},
    });
    expect(sent[0]?.query).toEqual({ q: `${select} WHERE Id = '${id}' AND IsChild = false` });
    expect(sent[1]?.query).toEqual({ q: check });
    expect(sent[2]).toMatchObject({ method: 'PATCH' });
    expect(sent[2]?.body).toEqual({
      kind: 'json',
      value: {
        IsAllDayEvent: false,
        StartDateTime: '2026-03-05T09:00:00.000Z',
        EndDateTime: '2026-03-05T10:00:00.000Z',
      },
    });
    expect(got).toMatchObject({ ok: true });
  });

  it('changes a meeting without reading it first when the timing stays', async () => {
    const { http, sent } = fakeHttp([found, {}, one(record)]);
    await meetings.update?.(callContext(http, cache), id, { changes: { subject: 'Moved' }, options: {} });
    expect(sent[1]).toMatchObject({ method: 'PATCH' });
    expect(sent[1]?.body).toEqual({ kind: 'json', value: { Subject: 'Moved' } });
  });

  it('gives back not found when the meeting to move is gone, and writes nothing', async () => {
    const { http, sent } = fakeHttp([none]);
    const got = await meetings.update?.(callContext(http, cache), id, { changes: { allDay: true }, options: {} });
    expect(got).toMatchObject({ ok: false, error: { code: 'not_found' } });
    expect(sent).toHaveLength(1);
  });

  it('deletes an event', async () => {
    const { http, sent } = fakeHttp([found, {}]);
    expect(await meetings.delete?.(callContext(http, cache), id, {})).toEqual({ ok: true, value: undefined });
    expect(sent[1]).toMatchObject({ method: 'DELETE', url: expect.stringMatching(/\/sobjects\/Event\/00U/u) });
  });
});

describe('the attendees of a meeting', () => {
  const user = '005000000000003AAA';
  const attendees = [{ ref: { objectType: 'contact', id: contact } }, { ref: { objectType: 'user', id: user } }];
  const timing = { startAt: '2026-03-04T15:00:00Z', endAt: '2026-03-04T16:00:00Z', allDay: false };
  const links = [{ objectType: 'contact', id: contact }];
  const partsOf = (request: HttpRequest | undefined) =>
    Composite.parse(request?.body).value.compositeRequest.map(({ method, body }) => [method, body?.records ?? 'own']);
  const bodiesOf = (request: HttpRequest | undefined) =>
    Composite.parse(request?.body).value.compositeRequest.map(({ body }) => body);
  const invited = (RelationId: string, Status: string) => ({ Id: `0RE${RelationId}`, RelationId, Status });
  const attributes = { type: 'EventRelation' };

  it('are invited in the call that creates the meeting, before it is linked to one of them', async () => {
    const answer = {
      compositeResponse: [
        { body: { id }, httpStatusCode: 201 },
        { body: [], httpStatusCode: 200 },
        { body: null, httpStatusCode: 204 },
      ],
    };
    const { http, sent } = fakeHttp([answer, one(record)]);
    const input = MeetingCreate.parse({ ...timing, attendees, links });
    expect(await meetings.create?.(callContext(http, cache), input)).toMatchObject({ ok: true, value: { id } });
    const row = (RelationId: string) => ({ attributes, EventId: '@{record.id}', RelationId, Status: 'New' });
    expect(partsOf(sent[0])).toEqual([
      ['POST', 'own'],
      ['POST', [row(contact), row(user)]],
      ['PATCH', 'own'],
    ]);
    const [event, , link] = bodiesOf(sent[0]);
    expect(event).not.toHaveProperty('WhoId');
    expect(link).toEqual({ WhoId: contact, WhatId: null });
  });

  it('are changed before the links, which would take the row of a contact away', async () => {
    const linked = { ...invited(contact, 'New'), Status: null, IsInvitee: false, IsParent: true };
    const { http, sent } = fakeHttp([one(linked), found, {}, one(record)]);
    const organization = '001000000000001AAA';
    const toOrganization = [{ objectType: 'organization', id: organization }];
    const changes = MeetingUpdate.parse({ subject: 'Moved', links: toOrganization, attendees: attendees.slice(0, 1) });
    expect(await meetings.update?.(callContext(http, cache), id, { changes, options: {} })).toMatchObject({ ok: true });
    expect(bodiesOf(sent[2])).toEqual([
      { Subject: 'Moved' },
      expect.objectContaining({ records: [{ attributes, id: linked.Id, IsInvitee: true, Status: 'New' }] }),
      { WhoId: null, WhatId: organization },
    ]);
  });

  it('are not written when the links beside them are refused', async () => {
    const { http, sent } = fakeHttp([]);
    const two = [...links, { objectType: 'contact', id: user }];
    const input = MeetingCreate.parse({ ...timing, attendees, links: two });
    const got = await meetings.create?.(callContext(http, cache), input);
    expect(got).toMatchObject({ ok: false, error: { issues: [{ path: 'links' }] } });
    expect(sent).toEqual([]);
  });

  it('are compared with who is invited on an update, and get their answers again when the time changes', async () => {
    const rows = { totalSize: 1, done: true, records: [invited(contact, 'Accepted')] };
    const { http, sent } = fakeHttp([one(record), rows, found, {}, one(record)]);
    const accepted = [{ ref: { objectType: 'contact', id: contact }, response: 'accepted' }];
    const changes = MeetingUpdate.parse({ startAt: '2026-03-05T09:00:00Z', attendees: accepted });
    expect(await meetings.update?.(callContext(http, cache), id, { changes, options: {} })).toMatchObject({ ok: true });
    expect(sent[1]?.query).toEqual({ q: `SELECT FIELDS(STANDARD) FROM EventRelation WHERE EventId = '${id}'` });
    expect(partsOf(sent[3])).toEqual([
      ['PATCH', 'own'],
      ['PATCH', [{ attributes, id: `0RE${contact}`, Status: 'Accepted' }]],
    ]);
  });

  it('stay as they are when an answer does not change, and nothing is sent for an id of another CRM', async () => {
    const rows = { totalSize: 1, done: true, records: [invited(contact, 'Accepted')] };
    const { http, sent } = fakeHttp([rows, found, {}, one(record)]);
    const changes = MeetingUpdate.parse({ subject: 'Moved', attendees: attendees.slice(0, 1) });
    await meetings.update?.(callContext(http, cache), id, { changes, options: {} });
    expect(sent[2]).toMatchObject({ method: 'PATCH', url: expect.stringMatching(/\/sobjects\/Event\//u) });
    const other = fakeHttp([]);
    const got = await meetings.update?.(callContext(other.http, cache), RemoteId.parse('7'), { changes, options: {} });
    expect(got).toMatchObject({ ok: false, error: { code: 'not_found' } });
    expect(other.sent).toEqual([]);
  });

  it('are not changed when who is invited cannot be read, or one of them cannot be invited', async () => {
    const unreadable = fakeHttp([{}]);
    const changes = MeetingUpdate.parse({ attendees });
    const edit = { changes, options: {} };
    const got = await meetings.update?.(callContext(unreadable.http, cache), id, edit);
    expect(got).toMatchObject({ ok: false, error: { code: 'response_invalid' } });
    const { http, sent } = fakeHttp([none]);
    const stranger = { changes: MeetingUpdate.parse({ attendees: [{ name: 'Ada' }] }), options: {} };
    const refused = await meetings.update?.(callContext(http, cache), id, stranger);
    expect(refused).toMatchObject({ ok: false, error: { issues: [{ path: 'attendees.0' }] } });
    expect([unreadable.sent.length, sent.length]).toEqual([1, 1]);
  });

  it('are refused when they are no record, before anything is sent', async () => {
    const { http, sent } = fakeHttp([]);
    const input = MeetingCreate.parse({ ...timing, attendees: [{ email: 'ada@example.com' }], links });
    const got = await meetings.create?.(callContext(http, cache), input);
    expect(got).toMatchObject({ ok: false, error: { issues: [{ path: 'attendees.0' }] } });
    expect(sent).toEqual([]);
  });
});
