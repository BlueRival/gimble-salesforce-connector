// The version of a record, and the condition that a write puts on it. Written from:
// https://developer.salesforce.com/docs/platform/api-rest/guide/intro-rest-conditional-requests.html (sObject Rows
// takes If-Unmodified-Since, and answers 412 when the record changed after that time; ETags work on accounts only)
// https://developer.salesforce.com/docs/atlas.en-us.object_reference.meta/object_reference/system_fields.htm
// (LastModifiedDate)
// Seen in an org: a delete with that header fails with 500, so a delete goes in one composite call behind a change of
// nothing that has the condition (records.ts).
import type { Outcome } from '@gimble/server/connector';
import { invalid } from './map/record.js';

/** The column that holds the time of the last change, which is the version of a record. */
export const versionColumn = 'LastModifiedDate';

export type Condition = Readonly<{ 'If-Unmodified-Since': string }>;

/** The header that makes a write fail when the record is newer than `version`, or none without a version. */
export function conditionOf(version: string | undefined): Outcome<Condition | undefined> {
  if (version === undefined) return { ok: true, value: undefined };
  const time = Date.parse(version);
  if (Number.isNaN(time)) return invalid('expectedVersion', 'Give the version of the record as it was read.');
  return { ok: true, value: { 'If-Unmodified-Since': new Date(time).toUTCString() } };
}
