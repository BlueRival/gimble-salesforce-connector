// The writes that make a deal's contact roles match its contacts. Written from:
// https://developer.salesforce.com/docs/atlas.en-us.object_reference.meta/object_reference/
// sforce_api_objects_opportunitycontactrole.htm (OpportunityId, ContactId and IsPrimary; each opportunity has only
// one primary contact; create, update and delete)
import type { Outcome } from '@gimble/server/connector';
import { z } from 'zod';
import { changing, collectionLimit, creating, removing, type Subrequest } from '../composite.js';
import { invalid } from './record.js';

/** One contact role of a deal. */
export const RoleRow = z.looseObject({ Id: z.string(), ContactId: z.string(), IsPrimary: z.boolean() });
export type RoleRow = z.infer<typeof RoleRow>;

const role = 'OpportunityContactRole';

/** The roles to remove, the flags to change, and the contacts to add. */
function planOf(existing: readonly RoleRow[], wanted: readonly string[]) {
  const contacts = [...new Set(wanted)];
  const [primary] = contacts;
  const kept = existing.filter(({ ContactId }) => contacts.includes(ContactId));
  const first = kept.find(({ ContactId }) => ContactId === primary);
  const flags = kept
    .filter((row) => row.IsPrimary !== (row === first))
    .map((row) => ({ id: row.Id, primary: row === first }));
  return {
    removed: existing.filter(({ ContactId }) => !contacts.includes(ContactId)).map(({ Id }) => Id),
    flags: [...flags.filter(({ primary: on }) => !on), ...flags.filter(({ primary: on }) => on)],
    added: contacts.filter((contact) => !existing.some(({ ContactId }) => ContactId === contact)),
    primary,
  };
}

/**
 * The subrequests that make the roles of a deal match `wanted`, the first contact primary: remove the roles of the
 * contacts left out, move the primary flag (off the old one first), and add roles for the new contacts. A role of a
 * kept contact keeps its other values. `deal` is the deal's id, or the reference of a deal the same call creates.
 */
export function roleWrites(
  deal: string,
  existing: readonly RoleRow[],
  wanted: readonly string[],
): Outcome<readonly Subrequest[]> {
  const { removed, flags, added, primary } = planOf(existing, wanted);
  if (Math.max(removed.length, flags.length, added.length) > collectionLimit)
    return invalid(
      'contactIds',
      `A deal can gain or lose at most ${collectionLimit} contacts in one write. Write them in smaller steps.`,
    );
  const flagged = flags.map(({ id, primary: on }) => ({ id, IsPrimary: on }));
  const roles = added.map((contact) => ({ OpportunityId: deal, ContactId: contact, IsPrimary: contact === primary }));
  return {
    ok: true,
    value: [
      ...removing('removedRoles', removed),
      ...changing(role, 'flaggedRoles', flagged),
      ...creating(role, 'addedRoles', roles),
    ],
  };
}
