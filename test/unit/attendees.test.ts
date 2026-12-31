import { MeetingAttendee } from '@gimble/core';
import { describe, expect, it } from 'vitest';
import { attendeesOf, attendeeWrites } from '../../src/map/attendees.js';
import { SObject } from '../../src/vendor/sobject.js';

const [ada, ben, cora] = ['003000000000001AAA', '00Q000000000002AAA', '005000000000003AAA'];
const event = '00U000000000002AAA';
const invited = (records: readonly object[]) => SObject.parse({ Id: event, EventRelations: { records } });
const row = (RelationId: string, Type: string, Status: string) => ({
  RelationId,
  Status,
  Relation: { Type, Name: 'Ada Example' },
});
const attendee = (objectType: string, id: string, response?: string) =>
  MeetingAttendee.parse({ ref: { objectType, id }, ...(response === undefined ? {} : { response }) });
const attributes = { type: 'EventRelation' };
const writes = (existing: Parameters<typeof attendeeWrites>[1], wanted: readonly MeetingAttendee[]) =>
  attendeeWrites(event, existing, wanted);

describe('attendeesOf', () => {
  it('reads contacts, leads and users with their names and answers', () => {
    const rows = [
      row(ada, 'Contact', 'Accepted'),
      row(ben, 'Lead', 'Declined'),
      { ...row(cora, 'User', 'Maybe'), Relation: { Type: 'User', Name: null } },
      row('003000000000004AAA', 'Contact', 'New'),
    ];
    expect(attendeesOf(invited(rows))).toEqual([
      { ref: { objectType: 'contact', id: ada }, name: 'Ada Example', response: 'accepted' },
      { ref: { objectType: 'lead', id: ben }, name: 'Ada Example', response: 'declined' },
      { ref: { objectType: 'user', id: cora }, response: 'tentative' },
      { ref: { objectType: 'contact', id: '003000000000004AAA' }, name: 'Ada Example', response: 'none' },
    ]);
  });

  it('leaves out a room, a person no longer invited, and a meeting with no one', () => {
    const hidden = { RelationId: ben, Status: null, Relation: null };
    const rows = [row('023000000000001AAA', 'Calendar', 'Accepted'), row(ada, 'Contact', 'Uninvited'), hidden];
    const noAnswer = { ...row(ada, 'Contact', 'New'), Status: null };
    expect(attendeesOf(invited([noAnswer]))).toEqual([]);
    expect(attendeesOf(invited(rows))).toEqual([]);
    expect(attendeesOf(SObject.parse({ Id: event, EventRelations: null }))).toEqual([]);
  });
});

describe('attendeeWrites', () => {
  const held = (Id: string, RelationId: string, Status: string) => ({ Id, RelationId, Status });

  it('invites each person once, with the answer given', () => {
    const wanted = [attendee('contact', ada, 'accepted'), attendee('user', cora), attendee('contact', ada)];
    expect(writes([], wanted)).toMatchObject({
      ok: true,
      value: [
        {
          method: 'POST',
          body: {
            records: [
              { attributes, EventId: event, RelationId: ada, Status: 'Accepted' },
              { attributes, EventId: event, RelationId: cora, Status: 'New' },
            ],
          },
        },
      ],
    });
  });

  it('takes away who is left out, changes a new answer, and leaves an answer that is not given', () => {
    const existing = [held('0RE1', ada, 'Accepted'), held('0RE2', ben, 'New'), held('0RE3', cora, 'New')];
    expect(writes(existing, [attendee('contact', ada), attendee('lead', ben, 'tentative')])).toEqual({
      ok: true,
      value: [
        {
          method: 'DELETE',
          url: '/services/data/v67.0/composite/sobjects?ids=0RE3&allOrNone=true',
          referenceId: 'uninvited',
        },
        {
          method: 'PATCH',
          url: '/services/data/v67.0/composite/sobjects',
          referenceId: 'answered',
          body: { allOrNone: true, records: [{ attributes, id: '0RE2', Status: 'Maybe' }] },
        },
      ],
    });
    expect(writes(existing.slice(0, 1), [attendee('contact', ada, 'accepted')])).toEqual({ ok: true, value: [] });
  });

  it('invites a person again to take an answer back, which the vendor does not let an update do', () => {
    const got = writes([held('0RE1', ada, 'Declined')], [attendee('contact', ada, 'none')]);
    expect(got).toMatchObject({
      ok: true,
      value: [{ method: 'DELETE' }, { method: 'POST', body: { records: [{ RelationId: ada, Status: 'New' }] } }],
    });
  });

  it('keeps the link of a contact the meeting is about, whoever is invited', () => {
    const linked = { Id: '0RE1', RelationId: ada, Status: null, IsInvitee: false, IsParent: true };
    const both = { ...linked, Status: 'Accepted', IsInvitee: true };
    const patch = (...records: readonly object[]) => ({
      method: 'PATCH',
      body: { allOrNone: true, records: records.map((record) => ({ attributes, id: '0RE1', ...record })) },
    });
    expect(writes([linked], [])).toEqual({ ok: true, value: [] });
    expect(writes([linked], [attendee('contact', ada, 'accepted')])).toMatchObject({
      ok: true,
      value: [patch({ IsInvitee: true, Status: 'Accepted' })],
    });
    expect(writes([both], [])).toMatchObject({ ok: true, value: [patch({ IsInvitee: false })] });
    expect(writes([both], [attendee('contact', ada, 'none')])).toMatchObject({
      ok: true,
      value: [patch({ IsInvitee: false }), patch({ IsInvitee: true, Status: 'New' })],
    });
  });

  it('refuses an attendee who is only an address, a record that is no person, and more than one call takes', () => {
    const refused = (path: string) => ({ ok: false, error: { issues: [{ path }] } });
    const stranger = MeetingAttendee.parse({ email: 'ada@example.com' });
    expect(writes([], [attendee('contact', ada), stranger])).toMatchObject(refused('attendees.1'));
    expect(writes([], [attendee('organization', '001000000000001AAA')])).toMatchObject(refused('attendees.0'));
    const many = Array.from({ length: 201 }, (_, index) =>
      attendee('contact', `003${String(index).padStart(12, '0')}`),
    );
    expect(writes([], many)).toMatchObject(refused('attendees'));
  });
});
