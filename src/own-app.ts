// The sign-ins with an app that the customer has in their own org. No person signs in, and Salesforce gives no refresh
// token, so the connector keeps the answers with the credentials and asks for each new token with them. From:
// https://developer.salesforce.com/blogs/2023/03/using-the-client-credentials-flow-for-easier-api-authentication
// Seen in a test org on 2026-12-30: login.salesforce.com refuses client credentials with 400 invalid_grant, "request
// not supported on this domain", so the org's My Domain host is asked for.
import {
  type AuthContext,
  type Credentials,
  type DirectSignIn,
  fail,
  type InputField,
  type Outcome,
} from '@gimble/core/connector';
import { rsaKey, signedToken } from './jwt.js';
import { askToken, credentialsOf, type Form, signedIn } from './token.js';
import type { Token } from './vendor/auth.js';

/** An org's My Domain host, with or without `https://` and a slash at the end. */
const myDomainHost = /^(?:https:\/\/)?([a-z0-9-]+(?:\.[a-z]+)?\.my\.salesforce\.com)\/?$/i;

export const myDomain: InputField = {
  key: 'myDomain',
  label: 'My Domain address',
  help: 'The current My Domain URL from Setup, My Domain, such as example.my.salesforce.com.',
  type: 'text',
  required: true,
};

export const clientId: InputField = {
  key: 'clientId',
  label: 'Consumer key',
  help: "The consumer key from the app's OAuth settings.",
  type: 'text',
  required: true,
};

const clientSecret: InputField = {
  key: 'clientSecret',
  label: 'Consumer secret',
  help: "The consumer secret from the app's OAuth settings.",
  type: 'secret',
  required: true,
};

const username: InputField = {
  key: 'username',
  label: 'Username',
  help: 'The username of the user the link works as.',
  type: 'text',
  required: true,
};

const privateKey: InputField = {
  key: 'privateKey',
  label: 'Private key',
  help: 'The RSA private key of the certificate, in PEM form, without a passphrase.',
  type: 'secret',
  required: true,
};

/** One of the kept answers. Core lets no sign-in start without the required ones. */
const answerTo = ({ key }: InputField, kept: Form) => kept[key] ?? '';

/** Builds the token request from the kept answers. */
type Grant = (ctx: AuthContext, host: string, kept: Form) => Outcome<Form>;

const secretGrant: Grant = (_ctx, _host, kept) => ({
  ok: true,
  value: {
    grant_type: 'client_credentials',
    client_id: answerTo(clientId, kept),
    client_secret: answerTo(clientSecret, kept),
  },
});

const certificateGrant: Grant = (ctx, host, kept) => {
  const key = rsaKey(answerTo(privateKey, kept));
  if (key === undefined) return refuse(privateKey, 'Enter an RSA private key in PEM form, without a passphrase.');
  const who = { clientId: answerTo(clientId, kept), username: answerTo(username, kept) };
  const assertion = signedToken(key, { ...who, host, now: ctx.clock.now() });
  return { ok: true, value: { grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion } };
};

function refuse({ key, label }: InputField, message: string) {
  return fail('validation_failed', `This answer is not valid: ${label}.`, { issues: [{ path: key, message }] });
}

function hostOf(kept: Form): Outcome<string> {
  const host = myDomainHost.exec(answerTo(myDomain, kept))?.[1];
  if (host !== undefined) return { ok: true, value: host.toLowerCase() };
  return refuse(myDomain, 'Enter the address that ends in .my.salesforce.com.');
}

async function ask(ctx: AuthContext, host: string, kept: Form): Promise<Outcome<Token>> {
  const grant = kept[privateKey.key] === undefined ? secretGrant : certificateGrant;
  const form = grant(ctx, host, kept);
  return form.ok ? askToken(ctx, host, form.value) : form;
}

/** `refused` says what to check when the CRM refuses the answers. */
const ownApp = (fields: readonly InputField[], refused: string): DirectSignIn => ({
  fields,
  signIn: async (ctx, values) => {
    const answers = Object.fromEntries(Object.entries(values).map(([key, value]) => [key, value.trim()]));
    const host = hostOf(answers);
    if (!host.ok) return host;
    const kept = { ...answers, [myDomain.key]: host.value };
    const got = await ask(ctx, host.value, kept);
    if (got.ok) return signedIn(got.value, kept);
    return got.error.code === 'auth_required' ? { ...got, error: { ...got.error, message: refused } } : got;
  },
});

/** The consumer key and secret of the customer's app. The app names the user it runs as. */
export const clientCredentials = ownApp(
  [myDomain, clientId, clientSecret],
  'The CRM refused these values. Check them, and that the app allows client credentials and names a user to run as.',
);

/** A private key, whose certificate is in the customer's app. */
export const certificate = ownApp(
  [myDomain, clientId, username, privateKey],
  'The CRM refused these values. Check them, and that the app has the certificate of this key and allows the user.',
);

/** Asks for the next token. Undefined when the credentials are not from an app of the customer. */
export function renewOwnApp(credentials: Credentials) {
  const { instanceUrl: _, ...kept } = credentials.attributes;
  const host = kept[myDomain.key];
  if (host === undefined) return undefined;
  return async (ctx: AuthContext): Promise<Outcome<Credentials>> => {
    const got = await ask(ctx, host, kept);
    return got.ok ? { ok: true, value: credentialsOf(got.value, kept) } : got;
  };
}
