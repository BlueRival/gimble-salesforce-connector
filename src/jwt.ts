// The signed token of the JWT bearer flow, written from:
// https://help.salesforce.com/s/articleView?id=xcloud.remoteaccess_oauth_jwt_flow.htm&type=5 (RS256; the claims
// iss, aud, sub and exp; the grant type)
// Seen in a test org on 2026-12-30: the My Domain host takes its own address as aud.
import { createPrivateKey, type KeyObject, sign } from 'node:crypto';

/** How long the signed token can be used. Salesforce allows three minutes of difference between clocks on top. */
const lifeSeconds = 180;

const pem = /-----BEGIN ((?:RSA )?PRIVATE KEY)-----([A-Za-z0-9+/=\s]+)-----END \1-----/;

/**
 * Reads an RSA private key in PEM form. A form field of one line loses the line breaks of a key, so they are made
 * again. Undefined when it is not such a key.
 */
export function rsaKey(text: string): KeyObject | undefined {
  const [, label, body] = pem.exec(text) ?? [];
  if (label === undefined || body === undefined) return undefined;
  const lines = body.replaceAll(/\s/g, '').replaceAll(/.{64}/g, '$&\n');
  try {
    const key = createPrivateKey([`-----BEGIN ${label}-----`, lines, `-----END ${label}-----`].join('\n'));
    return key.asymmetricKeyType === 'rsa' ? key : undefined;
  } catch {
    return undefined;
  }
}

export interface Claims {
  readonly clientId: string;
  readonly username: string;
  /** The My Domain host. */
  readonly host: string;
  /** The time in milliseconds. */
  readonly now: number;
}

const part = (value: Readonly<Record<string, string | number>>) =>
  Buffer.from(JSON.stringify(value)).toString('base64url');

export function signedToken(key: KeyObject, { clientId, username, host, now }: Claims): string {
  const exp = Math.floor(now / 1000) + lifeSeconds;
  const text = `${part({ alg: 'RS256' })}.${part({ iss: clientId, sub: username, aud: `https://${host}`, exp })}`;
  return `${text}.${sign('RSA-SHA256', Buffer.from(text), key).toString('base64url')}`;
}
