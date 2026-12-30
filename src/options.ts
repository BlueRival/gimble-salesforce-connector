import { LimitRule } from '@gimble/core/connector';
import { z } from 'zod';
import { API_VERSION, LOGIN_HOST } from './api.js';

/** The login hosts the connector may call: the shared one, and an org's own My Domain host. */
const loginHost = /^(login\.salesforce\.com|[a-z0-9-]+(\.[a-z]+)?\.my\.salesforce\.com)$/;

/** The settings of the operator, set once for every account. */
export const Options = z
  .strictObject({
    /** The consumer key of the operator's external client app. With the secret, it gives the browser sign-in. */
    clientId: z.string().min(1).exactOptional(),
    /** The consumer secret of the same app. */
    clientSecret: z.string().min(1).exactOptional(),
    /** Where users sign in: `login.salesforce.com` (the default) or an org's My Domain host. */
    loginHost: z
      .string()
      .regex(loginHost, `Use ${LOGIN_HOST} or a My Domain host that ends in .my.salesforce.com.`)
      .exactOptional(),
    defaultVersion: z.enum([API_VERSION]).exactOptional(),
    /** The request limits, in place of the connector's own. For accounts on a plan that allows more. */
    limits: z.array(LimitRule).readonly().exactOptional(),
    /** How long one try of a request may take. The default is 30 seconds. */
    timeoutMs: z.number().int().positive().exactOptional(),
  })
  .refine((options) => (options.clientId === undefined) === (options.clientSecret === undefined), {
    path: ['clientSecret'],
    error: 'Give clientId and clientSecret together, or neither.',
  })
  .readonly();
export type Options = z.infer<typeof Options>;
/** What `new Salesforce()` takes. */
export type SalesforceOptions = z.input<typeof Options>;
