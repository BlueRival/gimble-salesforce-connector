// The pipelines of a Salesforce org. Written from:
// https://developer.salesforce.com/docs/atlas.en-us.object_reference.meta/object_reference/ (the Object Reference),
// page sforce_api_objects_opportunitystage.htm (OpportunityStage supports query; IsActive says whether a stage can
// be used; SortOrder orders the stages), and the pages named in vendor/record-type.ts
import type { Pipeline, RemoteId } from '@gimble/server';
import { type CallContext, fail, type FeatureOf, type ObjectHandler, type Outcome } from '@gimble/server/connector';
import { rest } from './api.js';
import { classify, messages } from './classify.js';
import { readOnly } from './features.js';
import { plainPipeline, typedPipeline } from './map/pipeline.js';
import { queryEvery, read } from './query.js';
import { PicklistValues, type RecordType, RecordTypes } from './vendor/record-type.js';
import { OpportunityStage } from './vendor/stage.js';

const soql =
  'SELECT Id, ApiName, MasterLabel, IsClosed, IsWon, DefaultProbability, SortOrder FROM OpportunityStage' +
  ' WHERE IsActive = true ORDER BY SortOrder';

/** The record types of the opportunity that are in use, without the master one, which stands for having none. */
async function recordTypes(ctx: CallContext, operation: string): Promise<Outcome<readonly RecordType[]>> {
  const request = read(rest(ctx.credentials, 'sobjects/Opportunity/describe'), operation);
  const got = await ctx.http.json(request, RecordTypes, classify);
  if (!got.ok) return got;
  return { ok: true, value: got.value.value.recordTypeInfos.filter(({ active, master }) => active && !master) };
}

/**
 * Whether a deal can be left without a record type. Not when the user has a default one: seen in an org on 2026-12-28,
 * a create with an empty record type is refused, and a change to an empty one gives the default without an error.
 */
export async function takesPlain(ctx: CallContext, operation: string): Promise<Outcome<boolean>> {
  const fields = await ctx.fields.definitions('deal');
  if (!fields.ok) return fields;
  if (!fields.value.some(({ key }) => key === 'RecordTypeId')) return { ok: true, value: true };
  const types = await recordTypes(ctx, operation);
  return types.ok ? { ok: true, value: !types.value.some((type) => type.defaultRecordTypeMapping) } : types;
}

/** The API names of the stages a record type offers, in order. */
async function offeredStages(ctx: CallContext, operation: string, { recordTypeId }: RecordType) {
  const path = `ui-api/object-info/Opportunity/picklist-values/${recordTypeId}/StageName`;
  return ctx.http.json(read(rest(ctx.credentials, path), operation), PicklistValues, classify);
}

/** Every pipeline: one per record type in use, and one for the deals that have none. */
export async function everyPipeline(ctx: CallContext, operation: string): Promise<Outcome<readonly Pipeline[]>> {
  const stages = await queryEvery(ctx, { operation, soql, what: 'stages' }, OpportunityStage);
  if (!stages.ok) return stages;
  const types = await recordTypes(ctx, operation);
  if (!types.ok) return types;
  const typed: Pipeline[] = [];
  for (const type of types.value) {
    const offered = await offeredStages(ctx, operation, type);
    if (!offered.ok) return offered;
    const names = offered.value.value.values.map(({ value }) => value);
    typed.push(typedPipeline(type, stages.value, names));
  }
  const isDefault = !typed.some((one) => one.isDefault);
  return { ok: true, value: [...typed, plainPipeline(stages.value, isDefault)] };
}

async function get(ctx: CallContext, id: RemoteId): Promise<Outcome<Pipeline>> {
  const every = await everyPipeline(ctx, 'pipeline.get');
  if (!every.ok) return every;
  const found = every.value.find((one) => one.id === id);
  return found === undefined ? fail('not_found', messages[404]) : { ok: true, value: found };
}

export const pipelines: ObjectHandler<Pipeline, never, never> = {
  list: async (ctx) => {
    const every = await everyPipeline(ctx, 'pipeline.list');
    return every.ok ? { ok: true, value: { items: every.value } } : every;
  },
  get,
};

export const pipelineFeatures: FeatureOf<'pipeline'> = {
  modifiedSince: 'none',
  searchFields: [],
  customFields: false,
  optimisticConcurrency: false,
  fields: { name: readOnly, stages: readOnly, isDefault: readOnly, status: readOnly },
};
