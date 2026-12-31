// Salesforce accounts as unified organizations. Written from:
// https://developer.salesforce.com/docs/atlas.en-us.object_reference.meta/object_reference/ (the Object Reference),
// page sforce_api_objects_account.htm (Name is required; OwnerId always names a user; an account has no status;
// a deleted account goes to the Recycle Bin and can be undeleted)
// https://developer.salesforce.com/docs/atlas.en-us.soql_sosl.meta/soql_sosl/
// sforce_api_calls_soql_select_comparisonoperators.htm (LIKE matches a domain anywhere in the website)
import type { Organization, OrganizationCreate, OrganizationUpdate } from '@gimble/core';
import { type FeatureOf, normalizeDomain, type ObjectHandler } from '@gimble/core/connector';
import { deletedWindowDays, createOnly, readOnly, readWrite, unreadable } from './features.js';
import { accountSent, organizationOf } from './map/organization.js';
import { personFlag } from './map/record.js';
import { hasPersons } from './persons.js';
import { editOf, recordHandlers } from './records.js';
import { type Match, nameMatch, searchBy } from './search.js';
import { soqlContaining } from './soql.js';

const handlers = recordHandlers<Organization, OrganizationUpdate>({
  objectType: 'organization',
  sobject: 'Account',
  mergeColumn: 'MasterRecordId',
  read: organizationOf,
  sent: accountSent,
  // A person account is a contact.
  where: (fields) => (hasPersons(fields) ? `${personFlag} = false` : undefined),
});

function domainMatch(value: string): Match<Organization> {
  const domain = normalizeDomain(value);
  return {
    condition: `Website LIKE ${soqlContaining(domain)}`,
    same: (organization) => organization.domain === domain,
  };
}

export const organizations: ObjectHandler<Organization, OrganizationCreate, OrganizationUpdate> = {
  list: handlers.list,
  get: (ctx, id, { fields }) => handlers.get(ctx, id, fields),
  create: handlers.create,
  update: (ctx, id, edit) => handlers.update(ctx, id, editOf(edit)),
  delete: handlers.remove,
  listDeleted: handlers.listDeleted,
  search: searchBy(handlers.search, { name: nameMatch, domain: domainMatch }),
};

export const organizationFeatures: FeatureOf<'organization'> = {
  types: [{ key: 'company', label: 'Company' }],
  modifiedSince: 'best_effort',
  searchFields: ['domain', 'name'],
  searchConsistency: 'immediate',
  customFields: true,
  optimisticConcurrency: true,
  deletion: 'recoverable',
  deletedWindowDays,
  fields: {
    type: createOnly,
    name: { ...readWrite, requiredOnCreate: true, clearable: false },
    domain: { ...readWrite, writtenThrough: 'website' },
    website: readWrite,
    industry: readWrite,
    description: readWrite,
    employeeCount: readWrite,
    annualRevenue: readWrite,
    emails: unreadable,
    status: readOnly,
    phones: readWrite,
    addresses: readWrite,
    parentOrganizationId: readWrite,
    ownerId: { ...readWrite, clearable: false },
  },
};
