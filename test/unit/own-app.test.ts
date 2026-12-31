import { type Credentials, fail, type HttpClient } from '@gimble/core/connector';
import { describe, expect, it } from 'vitest';
import { authFor } from '../../src/auth.js';
import { authContext, fakeHttp } from './http.js';
import { privatePem } from './rsa.js';

const host = 'example-co.my.salesforce.com';
const values = { myDomain: host, clientId: 'client-2', clientSecret: 'secret-2' };
const token = {
  access_token: 'access-1',
  scope: 'api',
  instance_url: `https://${host}`,
  id: 'https://login.salesforce.com/id/00D000000000001AAA/005000000000001AAA',
  token_type: 'Bearer',
};
const form = { grant_type: 'client_credentials', client_id: 'client-2', client_secret: 'secret-2' };
const kept: Credentials = {
  kind: 'oauth',
  accessToken: 'access-1',
  scopes: ['api'],
  attributes: { ...values, instanceUrl: `https://${host}` },
};

function own() {
  const { clientCredentials, refresh, ...auth } = authFor({});
  if (!clientCredentials || !refresh) throw new Error('clientCredentials');
  return { ...auth, ...clientCredentials, refresh };
}

const failing = (code: 'auth_required' | 'unavailable'): HttpClient => ({
  json: async () => Promise.resolve(fail(code, 'The CRM says no.')),
  text: async () => Promise.resolve(fail(code, 'The CRM says no.')),
});

describe('client credentials', () => {
  it('is offered without an app of the operator, and the sign-in in the browser is not', () => {
    expect(own().oauth).toBeUndefined();
    expect(own().fields.map(({ key, type }) => [key, type])).toEqual([
      ['myDomain', 'text'],
      ['clientId', 'text'],
      ['clientSecret', 'secret'],
    ]);
  });

  it('asks the My Domain host for a token and keeps the answers for the next one', async () => {
    const { http, sent } = fakeHttp([token]);
    const got = await own().signIn(authContext(http), values);
    expect(sent[0]).toMatchObject({
      method: 'POST',
      url: `https://${host}/services/oauth2/token`,
      auth: 'none',
      body: { kind: 'form', value: form },
    });
    expect(got).toEqual({
      ok: true,
      value: { credentials: kept, tenant: { tenantId: '00D000000000001AAA', attributes: {} } },
    });
  });

  it('takes the address as people copy it, and the host of a sandbox or developer org', async () => {
    const { http, sent } = fakeHttp([token, token]);
    await own().signIn(authContext(http), { ...values, myDomain: ' https://Example-Co.my.salesforce.com/ ' });
    await own().signIn(authContext(http), { ...values, myDomain: 'example-co--dev.develop.my.salesforce.com' });
    expect(sent.map(({ url }) => new URL(url).host)).toEqual([host, 'example-co--dev.develop.my.salesforce.com']);
  });

  it.each([
    'login.salesforce.com',
    'example.test',
    'https://example.test/x.my.salesforce.com',
    'a.b.c.my.salesforce.com',
  ])('sends no secret to %s', async (myDomain) => {
    const { http, sent } = fakeHttp([]);
    const got = await own().signIn(authContext(http), { ...values, myDomain });
    expect(got).toMatchObject({ ok: false, error: { code: 'validation_failed', issues: [{ path: 'myDomain' }] } });
    expect(sent).toEqual([]);
  });

  it('says what to check when the CRM refuses the values', async () => {
    const got = await own().signIn(authContext(failing('auth_required')), values);
    expect(got).toMatchObject({ ok: false, error: { code: 'auth_required' } });
    expect(!got.ok && got.error.message).toContain('a user to run as');
  });

  it('asks for the My Domain address when there is none', async () => {
    const { http } = fakeHttp([]);
    const got = await own().signIn(authContext(http), {});
    expect(got).toMatchObject({ ok: false, error: { issues: [{ path: 'myDomain' }] } });
  });

  it.each(['auth_required', 'unavailable'] as const)('passes on that a renewal failed with %s', async (code) => {
    const got = await own().refresh(authContext(failing(code)), kept);
    expect(got).toMatchObject({ ok: false, error: { code } });
  });

  it('does not blame the values when the CRM is down', async () => {
    const got = await own().signIn(authContext(failing('unavailable')), values);
    expect(got).toMatchObject({ ok: false, error: { code: 'unavailable', message: 'The CRM says no.' } });
  });

  it('cannot renew the sign-in of a person without the app of the operator', async () => {
    const person: Credentials = { ...kept, refreshToken: 'refresh-1', attributes: { instanceUrl: `https://${host}` } };
    const got = await own().refresh(authContext(failing('unavailable')), person);
    expect(got).toMatchObject({ ok: false, error: { code: 'auth_required' } });
  });

  it('gets the next token with the kept answers, which stay with the new token', async () => {
    const { http, sent } = fakeHttp([{ ...token, access_token: 'access-2' }]);
    const got = await own().refresh(authContext(http), kept);
    expect(sent[0]).toMatchObject({
      url: `https://${host}/services/oauth2/token`,
      body: { kind: 'form', value: form },
    });
    expect(got).toEqual({ ok: true, value: { ...kept, accessToken: 'access-2' } });
  });
});

describe('certificate', () => {
  const answers = { myDomain: host, clientId: 'client-2', username: 'ada@example.test', privateKey: privatePem };

  function signIn() {
    const { certificate, refresh } = authFor({});
    if (!certificate || !refresh) throw new Error('certificate');
    return { ...certificate, refresh };
  }

  it('asks for a token with a signed token and nothing else, and again for the next one', async () => {
    const { http, sent } = fakeHttp([token, { ...token, access_token: 'access-2' }]);
    const got = await signIn().signIn(authContext(http), answers);
    if (!got.ok) throw new Error(got.error.message);
    const next = await signIn().refresh(authContext(http), got.value.credentials);
    expect(next).toMatchObject({
      ok: true,
      value: { accessToken: 'access-2', attributes: { username: 'ada@example.test', privateKey: privatePem.trim() } },
    });
    const body = {
      kind: 'form',
      value: {
        grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
        assertion: expect.stringMatching(/^[\w-]+\.[\w-]+\.[\w-]+$/),
      },
    };
    expect(sent.map((request) => [request.url, request.body])).toEqual([
      [`https://${host}/services/oauth2/token`, body],
      [`https://${host}/services/oauth2/token`, body],
    ]);
  });

  it('names the field of a key that cannot be read, and sends nothing', async () => {
    const { http, sent } = fakeHttp([]);
    const got = await signIn().signIn(authContext(http), { ...answers, privateKey: 'secret' });
    expect(got).toMatchObject({ ok: false, error: { code: 'validation_failed', issues: [{ path: 'privateKey' }] } });
    expect(sent).toEqual([]);
  });
});
