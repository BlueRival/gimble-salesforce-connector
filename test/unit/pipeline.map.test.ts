import { describe, expect, it } from 'vitest';
import { firstOpenStage, plainPipeline, typedPipeline } from '../../src/map/pipeline.js';
import { RecordType } from '../../src/vendor/record-type.js';
import { OpportunityStage } from '../../src/vendor/stage.js';

const stage = (ApiName: string, rest: object = {}) =>
  OpportunityStage.parse({
    attributes: { type: 'OpportunityStage' },
    Id: '01J000000000001AAA',
    ApiName,
    MasterLabel: ApiName,
    IsClosed: false,
    IsWon: false,
    DefaultProbability: 10,
    SortOrder: 1,
    ...rest,
  });

const stages = [
  stage('Prospecting'),
  stage('Closed Won', { IsClosed: true, IsWon: true, DefaultProbability: 100, SortOrder: 9 }),
  stage('Closed Lost', { IsClosed: true, DefaultProbability: 0, SortOrder: 10, MasterLabel: null }),
];

const renewals = RecordType.parse({
  recordTypeId: '012000000000001AAA',
  name: 'Renewals',
  active: true,
  available: true,
  defaultRecordTypeMapping: false,
  master: false,
});

describe('plainPipeline', () => {
  it('has every stage, in the order given, each named by its API name', () => {
    expect(plainPipeline(stages, true)).toEqual({
      id: 'default',
      name: 'Opportunity stages',
      isDefault: true,
      status: 'active',
      stages: [
        { id: 'Prospecting', name: 'Prospecting', order: 0, outcome: 'open', probability: '10', status: 'active' },
        { id: 'Closed Won', name: 'Closed Won', order: 1, outcome: 'won', probability: '100', status: 'active' },
        { id: 'Closed Lost', name: 'Closed Lost', order: 2, outcome: 'lost', probability: '0', status: 'active' },
      ],
    });
  });

  it('leaves out a probability the stage does not have', () => {
    const [only] = plainPipeline([stage('Qualify', { DefaultProbability: null })], true).stages;
    expect(only).toEqual({ id: 'Qualify', name: 'Qualify', order: 0, outcome: 'open', status: 'active' });
  });
});

describe('typedPipeline', () => {
  it('has the stages the record type offers, in its order, without the ones that are not in use', () => {
    const got = typedPipeline(renewals, stages, ['Closed Won', 'Prospecting', 'Retired']);
    expect(got).toMatchObject({ id: '012000000000001AAA', name: 'Renewals', isDefault: false, status: 'active' });
    expect(got.stages.map(({ id, order }) => [id, order])).toEqual([
      ['Closed Won', 0],
      ['Prospecting', 1],
    ]);
  });

  it('is archived when the user cannot use the record type', () => {
    expect(typedPipeline({ ...renewals, available: false }, stages, []).status).toBe('archived');
  });
});

describe('firstOpenStage', () => {
  it('gives the first stage that is not closed', () => {
    const pipeline = typedPipeline(renewals, stages, ['Closed Won', 'Prospecting']);
    expect(firstOpenStage(pipeline)).toBe('Prospecting');
  });

  it('gives nothing when every stage is closed', () => {
    expect(firstOpenStage(plainPipeline(stages.slice(1), true))).toBeUndefined();
  });
});
