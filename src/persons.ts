// Person accounts: one person that Salesforce keeps as an account and a contact in one. This connector gives them as
// contacts only, so a link to the account of one is a link to its contact. Written from:
// https://developer.salesforce.com/docs/atlas.en-us.object_reference.meta/object_reference/ (the Object Reference),
// page sforce_api_objects_account.htm (IsPersonAccount; PersonContactId, the contact of a person account)
// Seen in an org on 2026-12-30: Account and Contact have these fields only where person accounts are on. A person is
// deleted through the account; a delete of the contact is refused.
import type { RemoteId } from '@gimble/core';
import type { CallContext, Outcome } from '@gimble/core/connector';
import { z } from 'zod';
import { isHidden } from './features.js';
import type { Persons } from './map/persons.js';
import { type Fields, personFlag } from './map/record.js';
import { queryFirst, queryWhole } from './query.js';

const PersonRow = z.looseObject({ Id: z.string(), PersonContactId: z.string() });

const none: Persons = new Map();
const isAccount = (id: string) => id.startsWith('001');

/** Whether the object has the field that tells a person account. */
export const hasPersons = ({ definitions }: Fields) => definitions.some(({ key }) => key === personFlag);

/** The person accounts among these ids, each with its contact. Asks nothing of an org that has none. */
export async function personsAmong(
  ctx: CallContext,
  operation: string,
  ids: readonly (string | undefined)[],
): Promise<Outcome<Persons>> {
  const accounts = [...new Set(ids.filter((id) => id !== undefined).filter(isAccount))];
  if (accounts.length === 0) return { ok: true, value: none };
  const definitions = await ctx.fields.definitions('organization');
  if (!definitions.ok) return isHidden(definitions.error) ? { ok: true, value: none } : definitions;
  if (!hasPersons({ definitions: definitions.value })) return { ok: true, value: none };
  const list = accounts.map((id) => `'${id}'`).join(', ');
  const soql = `SELECT Id, PersonContactId FROM Account WHERE ${personFlag} = true AND Id IN (${list})`;
  const rows = await queryWhole(ctx, { operation, soql }, PersonRow);
  return rows.ok ? { ok: true, value: new Map(rows.value.map((row) => [row.Id, row.PersonContactId])) } : rows;
}

const ContactRow = z.looseObject({ AccountId: z.string().nullable(), [personFlag]: z.boolean() });

/** The account that a contact is deleted through, when the contact is a person account. */
export async function accountOfPerson(
  ctx: CallContext,
  id: RemoteId,
  fields: Fields,
): Promise<Outcome<string | undefined>> {
  if (!hasPersons(fields)) return { ok: true, value: undefined };
  const soql = `SELECT AccountId, ${personFlag} FROM Contact WHERE Id = '${id}'`;
  const row = await queryFirst(ctx, { operation: 'contact.delete', soql }, ContactRow);
  if (!row.ok) return row;
  return { ok: true, value: row.value?.[personFlag] === true ? (row.value.AccountId ?? undefined) : undefined };
}
