// Sign-in, token refresh and revoke, written from:
// https://login.salesforce.com/.well-known/openid-configuration (endpoints, S256, client_secret_post)
// https://developer.salesforce.com/docs/platform/mobile-sdk/guide/oauth-web-server-flow.md (the code exchange)
// https://developer.salesforce.com/docs/platform/mobile-sdk/guide/oauth-refresh-token-flow.md (refresh)
// https://developer.salesforce.com/docs/platform/mobile-sdk/guide/oauth-revoking-tokens.md (revoke: token=, at My
// Domain; revoking a refresh token also ends its access tokens)
// https://developer.salesforce.com/docs/atlas.en-us.mobile_sdk.meta/mobile_sdk/oauth_scope_parameter_values.htm
// (a refresh token comes only with the refresh_token scope)
import {
  type AuthContext,
  type BrowserSignIn,
  type ConnectorAuth,
  type Credentials,
  fail,
  type Outcome,
} from '@gimble/core/connector';
import { authorizeUrl, LOGIN_HOST, revokeUrl } from './api.js';
import { classify } from './classify.js';
import type { Options } from './options.js';
import { certificate, clientCredentials, renewOwnApp } from './own-app.js';
import { askToken, credentialsOf, post, signedIn } from './token.js';
import type { Token } from './vendor/auth.js';

/** The scopes asked for: the REST API, and a refresh token, which `api` alone does not give. */
const scopes = 'api refresh_token';

/** How the credentials go on a request: the access token as a bearer token. */
export function apply(credentials: Credentials) {
  const token = credentials.kind === 'oauth' ? credentials.accessToken : credentials.apiKey;
  return { headers: { authorization: `Bearer ${token}` } };
}

async function revoke(ctx: AuthContext, credentials: Credentials): Promise<Outcome<void>> {
  const token =
    credentials.kind === 'oauth' ? (credentials.refreshToken ?? credentials.accessToken) : credentials.apiKey;
  const got = await ctx.http.text(post(revokeUrl(credentials), 'oauth.revoke', { token }), classify);
  return got.ok ? { ok: true, value: undefined } : got;
}

type Ask = (ctx: AuthContext, form: Readonly<Record<string, string>>) => Promise<Outcome<Token>>;

/** The sign-in of a person at the login host, which sends the browser back with `code` and `state`. */
const browserSignIn = (clientId: string, loginHost: string, token: Ask): BrowserSignIn => ({
  fields: [],
  pkce: true,
  authorizationUrl: ({ returnUrl, state, pkceChallenge }) => {
    const pkce = pkceChallenge === undefined ? {} : { code_challenge: pkceChallenge, code_challenge_method: 'S256' };
    const query = { response_type: 'code', client_id: clientId, redirect_uri: returnUrl, state, scope: scopes };
    const value = `${authorizeUrl(loginHost)}?${new URLSearchParams({ ...query, ...pkce }).toString()}`;
    return { ok: true, value };
  },
  exchange: async (ctx, { returnUrl, returned, pkceVerifier }) => {
    const code = returned['code'] ?? '';
    const verifier = pkceVerifier === undefined ? {} : { code_verifier: pkceVerifier };
    const got = await token(ctx, { grant_type: 'authorization_code', code, redirect_uri: returnUrl, ...verifier });
    return got.ok ? signedIn(got.value) : got;
  },
});

/** The sign-in of a person, when the options have the id and secret of an app. */
function withApp({ clientId, clientSecret, loginHost = LOGIN_HOST }: Options) {
  if (clientId === undefined || clientSecret === undefined) return undefined;
  const client = { client_id: clientId, client_secret: clientSecret };
  const token: Ask = (ctx, form) => askToken(ctx, loginHost, { ...form, ...client });
  return { token, oauth: browserSignIn(clientId, loginHost, token) };
}

/** The ways to sign in: an app of the customer always, and the browser when the options have an app. */
export function authFor(options: Options): ConnectorAuth {
  const app = withApp(options);
  return {
    apply,
    revoke,
    clientCredentials,
    certificate,
    ...(app === undefined ? {} : { oauth: app.oauth }),
    refresh: async (ctx, credentials) => {
      const renew = renewOwnApp(credentials);
      if (renew !== undefined) return renew(ctx);
      if (app === undefined || credentials.kind !== 'oauth' || credentials.refreshToken === undefined) {
        return fail('auth_required', 'These credentials cannot be refreshed. Sign in again.');
      }
      const got = await app.token(ctx, { grant_type: 'refresh_token', refresh_token: credentials.refreshToken });
      return got.ok ? { ok: true, value: credentialsOf(got.value) } : got;
    },
  };
}
