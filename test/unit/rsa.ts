import { generateKeyPairSync } from 'node:crypto';

/** A key made for this run, so that no private key is in the repository. */
export const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
export const privatePem = privateKey.export({ type: 'pkcs8', format: 'pem' });
