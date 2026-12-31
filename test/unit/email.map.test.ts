import { FieldDefinition, LoggedEmailCreate, LoggedEmailUpdate } from '@gimble/core';
import { TenantSettings } from '@gimble/core/connector';
import { describe, expect, it } from 'vitest';
import { emailOf, emailSent } from '../../src/map/email.js';
import { SObject } from '../../src/vendor/sobject.js';

const define = (key: string, type: string, rest: object = {}) =>
  FieldDefinition.parse({
    objectType: 'email',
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
  define('TextBody', 'textarea', { unifiedField: 'body' }),
  define('HtmlBody', 'textarea', { unifiedField: 'bodyHtml' }),
  define('FromAddress', 'email', { unifiedField: 'from' }),
  define('ToAddress', 'text', { unifiedField: 'to' }),
  define('CcAddress', 'text', { unifiedField: 'cc' }),
  define('MessageDate', 'datetime', { unifiedField: 'at' }),
  define('Incoming', 'boolean', { unifiedField: 'direction' }),
  define('RelatedToId', 'reference', { unifiedField: 'links' }),
  define('IsExternallyVisible', 'boolean'),
  define('Status', 'text'),
];
const view = { definitions, settings: TenantSettings.parse({ defaultCurrency: 'USD' }) };

const account = '001000000000001AAA';

const email = (extra: object = {}) =>
  SObject.parse({
    attributes: { type: 'EmailMessage', url: '/services/data/v67.0/sobjects/EmailMessage/02s000000000001AAA' },
    Id: '02s000000000001AAA',
    CreatedDate: '2026-01-02T03:04:05.000+0000',
    SystemModstamp: '2026-02-03T04:05:06.000+0000',
    Subject: 'Your quote',
    TextBody: 'The quote is attached.',
    HtmlBody: '<p>The quote is attached.</p>',
    FromAddress: 'sam@example.com',
    MessageDate: '2026-01-02T03:00:00.000+0000',
    Incoming: false,
    RelatedToId: account,
    RelatedTo: { attributes: { type: 'Name' }, Type: 'Account' },
    IsExternallyVisible: true,
    ...extra,
  });

describe('emailOf', () => {
  it('reads the subject, bodies, sender, time, direction, link and the other fields', () => {
    expect(emailOf(email(), view)).toEqual({
      id: '02s000000000001AAA',
      createdAt: '2026-01-02T03:04:05.000Z',
      updatedAt: '2026-02-03T04:05:06.000Z',
      subject: 'Your quote',
      body: 'The quote is attached.',
      bodyHtml: '<p>The quote is attached.</p>',
      from: 'sam@example.com',
      at: '2026-01-02T03:00:00.000Z',
      direction: 'outbound',
      to: [],
      cc: [],
      customFields: { IsExternallyVisible: { type: 'boolean', value: true } },
      links: [{ objectType: 'organization', id: account }],
    });
  });

  it('reads a received email as inbound, and an opportunity as a deal', () => {
    const read = emailOf(email({ Incoming: true, RelatedTo: { Type: 'Opportunity' } }), view);
    expect(read.direction).toBe('inbound');
    expect(read.links).toEqual([{ objectType: 'deal', id: account }]);
  });

  it('reads the recipients, and the contacts and leads the email involves, each once', () => {
    const relation = (RelationObjectType: string | null, RelationId: string | null) => ({
      RelationId,
      RelationObjectType,
    });
    const records = [
      relation('User', '005000000000001AAA'),
      relation('Contact', '003000000000001AAA'),
      relation('Lead', '00Q000000000001AAA'),
      relation('Contact', '003000000000001AAA'),
      relation(null, null),
    ];
    const addresses = { ToAddress: 'ada@example.org; ben@example.org', CcAddress: 'cora@example.org' };
    const read = emailOf(email({ ...addresses, EmailMessageRelations: { records } }), view);
    expect([read.to, read.cc]).toEqual([['ada@example.org', 'ben@example.org'], ['cora@example.org']]);
    expect(read.links).toEqual([
      { objectType: 'organization', id: account },
      { objectType: 'contact', id: '003000000000001AAA' },
      { objectType: 'lead', id: '00Q000000000001AAA' },
    ]);
    expect(emailOf(email({ EmailMessageRelations: null }), view).links).toHaveLength(1);
  });

  it('takes the time it was created when the email has no date', () => {
    expect(emailOf(email({ MessageDate: null }), view).at).toBe('2026-01-02T03:04:05.000Z');
  });

  it('leaves out a record with no unified type, a missing link, and empty fields', () => {
    expect(emailOf(email({ RelatedTo: { Type: 'Case' } }), view).links).toEqual([]);
    expect(emailOf(email({ RelatedTo: null }), view).links).toEqual([]);
    expect(emailOf(email({ RelatedTo: { Type: 5 } }), view).links).toEqual([]);
    const read = emailOf(email({ RelatedToId: null, Subject: null, HtmlBody: null, FromAddress: null }), view);
    expect(read.links).toEqual([]);
    expect(read).not.toHaveProperty('subject');
    expect(read).not.toHaveProperty('bodyHtml');
    expect(read).not.toHaveProperty('from');
  });

  it('gives no direction when the row does not say', () => {
    expect(emailOf(email({ Incoming: null }), view)).not.toHaveProperty('direction');
  });
});

describe('emailSent', () => {
  const created = (input: object) =>
    emailSent(LoggedEmailCreate.parse({ at: '2026-03-04T05:06:07.000Z', to: [], cc: [], links: [], ...input }), view);

  it('sends a new email as sent, with its fields and its link', () => {
    const input = {
      subject: 'Follow up',
      body: 'Thanks for the call.',
      bodyHtml: '<p>Thanks for the call.</p>',
      from: 'sam@example.com',
      direction: 'inbound',
      links: [{ objectType: 'deal', id: '006000000000001AAA' }],
      customFields: { IsExternallyVisible: { type: 'boolean', value: false } },
    };
    expect(created(input)).toEqual({
      ok: true,
      value: {
        Subject: 'Follow up',
        TextBody: 'Thanks for the call.',
        HtmlBody: '<p>Thanks for the call.</p>',
        FromAddress: 'sam@example.com',
        MessageDate: '2026-03-04T05:06:07.000Z',
        Incoming: true,
        RelatedToId: '006000000000001AAA',
        IsExternallyVisible: false,
        Status: '3',
      },
    });
  });

  it('sends only the status when nothing is given', () => {
    expect(emailSent(LoggedEmailUpdate.parse({}), view)).toEqual({ ok: true, value: { Status: '3' } });
  });

  it('sends an outbound email as not incoming', () => {
    const sent = created({ direction: 'outbound', links: [{ objectType: 'organization', id: account }] });
    expect(sent).toMatchObject({ ok: true, value: { Incoming: false, RelatedToId: account } });
  });

  it('keeps the status sent when the caller also gives one', () => {
    const sent = created({
      links: [{ objectType: 'organization', id: account }],
      customFields: { Status: { type: 'text', value: '5' } },
    });
    expect(sent).toMatchObject({ ok: true, value: { Status: '3' } });
  });

  it('sends the recipients separated by semicolons, as the vendor keeps them, and leaves out an empty list', () => {
    const changes = LoggedEmailUpdate.parse({ to: ['ada@example.org', 'ben@example.org'], cc: [] });
    expect(emailSent(changes, view)).toEqual({
      ok: true,
      value: { ToAddress: 'ada@example.org; ben@example.org', Status: '3' },
    });
  });

  it('leaves contacts and leads to their relations, and refuses an organization with a deal, or another record', () => {
    const two = [
      { objectType: 'organization', id: account },
      { objectType: 'deal', id: '006000000000001AAA' },
    ];
    expect(created({ links: two })).toMatchObject({ ok: false, error: { issues: [{ path: 'links' }] } });
    const note = [{ objectType: 'note', id: '002000000000001AAA' }];
    expect(created({ links: note })).toMatchObject({ ok: false, error: { issues: [{ path: 'links' }] } });
    const contact = [{ objectType: 'contact', id: '003000000000001AAA' }];
    expect(created({ links: contact })).toMatchObject({ ok: true, value: { Status: '3' } });
    expect(created({ links: contact })).not.toHaveProperty('value.RelatedToId');
  });
});
