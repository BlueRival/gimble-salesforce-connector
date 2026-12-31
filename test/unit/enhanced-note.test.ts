import { FieldDefinition, Instant, NoteCreate, NoteUpdate, RemoteId } from '@gimble/core';
import { type FieldCache, type ObjectFeatures, TenantSettings } from '@gimble/core/connector';
import { describe, expect, it } from 'vitest';
import { contentDefinition } from '../../src/map/enhanced-note.js';
import { narrowNotes, noteFeatures, notes } from '../../src/note.js';
import { callContext, fakeHttp } from './http.js';

const subject = { objectType: 'note', key: 'Title', label: 'Title', type: 'text', unifiedField: 'subject' };
const title = FieldDefinition.parse({ ...subject, custom: false, required: true, readOnly: false });
const cacheOf = (definitions: readonly FieldDefinition[]): FieldCache => ({
  definitions: async () => ({ ok: true, value: definitions }),
  settings: async () => ({ ok: true, value: TenantSettings.parse({}) }),
});
const enhanced = cacheOf([title, contentDefinition]);
const plain = cacheOf([title]);

const id = RemoteId.parse('069000000000001AAA');
const account = '001000000000001AAA';
const contact = '003000000000001AAA';
const version = '2026-02-10T12:30:00.000+0000';
const row = { Id: id, Title: 'Call summary', OwnerId: '005000000000001AAA', LastModifiedDate: version };
const rows = (...records: readonly object[]) => ({ done: true, records });
const base64 = (text: string) => Buffer.from(text, 'utf8').toString('base64');
const texts = (html: string) => ({ results: [{ result: { id, fields: { Content: { value: base64(html) } } } }] });
const link = (Id: string, LinkedEntityId: string, Type: string) => ({
  Id,
  ContentDocumentId: id,
  LinkedEntityId,
  LinkedEntity: { Type },
});
const links = rows(link('06A1', row.OwnerId, 'User'), link('06A2', account, 'Account'));
const whole = [rows(row), texts('<p>One &amp; two</p>'), links];
const done = { compositeResponse: [] };
const made = { compositeResponse: [{ body: { id } }] };

/** The subrequests of the composite call among the requests sent. */
const written = (sent: ReturnType<typeof fakeHttp>['sent']) =>
  sent.flatMap(({ url, body }) => (url.endsWith('/composite') && body?.kind === 'json' ? [body.value] : []));

