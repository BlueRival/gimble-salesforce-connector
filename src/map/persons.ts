// The links of records to person accounts, which are given as links to the contact. See ../persons.ts.
import type { ObjectType } from '@gimble/core';

/** The person accounts that records link to, by account id, with the contact of each. */
export type Persons = ReadonlyMap<string, string>;

/** A link to a record. */
export interface Link {
  readonly objectType: ObjectType;
  readonly id: string;
}

/** The links, with those to a person account made links to its contact, and each record once. */
export function linksToContacts(links: readonly Link[], persons: Persons | undefined): readonly Link[] {
  const given = links.map((link): Link => {
    const contact = persons?.get(link.id);
    return contact === undefined ? link : { objectType: 'contact', id: contact };
  });
  return [...new Map(given.map((link) => [link.id, link])).values()];
}

/** The id of an account that is an organization, or nothing for that of a person. */
export const organizationIdOf = (account: string | undefined, persons: Persons | undefined) =>
  account !== undefined && persons?.has(account) === true ? undefined : account;
