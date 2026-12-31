import { generateKeyPairSync, verify } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { rsaKey, signedToken } from '../../src/jwt.js';
import { privateKey, privatePem, publicKey } from './rsa.js';

const now = Date.parse('2026-01-01T00:00:00Z');
const claims = { clientId: 'client-2', username: 'ada@example.test', host: 'example-co.my.salesforce.com', now };
const Part = z.record(z.string(), z.union([z.string(), z.number()]));
const read = (part = '') => Part.parse(JSON.parse(Buffer.from(part, 'base64url').toString()));

describe('rsaKey', () => {
  it.each([
    ['as it is', privatePem],
    ['on one line', privatePem.replaceAll('\n', '')],
    ['with spaces for line breaks', privatePem.replaceAll('\n', ' ')],
    ['with the line breaks of Windows', privatePem.replaceAll('\n', '\r\n')],
    ['in the older form', privateKey.export({ type: 'pkcs1', format: 'pem' })],
  ])('reads a key %s', (_name, text) => {
    expect(rsaKey(text)?.equals(privateKey)).toBe(true);
  });

  it.each([
    ['no key', 'secret'],
    ['a public key', publicKey.export({ type: 'spki', format: 'pem' })],
    ['a broken key', '-----BEGIN PRIVATE KEY-----AAAA-----END PRIVATE KEY-----'],
    [
      'a key with a passphrase',
      privateKey.export({ type: 'pkcs8', format: 'pem', cipher: 'aes-256-cbc', passphrase: 'p' }),
    ],
    ['a key of another kind', generateKeyPairSync('ed25519').privateKey.export({ type: 'pkcs8', format: 'pem' })],
  ])('does not take %s', (_name, text) => {
    expect(rsaKey(text)).toBeUndefined();
  });
});

describe('signedToken', () => {
  it('names the app, the user and the host, ends after three minutes, and is signed with the key', () => {
    const [head, body, signature = ''] = signedToken(privateKey, claims).split('.');
    expect(read(head)).toEqual({ alg: 'RS256' });
    expect(read(body)).toEqual({
      iss: 'client-2',
      sub: 'ada@example.test',
      aud: 'https://example-co.my.salesforce.com',
      exp: now / 1000 + 180,
    });
    const signed = Buffer.from(`${head}.${body}`);
    expect(verify('RSA-SHA256', signed, publicKey, Buffer.from(signature, 'base64url'))).toBe(true);
  });
});
