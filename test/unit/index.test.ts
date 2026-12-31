import { describe, expect, it } from 'vitest';
import { Salesforce } from '../../src/index.js';

describe('Salesforce', () => {
  it('takes the request limits and the time limit of the options', () => {
    const limits = [{ kind: 'rate', scope: 'tenant', limit: 190, windowMs: 10_000 }] as const;
    expect(new Salesforce({ clientId: 'client-1', clientSecret: 'secret-1', limits, timeoutMs: 5000 })).toMatchObject({
      limits,
      timeoutMs: 5000,
    });
  });

  it('has its own request limits and leaves the time limit to the core when the options name none', () => {
    const connector = new Salesforce({ clientId: 'client-1', clientSecret: 'secret-1' });
    expect(connector.limits.length).toBeGreaterThan(0);
    expect(connector.timeoutMs).toBeUndefined();
  });

  it('refuses an app with a client id and no secret', () => {
    expect(() => new Salesforce({ clientId: 'client-1' })).toThrow('together, or neither');
  });

  it('uses the version the options name', () => {
    expect(
      new Salesforce({ clientId: 'client-1', clientSecret: 'secret-1', defaultVersion: 'v67.0' }).defaultVersion,
    ).toBe('v67.0');
  });
});
