// How many records a task, a call or a meeting links to. Seen in a test org with Shared Activities on, 2026-12-30: 50
// contacts are taken and 51 are refused. The lead, the organization and the deal are one each, since each is in one
// field.
import type { CallContext, ObjectFeatures, Outcome } from '@gimble/core/connector';
import { isHidden } from './features.js';
import { peopleCount } from './map/activity.js';

const none = 0;
const one = 1;
const sharedContacts = 50;

/** The most links of each type in an org with Shared Activities. */
export const activityLinks = {
  user: none,
  pipeline: none,
  task: none,
  call: none,
  meeting: none,
  note: none,
  email: none,
  organization: one,
  deal: one,
  lead: one,
  contact: sharedContacts,
};

const onOneContact = { maxLinks: { ...activityLinks, contact: one } };

/** The features with the links that activities of the org take. A user who may not see tasks has what every org has. */
export async function narrowActivities(
  ctx: Pick<CallContext, 'fields'>,
  features: ObjectFeatures,
): Promise<Outcome<ObjectFeatures>> {
  // Shared Activities is one setting for tasks, calls and meetings, so the fields of tasks tell for all three.
  const found = await ctx.fields.definitions('task');
  if (!found.ok && !isHidden(found.error)) return found;
  if (found.ok && found.value.some(({ key }) => key === peopleCount)) return { ok: true, value: features };
  const { task, call, meeting } = features;
  const narrowed = {
    ...(task && { task: { ...task, ...onOneContact } }),
    ...(call && { call: { ...call, ...onOneContact } }),
    ...(meeting && { meeting: { ...meeting, ...onOneContact } }),
  };
  return { ok: true, value: { ...features, ...narrowed } };
}
