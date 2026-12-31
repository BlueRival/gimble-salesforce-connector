// Salesforce leads as unified leads. Written from:
// https://developer.salesforce.com/docs/atlas.en-us.object_reference.meta/object_reference/ (the Object Reference),
// page sforce_api_objects_lead.htm (Name is read only; LastName and Organization are required; Status cannot be empty;
// the conversion fields are read only; a lead has no status; a deleted lead goes to the Recycle Bin and can be
// undeleted)
import type { Lead, LeadUpdate } from '@gimble/core';
import type { FeatureOf, LeadHandler } from '@gimble/core/connector';
import { deletedWindowDays, readOnly, readWrite, unreadable } from './features.js';
import { convertLead } from './lead-convert.js';
import { leadColumns, leadOf, leadSent } from './map/lead.js';
import { editOf, recordHandlers } from './records.js';
import { emailOfPerson, nameMatch, phoneOfPerson, searchBy } from './search.js';

const handlers = recordHandlers<Lead, LeadUpdate>({
  objectType: 'lead',
  sobject: 'Lead',
  mergeColumn: 'MasterRecordId',
  read: leadOf,
  sent: leadSent,
  columns: leadColumns,
  accountColumn: 'ConvertedAccountId',
});

export const leads: LeadHandler = {
  list: handlers.list,
  get: (ctx, id, { fields }) => handlers.get(ctx, id, fields),
  create: handlers.create,
  update: (ctx, id, edit) => handlers.update(ctx, id, editOf(edit)),
  delete: handlers.remove,
  listDeleted: handlers.listDeleted,
  convert: convertLead,
  search: searchBy(handlers.search, { email: emailOfPerson, name: nameMatch, phone: phoneOfPerson }),
};

const required = { ...readWrite, requiredOnCreate: true, clearable: false };

export const leadFeatures: FeatureOf<'lead'> = {
  modifiedSince: 'best_effort',
  searchFields: ['email', 'phone', 'name'],
  searchConsistency: 'immediate',
  customFields: true,
  optimisticConcurrency: true,
  deletion: 'recoverable',
  deletedWindowDays,
  convertRequires: [],
  fields: {
    name: readOnly,
    firstName: readWrite,
    lastName: required,
    title: readWrite,
    ownerId: { ...readWrite, clearable: false },
    organizationName: required,
    website: readWrite,
    source: readWrite,
    leadStatus: { ...readWrite, clearable: false },
    emails: readWrite,
    phones: readWrite,
    addresses: readWrite,
    converted: readOnly,
    convertedAt: unreadable,
    convertedContactId: readOnly,
    convertedOrganizationId: readOnly,
    convertedDealId: readOnly,
    status: readOnly,
  },
};
