// The SOAP call that converts a lead, and its answers. Written from:
// https://developer.salesforce.com/docs/atlas.en-us.api.meta/api/sforce_api_calls_convertlead.htm (the arguments of a
// LeadConvert, up to 100 in one call)
// https://developer.salesforce.com/docs/atlas.en-us.api.meta/api/sforce_api_calls_convertlead_leadconvertresult.htm
// (accountId, contactId, opportunityId, success and errors)
// Seen in an org on 2026-12-27: the answer is 200 with success false and errors with statusCode and message when the
// lead cannot be converted, and 500 with a Fault, whose exceptionCode says why, when the call itself is refused. The
// session header takes the OAuth access token; the bearer header alone is refused.
// A value is read by the name of its element. Text in an answer has its < written as &lt;, so no text can pass for one.

const escapes: Readonly<Record<string, string>> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' };
const written = (text: string) => text.replaceAll(/[&<>"]/g, (found) => escapes[found] ?? '');

/** The order the vendor's schema gives the elements. It refuses another one. */
const order = [
  'accountId',
  'contactId',
  'convertedStatus',
  'doNotCreateOpportunity',
  'leadId',
  'opportunityName',
  'ownerId',
] as const;

export type ConvertField = (typeof order)[number];

/** The envelope that converts one lead, with the token of the session. */
export function convertEnvelope(token: string, fields: Readonly<Partial<Record<ConvertField, string>>>): string {
  const elements = order.map((name) => {
    const value = fields[name];
    return value === undefined ? '' : `<${name}>${written(value)}</${name}>`;
  });
  return (
    '<?xml version="1.0" encoding="utf-8"?>' +
    '<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/" xmlns="urn:partner.soap.sforce.com">' +
    `<s:Header><SessionHeader><sessionId>${written(token)}</sessionId></SessionHeader></s:Header>` +
    `<s:Body><convertLead><leadConverts>${elements.join('')}</leadConverts></convertLead></s:Body></s:Envelope>`
  );
}

/** The text of the first element with this name, or nothing when it is absent or empty. */
function element(xml: string, name: string): string | undefined {
  return new RegExp(`<(?:\\w+:)?${name}>([^<]+)</`).exec(xml)?.[1];
}

/** The ids of the records a converted lead became. */
export const convertedIds = (xml: string) => ({
  organization: element(xml, 'accountId'),
  contact: element(xml, 'contactId'),
  deal: element(xml, 'opportunityId'),
});

/** Why the call or the conversion failed, or nothing when the lead was converted. */
export function convertFailure(xml: string): { readonly code: string; readonly message?: string } | undefined {
  if (element(xml, 'success') === 'true') return undefined;
  const code = element(xml, 'exceptionCode') ?? element(xml, 'statusCode') ?? element(xml, 'faultcode') ?? 'UNKNOWN';
  const message = element(xml, 'exceptionMessage') ?? element(xml, 'message') ?? element(xml, 'faultstring');
  return { code, ...(message === undefined ? {} : { message }) };
}
