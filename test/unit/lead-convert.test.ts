import { FieldDefinition, LeadConvert, RemoteId } from '@gimble/core';
import { type Classifier, fail, type HttpClient, type HttpRequest, parseJson } from '@gimble/core/connector';
import { describe, expect, it } from 'vitest';
import { convertLead } from '../../src/lead-convert.js';
import { callContext, instanceUrl } from './http.js';

const id = RemoteId.parse('00Q000000000001AAA');
const organization = '001000000000001AAA';
const contact = '003000000000001AAA';
const deal = '006000000000001AAA';
const found = (...records: object[]) => JSON.stringify({ totalSize: records.length, done: true, records });
const openLead = found({ IsConverted: false });
const statuses = found({ ApiName: 'Closed - Converted' });
const stages = found({ Id: '1', ApiName: 'Proposal', IsClosed: false, IsWon: false, SortOrder: 1 });
const noTypes = JSON.stringify({ recordTypeInfos: [] });
const result = (inner: string) => `<e:Envelope><e:Body><result>${inner}</result></e:Body></e:Envelope>`;
const made = (dealId = '<opportunityId xsi:nil="true"/>') =>
  result(`<accountId>${organization}</accountId><contactId>${contact}</contactId>${dealId}<success>true</success>`);
const withDeal = made(`<opportunityId>${deal}</opportunityId>`);
const refusedFor = (code: string) =>
  result(
    `<errors><message>It isn&apos;t so.</message><statusCode>${code}</statusCode></errors><success>false</success>`,
  );
const exception = (code: string) => `<sf:exceptionCode>${code}</sf:exceptionCode>`;
const fault = (code: string) => `<e:Fault><faultcode>sf:${code}</faultcode>${exception(code)}</e:Fault>`;

/** Answers each request with the next text, by status 200, or 500 for a fault, and has the classifier read it. */
function answering(...texts: readonly string[]) {
  const sent: HttpRequest[] = [];
  const answer = (request: HttpRequest, classify: Classifier) => {
    const bodyText = texts[sent.length] ?? '';
    sent.push(request);
    const response = { status: bodyText.includes('Fault') ? 500 : 200, headers: {}, bodyText };
    const meaning = classify(response);
    if (meaning.kind === 'ok') return { ok: true, value: response } as const;
    return meaning.kind === 'error'
      ? ({ ok: false, error: meaning.error } as const)
      : fail(meaning.reason, 'The CRM is busy.');
  };
  const http: HttpClient = {
    json: async (request, schema, classify) => {
      const got = answer(request, classify);
      if (!got.ok) return got;
      const parsed = parseJson(got.value.bodyText, schema);
      return parsed.ok
        ? { ok: true, value: { value: parsed.value, response: got.value } }
        : fail('response_invalid', 'x');
    },
    text: async (request, classify) => answer(request, classify),
  };
  return { ctx: callContext(http), sent };
}

const convert = (input: object) =>
  LeadConvert.parse({ contact: { mode: 'create' }, organization: { mode: 'create' }, ...input });

/** The envelope a request holds, written with the credentials of the call. */
function envelopeOf(request: HttpRequest | undefined, ctx: ReturnType<typeof callContext>): string {
  return request?.body?.kind === 'signed' ? request.body.value(ctx.credentials) : '';
}

