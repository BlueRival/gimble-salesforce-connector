// Finding records by one exact value, written from:
// https://developer.salesforce.com/docs/atlas.en-us.soql_sosl.meta/soql_sosl/
// sforce_api_calls_soql_select_comparisonoperators.htm (= and LIKE on text ignore case, so the rows a query finds are
// checked again for the exact value)
import type { Page, SearchField, SearchQuery } from '@gimble/server';
import {
  type CallContext,
  fail,
  normalizeEmail,
  normalizeName,
  type Outcome,
  phoneDigits,
} from '@gimble/server/connector';
import type { View } from './map/record.js';
import { soqlText } from './soql.js';

/** A SOQL condition, or how to make it from the fields the org has. */
export type Condition = string | ((view: View) => string);

/** How a search on one field finds its rows, and which of them have the value exactly. */
export interface Match<Unified, Wanted extends Condition = string> {
  readonly condition: Wanted;
  readonly same: (record: Unified) => boolean;
}

/** The records whose name is the value. */
export function nameMatch(value: string): Match<{ readonly name: string }> {
  const name = normalizeName(value);
  return { condition: `Name = ${soqlText(name)}`, same: (record) => normalizeName(record.name) === name };
}

/** The records whose `Email` is the value. `addresses` gives the addresses of a record. */
export const emailMatch =
  <Unified>(addresses: (record: Unified) => readonly string[]) =>
  (value: string): Match<Unified> => {
    const email = normalizeEmail(value);
    return {
      condition: `Email = ${soqlText(email)}`,
      same: (record) => addresses(record).some((address) => normalizeEmail(address) === email),
    };
  };

/** The people one of whose addresses is the value. */
export const emailOfPerson = emailMatch<{ readonly emails: readonly { readonly address: string }[] }>(({ emails }) =>
  emails.map(({ address }) => address),
);

/**
 * The people one of whose numbers has the digits of the value. Salesforce keeps a number as it was typed, so the digits
 * are looked for with anything between them, in every phone field the org has.
 */
export function phoneOfPerson(
  value: string,
): Match<{ readonly phones: readonly { readonly number: string }[] }, Condition> {
  const digits = phoneDigits(value);
  const pattern = `'%${digits.split('').join('%')}%'`;
  return {
    condition: ({ definitions }) => {
      const columns = definitions.filter(({ unifiedField }) => unifiedField === 'phones').map(({ key }) => key);
      return columns.length === 0 ? 'Id = null' : `(${columns.map((key) => `${key} LIKE ${pattern}`).join(' OR ')})`;
    },
    same: ({ phones }) => phones.some(({ number }) => phoneDigits(number) === digits),
  };
}

/** The search of one kind of record, by the fields in `matches`. */
export const searchBy =
  <Unified, Wanted extends Condition = string>(
    read: (
      ctx: CallContext,
      wanted: { readonly condition: Wanted; readonly cursor?: string },
    ) => Promise<Outcome<Page<Unified>>>,
    matches: Partial<Readonly<Record<SearchField, (value: string) => Match<Unified, Wanted>>>>,
  ) =>
  async (ctx: CallContext, { field, value, cursor }: SearchQuery): Promise<Outcome<Page<Unified>>> => {
    const match = matches[field];
    if (match === undefined)
      return fail('unsupported', `This CRM searches these records by ${Object.keys(matches).join(' or ')} only.`);
    const { condition, same } = match(value);
    const page = await read(ctx, { condition, ...(cursor === undefined ? {} : { cursor }) });
    return page.ok ? { ok: true, value: { ...page.value, items: page.value.items.filter(same) } } : page;
  };
