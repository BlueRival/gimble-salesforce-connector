// The pipelines of a Salesforce org, made of its opportunity stages. Written from:
// https://developer.salesforce.com/docs/atlas.en-us.object_reference.meta/object_reference/ (the Object Reference),
// page sforce_api_objects_opportunitystage.htm
// (each stage is a value of the StageName picklist of an opportunity, identified by its ApiName; IsClosed and IsWon
// say how a deal in it ends; DefaultProbability is its probability)
// Salesforce sets the stages by sales process, and a sales process belongs to a record type of the opportunity. So a
// record type is a pipeline, and the deals without a record type are in one more.
import { Decimal, Pipeline, RemoteId } from '@gimble/server';
import type { RecordType } from '../vendor/record-type.js';
import type { OpportunityStage } from '../vendor/stage.js';
import { entry } from './record.js';

/** The id of the pipeline of the deals that have no record type. */
export const plainPipelineId = RemoteId.parse('default');

const outcomeOf = ({ IsClosed, IsWon }: OpportunityStage) => {
  if (!IsClosed) return 'open';
  return IsWon ? 'won' : 'lost';
};

type Head = Pick<Pipeline, 'id' | 'name' | 'isDefault' | 'status'>;

/** A pipeline, from its stages in their order. A stage's id is its API name, which a deal holds. */
const pipelineOf = (head: Head, stages: readonly OpportunityStage[]): Pipeline =>
  Pipeline.parse({
    ...head,
    stages: stages.map((stage, order) => {
      const probability = Decimal.safeParse(String(stage.DefaultProbability));
      return {
        id: stage.ApiName,
        name: stage.MasterLabel ?? stage.ApiName,
        order,
        outcome: outcomeOf(stage),
        ...entry('probability', probability.success ? probability.data : undefined),
        status: 'active',
      };
    }),
  });

/**
 * The pipeline of the deals that have no record type, with every stage. It is archived when it is not the default one:
 * then the user has a record type of their own, which Salesforce gives to every deal that would have none.
 */
export const plainPipeline = (stages: readonly OpportunityStage[], isDefault: boolean): Pipeline =>
  pipelineOf(
    { id: plainPipelineId, name: 'Opportunity stages', isDefault, status: isDefault ? 'active' : 'archived' },
    stages,
  );

/** The pipeline of a record type, with the stages it offers. One the user cannot put deals in is archived. */
export function typedPipeline(type: RecordType, stages: readonly OpportunityStage[], offered: readonly string[]) {
  const own = offered.flatMap((name) => stages.filter(({ ApiName }) => ApiName === name));
  const status = type.available ? 'active' : 'archived';
  const { name, defaultRecordTypeMapping: isDefault } = type;
  return pipelineOf({ id: RemoteId.parse(type.recordTypeId), name, isDefault, status }, own);
}

/** The first stage a deal can be open in, which a deal starts in when no stage is given. */
export const firstOpenStage = ({ stages }: Pipeline): RemoteId | undefined =>
  stages.find(({ outcome }) => outcome === 'open')?.id;
