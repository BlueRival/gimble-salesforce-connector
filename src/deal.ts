// Salesforce opportunities as unified deals. Written from:
// https://developer.salesforce.com/docs/atlas.en-us.object_reference.meta/object_reference/ (the Object Reference),
// page sforce_api_objects_opportunity.htm (Name, StageName and CloseDate are required; an update of Amount is
// ignored when the opportunity has products, which HasOpportunityLineItem says; IsClosed and IsWon follow the stage;
// a deleted opportunity goes to the Recycle Bin and can be undeleted), and page
// sforce_api_objects_opportunitycontactrole.htm (the contacts of a deal are its contact roles, read through the
// OpportunityContactRoles relationship)
import type { Deal, DealCreate, DealUpdate, RemoteId } from '@gimble/core';
import { type CallContext, fail, type FeatureOf, type ObjectHandler, type Outcome } from '@gimble/core/connector';
import { z } from 'zod';
import { salesforceId } from './api.js';
import { messages } from './classify.js';
import { createdId } from './composite.js';
import { deletedWindowDays, readOnly, readWrite, unreadable } from './features.js';
import { RoleRow, roleWrites } from './map/contact-roles.js';
import { dealColumns, dealOf, dealSent } from './map/deal.js';
import { firstOpenStage, plainPipelineId } from './map/pipeline.js';
import { invalid } from './map/record.js';
import { everyPipeline, takesPlain } from './pipeline.js';
import { personsAmong } from './persons.js';
import { queryFirst } from './query.js';
import { editOf, recordHandlers } from './records.js';
import { nameMatch, searchBy } from './search.js';

const handlers = recordHandlers<Deal, DealUpdate>({
  objectType: 'deal',
  sobject: 'Opportunity',
  read: dealOf,
  sent: dealSent,
  columns: dealColumns,
  accountColumn: 'AccountId',
});

/** The place of a deal, and what an answer about it is reported as. */
interface Place {
  readonly operation: string;
  readonly pipelineId: RemoteId | undefined;
  /** The start of the paths in the issues. */
  readonly prefix?: string;
}

/** The first open stage of the pipeline given, or of the default one, for a deal that names no stage. */
export async function firstPlace(ctx: CallContext, { operation, pipelineId, prefix = '' }: Place) {
  const every = await everyPipeline(ctx, operation);
  if (!every.ok) return every;
  const pipeline = every.value.find(({ id, isDefault }) => (pipelineId === undefined ? isDefault : id === pipelineId));
  if (pipeline === undefined) return invalid(`${prefix}pipelineId`, 'There is no pipeline with this id.');
  const stageId = firstOpenStage(pipeline);
  if (stageId === undefined) {
    return invalid(`${prefix}stageId`, 'There is no open stage to put the deal in. Give a stageId.');
  }
  return { ok: true, value: { pipelineId: pipeline.id, stageId } } as const;
}

/** Refuses the pipeline of the deals without a record type when Salesforce would give the deal one. */
export async function plainPlace(ctx: CallContext, { operation, pipelineId, prefix = '' }: Place) {
  if (pipelineId !== plainPipelineId) return { ok: true, value: undefined } as const;
  const takes = await takesPlain(ctx, operation);
  if (!takes.ok) return takes;
  return takes.value
    ? ({ ok: true, value: undefined } as const)
    : invalid(`${prefix}pipelineId`, 'This CRM account puts no more deals in this pipeline. Give an active pipeline.');
}

/** The changes without the pipeline, for a deal that is to have no record type and has none. */
function unplaced<Changes extends DealUpdate>({ pipelineId: _, ...rest }: Changes) {
  return rest;
}

/** The deal to create, in the first open stage when it names none: Salesforce needs a stage. */
async function staged(ctx: CallContext, input: DealCreate): Promise<Outcome<DealCreate>> {
  if (input.stageId !== undefined) return { ok: true, value: input };
  const place = await firstPlace(ctx, { operation: 'deal.create', pipelineId: input.pipelineId });
  return place.ok ? { ok: true, value: { ...input, ...place.value } } : place;
}

async function create(ctx: CallContext, input: DealCreate): Promise<Outcome<Deal>> {
  const roles = roleWrites(createdId, [], input.contactIds ?? []);
  if (!roles.ok) return roles;
  const placed = await plainPlace(ctx, { operation: 'deal.create', pipelineId: input.pipelineId });
  if (!placed.ok) return placed;
  const given = await staged(ctx, input);
  if (!given.ok) return given;
  // Salesforce refuses an empty record type on a create, so a deal without one names none.
  const changes = given.value.pipelineId === plainPipelineId ? unplaced(given.value) : given.value;
  return handlers.create(ctx, changes, roles.value);
}

const DealRoles = z.looseObject({
  AccountId: z.string().nullish(),
  OpportunityContactRoles: z.looseObject({ records: z.array(RoleRow) }).nullable(),
});

/** What a deal is linked to: its account, and its contact roles. */
interface Linked {
  readonly account: string | undefined;
  readonly roles: readonly RoleRow[];
}

/** The account and the contact roles of a deal, or `not_found` when there is no such deal. */
async function linkedOf(ctx: CallContext, id: RemoteId): Promise<Outcome<Linked>> {
  if (salesforceId.exec(id) === null) return fail('not_found', messages[404]);
  const roles = '(SELECT Id, ContactId, IsPrimary FROM OpportunityContactRoles)';
  const soql = `SELECT Id, AccountId, ${roles} FROM Opportunity WHERE Id = '${id}'`;
  const got = await queryFirst(ctx, { operation: 'deal.update', soql }, DealRoles);
  if (!got.ok) return got;
  if (got.value === undefined) return fail('not_found', messages[404]);
  const { AccountId: account, OpportunityContactRoles: rows } = got.value;
  return { ok: true, value: { account: account ?? undefined, roles: rows?.records ?? [] } };
}