describe('converting a lead', () => {
  it('makes an organization and a contact, without a deal, and gives their ids', async () => {
    const { ctx, sent } = answering(openLead, statuses, made());
    expect(await convertLead(ctx, id, convert({}))).toEqual({
      ok: true,
      value: { contactId: contact, organizationId: organization },
    });
    expect(sent[2]).toMatchObject({
      method: 'POST',
      url: `${instanceUrl}/services/Soap/u/67.0`,
      operation: 'lead.convert',
      retrySafe: false,
      auth: 'grant',
    });
    const envelope = envelopeOf(sent[2], ctx);
    expect(envelope).toContain('<SessionHeader><sessionId>access-1</sessionId></SessionHeader>');
    expect(envelope).toContain(
      '<leadConverts><convertedStatus>Closed - Converted</convertedStatus>' +
        `<doNotCreateOpportunity>true</doNotCreateOpportunity><leadId>${id}</leadId></leadConverts>`,
    );
  });

  it('converts into existing records with a deal, then writes the stage and the close date', async () => {
    const { ctx, sent } = answering(openLead, statuses, withDeal, '');
    const input = convert({
      contact: { mode: 'existing', id: contact },
      organization: { mode: 'existing', id: organization },
      deal: { name: 'A & B <"new">', pipelineId: 'default', stageId: 'Proposal', closeDate: '2026-06-30' },
      ownerId: '005000000000001AAA',
    });
    expect(await convertLead(ctx, id, input)).toMatchObject({ ok: true, value: { dealId: deal } });
    expect(envelopeOf(sent[2], ctx)).toContain(
      `<accountId>${organization}</accountId><contactId>${contact}</contactId>` +
        '<convertedStatus>Closed - Converted</convertedStatus><doNotCreateOpportunity>false</doNotCreateOpportunity>' +
        `<leadId>${id}</leadId><opportunityName>A &amp; B &lt;&quot;new&quot;&gt;</opportunityName>` +
        '<ownerId>005000000000001AAA</ownerId>',
    );
    expect(sent[3]).toMatchObject({
      method: 'PATCH',
      url: `${instanceUrl}/services/data/v67.0/sobjects/Opportunity/${deal}`,
      body: { value: { StageName: 'Proposal', CloseDate: '2026-06-30' } },
    });
  });

  it('puts the deal in the first open stage of the pipeline given', async () => {
    const { ctx, sent } = answering(openLead, stages, noTypes, statuses, withDeal, '');
    const input = convert({ deal: { name: 'x', pipelineId: 'default' } });
    expect(await convertLead(ctx, id, input)).toMatchObject({ ok: true });
    expect(sent[5]?.body).toMatchObject({ value: { StageName: 'Proposal' } });
  });

  it('names the records it made when the deal cannot be finished, or when no contact is named', async () => {
    const input = convert({ deal: { name: 'x', closeDate: '2026-06-30' } });
    const failing = answering(openLead, statuses, withDeal, 'Fault');
    const unnamed = answering(openLead, statuses, withDeal.replace(contact, ''));
    const newOrganization = { objectType: 'organization', id: organization };
    const newDeal = { objectType: 'deal', id: deal };
    expect(await convertLead(failing.ctx, id, input)).toMatchObject({
      ok: false,
      error: { code: 'unavailable', partial: [{ objectType: 'contact', id: contact }, newOrganization, newDeal] },
    });
    expect(await convertLead(unnamed.ctx, id, input)).toMatchObject({
      ok: false,
      error: { code: 'response_invalid', partial: [newOrganization, newDeal] },
    });
  });

  it('refuses what this CRM cannot convert into, before anything is sent', async () => {
    const { ctx, sent } = answering();
    const got = [
      await convertLead(ctx, id, convert({ organization: { mode: 'none' } })),
      await convertLead(ctx, id, convert({ contact: { mode: 'existing', id: contact } })),
      await convertLead(ctx, RemoteId.parse('x'), convert({})),
    ];
    expect(got.map((one) => one.ok || one.error.code)).toEqual(['unsupported', 'validation_failed', 'not_found']);
    expect(sent).toEqual([]);
  });

  it('stops before the conversion when the lead, the pipeline or a converted status is not there', async () => {
    const placed = convert({ deal: { name: 'x', pipelineId: 'gone' } });
    const cases = [
      [[found()], convert({}), 'not_found'],
      [[found({ IsConverted: true })], convert({}), 'conflict'],
      [[openLead, stages, noTypes], placed, 'validation_failed'],
      [[openLead, found()], convert({}), 'rejected'],
      [['Fault'], convert({}), 'unavailable'],
      [[openLead, 'Fault'], convert({}), 'unavailable'],
      [[openLead, 'Fault'], placed, 'unavailable'],
    ] as const;
    for (const [answers, input, code] of cases) {
      const { ctx, sent } = answering(...answers);
      expect(await convertLead(ctx, id, input)).toMatchObject({ ok: false, error: { code } });
      expect(sent.every(({ method }) => method === 'GET')).toBe(true);
    }
  });

  it('refuses the pipeline for deals without a record type when the user has a default one', async () => {
    const recordTypeId = '012000000000001AAA';
    const type = {
      recordTypeId,
      name: 'R',
      active: true,
      available: true,
      defaultRecordTypeMapping: true,
      master: false,
    };
    const { ctx, sent } = answering(openLead, JSON.stringify({ recordTypeInfos: [type] }));
    const key = { objectType: 'deal', key: 'RecordTypeId', label: 'R', type: 'reference', custom: false };
    const definition = FieldDefinition.parse({ ...key, required: false, readOnly: false });
    const fields = { ...ctx.fields, definitions: async () => ({ ok: true as const, value: [definition] }) };
    const input = convert({ deal: { name: 'x', pipelineId: 'default', stageId: 'Proposal' } });
    const got = await convertLead({ ...ctx, fields }, id, input);
    expect(got).toMatchObject({ ok: false, error: { issues: [{ path: 'deal.pipelineId' }] } });
    expect(sent).toHaveLength(2);
  });

  it('says why the conversion or the call was refused', async () => {
    const cases = [
      [refusedFor('CANNOT_UPDATE_CONVERTED_LEAD'), 'conflict'],
      [refusedFor('DUPLICATES_DETECTED'), 'duplicate'],
      [refusedFor('INVALID_ID_FIELD'), 'validation_failed'],
      [fault('INVALID_SESSION_ID'), 'auth_required'],
      [fault('REQUEST_LIMIT_EXCEEDED'), 'quota_exhausted'],
      [fault('SERVER_UNAVAILABLE'), 'unavailable'],
      ['Fault: not XML', 'unavailable'],
      ['something else', 'response_invalid'],
    ] as const;
    for (const [answer, code] of cases) {
      const { ctx } = answering(openLead, statuses, answer);
      expect(await convertLead(ctx, id, convert({}))).toMatchObject({ ok: false, error: { code } });
    }
  });
});