describe('enhanced notes', () => {
  it('reads the text, the HTML and the links, without the link to the owner', async () => {
    const { http, sent } = fakeHttp(whole);
    const got = await notes.get?.(callContext(http, enhanced), id, {});
    expect(sent[1]).toMatchObject({ url: expect.stringContaining(`/ui-api/records/batch/${id}`) });
    const value = {
      version,
      body: 'One & two',
      bodyHtml: '<p>One &amp; two</p>',
      links: [{ objectType: 'organization', id: account }],
    };
    expect(got).toMatchObject({ ok: true, value });
  });

  it('creates a note with its links in one call, the text as HTML', async () => {
    const { http, sent } = fakeHttp([made, ...whole]);
    const to = [
      { objectType: 'organization', id: account },
      { objectType: 'contact', id: contact },
    ];
    await notes.create?.(callContext(http, enhanced), NoteCreate.parse({ subject: 'A', body: '1 < 2\n3', links: to }));
    const linked = { ContentDocumentId: '@{record.id}', ShareType: 'V' };
    expect(written(sent)).toMatchObject([
      {
        allOrNone: true,
        compositeRequest: [
          { method: 'POST', body: { Title: 'A', Content: base64('1 &lt; 2<br>3') } },
          {
            body: {
              records: [
                { ...linked, LinkedEntityId: account },
                { ...linked, LinkedEntityId: contact },
              ],
            },
          },
        ],
      },
    ]);
  });

  it('changes owner, text and links in one call behind a check of the version', async () => {
    const { http, sent } = fakeHttp([rows(row), links, done, ...whole]);
    const changes = NoteUpdate.parse({ ownerId: row.OwnerId, links: [{ objectType: 'contact', id: contact }] });
    const options = { clear: ['body'], expectedVersion: version } as const;
    await notes.update?.(callContext(http, enhanced), id, { changes, options });
    expect(written(sent)).toMatchObject([
      {
        compositeRequest: [
          { url: expect.stringContaining('/ContentDocument/'), body: {}, httpHeaders: expect.any(Object) },
          { url: expect.stringContaining('/ContentNote/'), body: { Title: row.Title, Content: base64('<p></p>') } },
          { url: expect.stringContaining('/ContentDocument/'), body: { OwnerId: row.OwnerId } },
          { method: 'DELETE', url: expect.stringContaining('ids=06A2&') },
          { body: { records: [{ ContentDocumentId: id, LinkedEntityId: contact }] } },
        ],
      },
    ]);
  });

  it('sends nothing when the links are the ones it has', async () => {
    const { http, sent } = fakeHttp([rows(row), links, ...whole]);
    const changes = NoteUpdate.parse({ links: [{ objectType: 'organization', id: account }] });
    expect(await notes.update?.(callContext(http, enhanced), id, { changes, options: {} })).toMatchObject({ ok: true });
    expect(sent.every(({ method }) => method === 'GET')).toBe(true);
  });

  it('never deletes a file that is no note', async () => {
    const { http, sent } = fakeHttp([rows()]);
    const got = await notes.delete?.(callContext(http, enhanced), id, {});
    expect(got).toMatchObject({ ok: false, error: { code: 'not_found' } });
    expect(sent).toHaveLength(1);
  });

  it('checks the version of a note before it deletes it', async () => {
    const { http, sent } = fakeHttp([rows(row), done]);
    await notes.delete?.(callContext(http, enhanced), id, { expectedVersion: version });
    expect(written(sent)).toMatchObject([{ compositeRequest: [{ referenceId: 'check' }, { method: 'DELETE' }] }]);
  });

  it('lists the enhanced notes after the last classic one', async () => {
    const { http, sent } = fakeHttp([rows({ Id: '002000000000001AAA' }), ...whole]);
    const ctx = callContext(http, enhanced);
    const first = await notes.list?.(ctx, {});
    const cursor = '069000000000000AAA';
    expect(first).toMatchObject({ ok: true, value: { items: [{}], nextCursor: cursor } });
    const modifiedSince = Instant.parse('2026-01-01T00:00:00.000Z');
    const second = await notes.list?.(ctx, { cursor, modifiedSince });
    expect(sent[1]?.query?.['q']).toContain(
      `Id > '${cursor}' AND LastModifiedDate >= 2026-01-01T00:00:00Z ORDER BY Id`,
    );
    expect(second).toMatchObject({ ok: true, value: { items: [{ id }] } });
    expect(second).not.toHaveProperty('value.nextCursor');
  });

  it('starts with the enhanced notes when there is no classic one, and refuses a foreign cursor', async () => {
    const { http } = fakeHttp([rows(), ...whole]);
    const ctx = callContext(http, enhanced);
    expect(await notes.list?.(ctx, {})).toMatchObject({ ok: true, value: { items: [{ id }] } });
    const foreign = await notes.list?.(ctx, { cursor: "069' OR Id != '" });
    expect(foreign).toMatchObject({ ok: false, error: { code: 'validation_failed' } });
  });

  it('lists deleted notes of both kinds, oldest first', async () => {
    const log = { deletedRecords: [{ id: '002000000000001AAA', deletedDate: '2025-12-28T00:00:00.000+0000' }] };
    const { http } = fakeHttp([log, rows({ Id: id, LastModifiedDate: '2025-12-27T00:00:00.000+0000' })]);
    const got = await notes.listDeleted?.(callContext(http, enhanced), {
      since: Instant.parse('2025-12-20T00:00:00.000Z'),
    });
    expect(got).toMatchObject({ ok: true, value: { items: [{ id }, { id: '002000000000001AAA' }] } });
  });

  it('does not move a classic note to other records', async () => {
    const { http, sent } = fakeHttp([]);
    const changes = NoteUpdate.parse({ links: [{ objectType: 'organization', id: account }] });
    const classic = RemoteId.parse('002000000000001AAA');
    const got = await notes.update?.(callContext(http, enhanced), classic, { changes, options: {} });
    expect(got).toMatchObject({ ok: false, error: { issues: [{ path: 'links' }] } });
    expect(sent).toEqual([]);
  });

  it('has no note with the id of a document in an org without enhanced notes', async () => {
    const { http, sent } = fakeHttp([]);
    const got = await notes.get?.(callContext(http, plain), id, {});
    expect(got).toMatchObject({ ok: false, error: { code: 'not_found' } });
    expect(sent).toEqual([]);
  });
});

describe('narrowNotes', () => {
  const features: ObjectFeatures = { note: noteFeatures };

  it('keeps HTML and several links where the org has enhanced notes', async () => {
    expect(await narrowNotes({ fields: enhanced }, features)).toEqual({ ok: true, value: features });
  });

  it('takes them away where it has none', async () => {
    const fields = { bodyHtml: { readable: false }, links: { writable: 'create_only' } };
    const note = { maxLinks: { organization: 1, deal: 1 }, fields };
    expect(await narrowNotes({ fields: plain }, features)).toMatchObject({ ok: true, value: { note } });
  });

  it('does not fail for a user who may not see notes, and reports any other failure', async () => {
    const failing = (code: 'permission_denied' | 'unavailable'): FieldCache => ({
      ...plain,
      definitions: async () => ({ ok: false, error: { code, message: 'no', retryable: false } }),
    });
    expect(await narrowNotes({ fields: failing('permission_denied') }, features)).toMatchObject({ ok: true });
    expect(await narrowNotes({ fields: failing('unavailable') }, features)).toMatchObject({ ok: false });
  });
});
