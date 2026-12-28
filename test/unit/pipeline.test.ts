import { RemoteId } from '@gimble/server';
import { describe, expect, it } from 'vitest';
import { pipelines } from '../../src/pipeline.js';
import { callContext, fakeHttp, instanceUrl } from './http.js';

const stageOf = (ApiName: string) => ({ ApiName, MasterLabel: ApiName, IsClosed: false, IsWon: false });
const stages = { totalSize: 2, done: true, records: [stageOf('Prospecting'), stageOf('Proposal')] };
const typeOf = (recordTypeId: string, rest: object = {}) => ({
  recordTypeId,
  name: recordTypeId,
  active: true,
  available: true,
  defaultRecordTypeMapping: false,
  master: false,
  ...rest,
});
const master = typeOf('master', { master: true, defaultRecordTypeMapping: true });
const offered = (...names: string[]) => ({ values: names.map((value) => ({ value, label: value })) });
const plainOrg = [stages, { recordTypeInfos: [master] }];
const typedOrg = [
  stages,
  { recordTypeInfos: [typeOf('new', { defaultRecordTypeMapping: true }), typeOf('old', { active: false }), master] },
  offered('Proposal'),
];

describe('pipelines', () => {
  it('gives one pipeline with every stage to an org without record types', async () => {
    const { http, sent } = fakeHttp(plainOrg);
    const got = await pipelines.list?.(callContext(http), {});
    expect(sent.map(({ url }) => url)).toEqual([
      `${instanceUrl}/services/data/v67.0/query`,
      `${instanceUrl}/services/data/v67.0/sobjects/Opportunity/describe`,
    ]);
    expect(sent[0]?.query).toEqual({
      q:
        'SELECT Id, ApiName, MasterLabel, IsClosed, IsWon, DefaultProbability, SortOrder FROM OpportunityStage' +
        ' WHERE IsActive = true ORDER BY SortOrder',
    });
    const one = {
      id: 'default',
      isDefault: true,
      status: 'active',
      stages: [{ id: 'Prospecting' }, { id: 'Proposal' }],
    };
    expect(got).toMatchObject({ ok: true, value: { items: [one] } });
  });

  it('gives a pipeline per record type in use, with its stages, and one for the deals without one', async () => {
    const { http, sent } = fakeHttp(typedOrg);
    const got = await pipelines.list?.(callContext(http), {});
    expect(sent).toHaveLength(3);
    expect(sent[2]?.url).toBe(
      `${instanceUrl}/services/data/v67.0/ui-api/object-info/Opportunity/picklist-values/new/StageName`,
    );
    const typed = { id: 'new', isDefault: true, stages: [{ id: 'Proposal' }] };
    expect(got).toMatchObject({
      ok: true,
      value: { items: [typed, { id: 'default', isDefault: false, status: 'archived' }] },
    });
  });

  it('refuses when there are more stages than one call reads', async () => {
    const { http } = fakeHttp([{ ...stages, done: false, nextRecordsUrl: '/services/data/v67.0/query/01g-2000' }]);
    expect(await pipelines.list?.(callContext(http), {})).toMatchObject({ ok: false, error: { code: 'unsupported' } });
  });

  it('gives the error of the call that failed', async () => {
    for (const answers of [[], typedOrg.slice(0, 1), typedOrg.slice(0, 2)]) {
      const { http, sent } = fakeHttp(answers);
      const got = await pipelines.list?.(callContext(http), {});
      expect(got).toMatchObject({ ok: false, error: { code: 'response_invalid' } });
      expect(sent).toHaveLength(answers.length + 1);
    }
  });

  it('reads one pipeline by its id, and finds no other', async () => {
    const found = await pipelines.get?.(callContext(fakeHttp(typedOrg).http), RemoteId.parse('new'), {});
    const none = await pipelines.get?.(callContext(fakeHttp(typedOrg).http), RemoteId.parse('old'), {});
    const failed = await pipelines.get?.(callContext(fakeHttp([]).http), RemoteId.parse('new'), {});
    expect(found).toMatchObject({ ok: true, value: { id: 'new' } });
    expect(none).toMatchObject({ ok: false, error: { code: 'not_found' } });
    expect(failed).toMatchObject({ ok: false, error: { code: 'response_invalid' } });
  });
});