/** The fields to empty so that the deal leaves a person who is its account and none of the contacts wanted. */
async function leaving(ctx: CallContext, account: string | undefined, wanted: readonly string[]) {
  const persons = await personsAmong(ctx, 'deal.update', [account]);
  if (!persons.ok) return persons;
  const person = persons.value.get(account ?? '');
  const leaves = person !== undefined && !wanted.includes(person);
  return { ok: true, value: leaves ? ['organizationId'] : [] } as const;
}

/**
 * The writes that make the deal's contacts the ones given or cleared, and the fields to empty with them. Both are none
 * when the contacts are not written.
 */
async function contactWrites(ctx: CallContext, id: RemoteId, edit: { changes: DealUpdate; clear: readonly string[] }) {
  const wanted = edit.changes.contactIds ?? (edit.clear.includes('contactIds') ? [] : undefined);
  if (wanted === undefined) return { ok: true, value: { alongside: [], emptied: [] } } as const;
  const existing = await linkedOf(ctx, id);
  if (!existing.ok) return existing;
  const { account, roles } = existing.value;
  const alongside = roleWrites(id, roles, wanted);
  if (!alongside.ok) return alongside;
  const emptied = await leaving(ctx, account, wanted);
  if (!emptied.ok) return emptied;
  return { ok: true, value: { alongside: alongside.value, emptied: emptied.value } } as const;
}

const Products = z.looseObject({ HasOpportunityLineItem: z.boolean() });

/** Whether the amount of a deal can be written: not when the deal has products, whose prices make the amount. */
async function amountWritable(ctx: CallContext, id: RemoteId): Promise<Outcome<void>> {
  if (salesforceId.exec(id) === null) return fail('not_found', messages[404]);
  const soql = `SELECT Id, HasOpportunityLineItem FROM Opportunity WHERE Id = '${id}'`;
  const got = await queryFirst(ctx, { operation: 'deal.update', soql }, Products);
  if (!got.ok) return got;
  if (got.value === undefined) return fail('not_found', messages[404]);
  if (got.value.HasOpportunityLineItem)
    return invalid('amount', 'The amount of this deal is the total of its products. Change the products instead.');
  return { ok: true, value: undefined };
}

const Typed = z.looseObject({ RecordTypeId: z.string().nullable() });

/** The changes to send: without the pipeline when the deal is to have no record type and has none. */
async function moved(ctx: CallContext, id: RemoteId, changes: DealUpdate): Promise<Outcome<DealUpdate>> {
  const operation = 'deal.update';
  const placed = await plainPlace(ctx, { operation, pipelineId: changes.pipelineId });
  if (placed.ok) return { ok: true, value: changes };
  if (placed.error.code !== 'validation_failed') return placed;
  if (salesforceId.exec(id) === null) return fail('not_found', messages[404]);
  const soql = `SELECT Id, RecordTypeId FROM Opportunity WHERE Id = '${id}'`;
  const got = await queryFirst(ctx, { operation, soql }, Typed);
  if (!got.ok) return got;
  if (got.value === undefined) return fail('not_found', messages[404]);
  return got.value.RecordTypeId === null ? { ok: true, value: unplaced(changes) } : placed;
}

const update: NonNullable<ObjectHandler<Deal, DealCreate, DealUpdate>['update']> = async (ctx, id, edit) => {
  const clear = edit.options.clear ?? [];
  if (edit.changes.amount !== undefined || clear.includes('amount')) {
    const writable = await amountWritable(ctx, id);
    if (!writable.ok) return writable;
  }
  const changes = await moved(ctx, id, edit.changes);
  if (!changes.ok) return changes;
  const contacts = await contactWrites(ctx, id, { changes: edit.changes, clear });
  if (!contacts.ok) return contacts;
  const { alongside, emptied } = contacts.value;
  const whole = { ...editOf(edit), clear: [...clear, ...emptied], changes: changes.value, alongside };
  return handlers.update(ctx, id, whole);
};

export const deals: ObjectHandler<Deal, DealCreate, DealUpdate> = {
  list: handlers.list,
  get: (ctx, id, { fields }) => handlers.get(ctx, id, fields),
  create,
  update,
  delete: handlers.remove,
  listDeleted: handlers.listDeleted,
  search: searchBy(handlers.search, { name: nameMatch }),
};

const required = { ...readWrite, requiredOnCreate: true, clearable: false };
const kept = { ...readWrite, clearable: false };

export const dealFeatures: FeatureOf<'deal'> = {
  modifiedSince: 'best_effort',
  searchFields: ['name'],
  searchConsistency: 'immediate',
  customFields: true,
  optimisticConcurrency: true,
  deletion: 'recoverable',
  deletedWindowDays,
  fields: {
    name: required,
    amount: readWrite,
    // An emptied probability becomes that of the stage.
    probability: kept,
    closeDate: required,
    lostReason: unreadable,
    organizationId: readWrite,
    ownerId: kept,
    source: readWrite,
    pipelineId: kept,
    stageId: kept,
    outcome: readOnly,
    closedAt: readOnly,
    contactIds: readWrite,
    status: readOnly,
  },
};
