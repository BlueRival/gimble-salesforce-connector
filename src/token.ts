// The token request and what its answer becomes, written from:
// https://developer.salesforce.com/docs/platform/mobile-sdk/guide/oauth-refresh-token-flow.md (the access token lives
// as long as the app's session timeout, so the answer carries no expiry)
// https://developer.salesforce.com/docs/atlas.en-us.chatterapi.meta/chatterapi/quickstart_connecting.htm (the token
// answer, and the identity URL that names the org)
import { type AuthContext, Credentials, fail, type HttpRequest, type Outcome, SignedIn } from '@gimble/core/connector';
import { tokenUrl } from './api.js';
import { classify } from './classify.js';
import { Token } from './vendor/auth.js';

export type Form = Readonly<Record<string, string>>;

/** The org id in an identity URL: https://login.salesforce.com/id/<org id>/<user id>. */
const orgInId = /\/id\/([A-Za-z0-9]{15,18})\/[A-Za-z0-9]{15,18}\/?$/;

export function post(url: string, operation: string, form: Form): HttpRequest {
  return { method: 'POST', url, operation, retrySafe: false, auth: 'none', body: { kind: 'form', value: form } };
}

export async function askToken(ctx: AuthContext, host: string, form: Form): Promise<Outcome<Token>> {
  const got = await ctx.http.json(post(tokenUrl(host), 'oauth.token', form), Token, classify);
  return got.ok ? { ok: true, value: got.value.value } : got;
}

/** `kept` is what the connector needs to ask for the next token. */
export function credentialsOf(token: Token, kept: Form = {}): Credentials {
  const granted = token.scope?.split(' ').filter((scope) => scope !== '');
  return Credentials.parse({
    kind: 'oauth',
    accessToken: token.access_token,
    attributes: { ...kept, instanceUrl: new URL(token.instance_url).origin },
    ...(token.refresh_token === undefined ? {} : { refreshToken: token.refresh_token }),
    ...(granted === undefined ? {} : { scopes: granted }),
  });
}

/** The credentials and the one org they reach, whose id comes from the identity URL. */
export function signedIn(token: Token, kept: Form = {}): Outcome<SignedIn> {
  const org = orgInId.exec(new URL(token.id).pathname)?.[1];
  if (org === undefined) return fail('response_invalid', 'The CRM did not name the org of this sign-in.');
  return {
    ok: true,
    value: SignedIn.parse({ credentials: credentialsOf(token, kept), tenant: { tenantId: org, attributes: {} } }),
  };
}
