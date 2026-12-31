// How Salesforce's enhanced notes become unified notes and back, written from:
// https://developer.salesforce.com/docs/atlas.en-us.object_reference.meta/object_reference/ (the Object Reference),
// page sforce_api_objects_contentnote.htm (Title, required; Content, the text as base64, HTML whose special characters
// are escaped; OwnerId; "Notes must be enabled"), and page sforce_api_objects_contentdocumentlink.htm
// (ContentDocumentId, LinkedEntityId, ShareType: V for viewer; the links of a note, which is a document)
// Seen on an org on 2026-12-28: a note without text has the text `<p></p>`, and an empty text is refused; a change of
// the owner is ignored on the note and made on its document; the user who owns a note is one of its links.
import { Note, type NoteUpdate, type ObjectType, type RecordRef } from '@gimble/core';
import { bodyOf, ConnectorField, type Outcome, textToHtml } from '@gimble/core/connector';
import { z } from 'zod';
import { collectionLimit, creating, removing, type Subrequest } from '../composite.js';
import type { SObject } from '../vendor/sobject.js';
import { contentField, parentTypes } from './note.js';
import { linksToContacts, type Persons } from './persons.js';
import { entry, invalid, text } from './record.js';
import { instantOf } from './time.js';

export const contentDefinition = ConnectorField.parse({
  objectType: 'note',
  key: contentField,
  label: contentField,
  type: 'textarea',
  custom: false,
  required: false,
  readOnly: true,
  unifiedField: 'bodyHtml',
});

/** One link of a note to a record. */
export const LinkRow = z.looseObject({
  Id: z.string(),
  ContentDocumentId: z.string(),
  LinkedEntityId: z.string(),
  LinkedEntity: z.looseObject({ Type: z.string() }).nullish(),
});
export type LinkRow = z.infer<typeof LinkRow>;

/** The record a link leads to, when it has a unified type a note can be on. */
function targetOf({ LinkedEntityId: id, LinkedEntity: entity }: LinkRow) {
  const objectType: ObjectType | undefined = entity ? parentTypes[entity.Type] : undefined;
  return objectType === undefined ? [] : [{ objectType, id }];
}

/** The links of a note, and the person accounts among them. */
interface Linked {
  readonly links: readonly LinkRow[];
  readonly persons?: Persons;
}

/** The unified note of a note row, with its HTML and its links. */
export function enhancedOf(record: SObject, html: string | undefined, { links, persons }: Linked): Note {
  const changedAt = text(record, 'LastModifiedDate');
  return Note.parse({
    id: record.Id,
    ...entry('version', changedAt),
    ...entry('createdAt', instantOf(text(record, 'CreatedDate'))),
    ...entry('updatedAt', instantOf(changedAt)),
    customFields: {},
    ...entry('subject', text(record, 'Title')),
    ...bodyOf(html),
    ...entry('ownerId', text(record, 'OwnerId')),
    links: linksToContacts(links.flatMap(targetOf), persons),
  });
}

const emptyText = '<p></p>';

/** The title and the text to send. */
export function noteFields({ subject, body }: NoteUpdate, clear: readonly string[]) {
  const html = body === undefined ? undefined : textToHtml(body);
  const content = clear.includes('body') ? emptyText : html;
  return {
    ...entry('Title', subject),
    ...entry('Content', content === undefined ? undefined : Buffer.from(content, 'utf8').toString('base64')),
  };
}

/**
 * The subrequests that make the links of a note the ones wanted. `note` is its id, or the reference of a note the same
 * call creates. A link to anything else than a record a note can be on, such as its owner, is left alone.
 */
export function linkWrites(
  note: string,
  existing: readonly LinkRow[],
  wanted: readonly RecordRef[],
): Outcome<readonly Subrequest[]> {
  const ids = [...new Set<string>(wanted.map(({ id }) => id))];
  const own = existing.filter((row) => targetOf(row).length > 0);
  const removed = own.filter(({ LinkedEntityId }) => !ids.includes(LinkedEntityId)).map(({ Id }) => Id);
  const added = ids.filter((id) => !own.some(({ LinkedEntityId }) => LinkedEntityId === id));
  if (Math.max(removed.length, added.length) > collectionLimit) {
    return invalid('links', `A note can gain or lose at most ${collectionLimit} links in one write.`);
  }
  const rows = added.map((id) => ({ ContentDocumentId: note, LinkedEntityId: id, ShareType: 'V' }));
  return {
    ok: true,
    value: [...removing('removedLinks', removed), ...creating('ContentDocumentLink', 'addedLinks', rows)],
  };
}
