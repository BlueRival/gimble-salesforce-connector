import { type ConnectorVersion, type CrmConnector, UsageError } from '@gimble/core/connector';
import { narrowActivities } from './activity.js';
import { API_VERSION } from './api.js';
import { authFor } from './auth.js';
import { organizations, organizationFeatures } from './organization.js';
import { contactFeatures, contacts } from './contact.js';
import { dealFeatures, deals } from './deal.js';
import { taskFeatures, tasks } from './task.js';
import { callFeatures, calls } from './call.js';
import { meetingFeatures, meetings } from './meeting.js';
import { narrowNotes, noteFeatures, notes } from './note.js';
import { emailFeatures, emails } from './email.js';
import { fields } from './fields.js';
import { leadFeatures, leads } from './lead.js';
import { type SalesforceOptions, Options } from './options.js';
import { pipelineFeatures, pipelines } from './pipeline.js';
import { allowedHosts, displayName, limits } from './profile.js';
import { userFeatures, users } from './user.js';

export type { SalesforceOptions } from './options.js';

const version: ConnectorVersion = {
  features: {
    user: userFeatures,
    organization: organizationFeatures,
    contact: contactFeatures,
    lead: leadFeatures,
    deal: dealFeatures,
    task: taskFeatures,
    call: callFeatures,
    meeting: meetingFeatures,
    note: noteFeatures,
    email: emailFeatures,
    pipeline: pipelineFeatures,
  },
  objects: {
    user: users,
    organization: organizations,
    contact: contacts,
    lead: leads,
    deal: deals,
    pipeline: pipelines,
    task: tasks,
    call: calls,
    meeting: meetings,
    note: notes,
    email: emails,
  },
  fields,
  narrow: async (ctx, features) => {
    const narrowed = await narrowActivities(ctx, features);
    return narrowed.ok ? narrowNotes(ctx, narrowed.value) : narrowed;
  },
};

function checked(given: SalesforceOptions): Options {
  const parsed = Options.safeParse(given);
  if (parsed.success) return parsed.data;
  const problems = parsed.error.issues.map(({ path, message }) => `${path.join('.') || 'options'}: ${message}`);
  throw new UsageError(`The connector options are not valid. ${problems.join(' ')}`);
}

/** The Salesforce connector, for `connectors` of `createCore`. Options that are wrong throw a `UsageError`. */
export class Salesforce implements CrmConnector {
  readonly name = 'salesforce';
  readonly displayName = displayName;
  readonly allowedHosts = allowedHosts;
  readonly versions = { [API_VERSION]: version };
  readonly defaultVersion: string;
  readonly auth: CrmConnector['auth'];
  readonly limits: CrmConnector['limits'];
  readonly timeoutMs: number | undefined;

  constructor(options: SalesforceOptions = {}) {
    const given = checked(options);
    this.auth = authFor(given);
    this.defaultVersion = given.defaultVersion ?? API_VERSION;
    this.limits = given.limits ?? limits;
    this.timeoutMs = given.timeoutMs;
  }
}
