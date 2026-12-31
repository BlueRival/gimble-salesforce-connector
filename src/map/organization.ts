// How Salesforce accounts become unified organizations and back, written from:
// https://developer.salesforce.com/docs/atlas.en-us.object_reference.meta/object_reference/ (the Object Reference),
// page sforce_api_objects_account.htm (Name, Website, Industry, Description, NumberOfEmployees, AnnualRevenue,
// ParentId, OwnerId, Phone, Fax; BillingStreet and ShippingStreet are text areas, and the other parts of the two
// addresses are fields of their own)
// https://developer.salesforce.com/docs/atlas.en-us.object_reference.meta/object_reference/system_fields.htm
// (CreatedDate, SystemModstamp)
import { Organization, type OrganizationUpdate, Decimal, type JsonObject } from '@gimble/core';
import { domainToWebsite, normalizeDomain, type Outcome } from '@gimble/core/connector';
import type { SObject } from '../vendor/sobject.js';
import { accountPoints, accountUnified } from './account.js';
import {
  clearedSent,
  currencyOf,
  currencySent,
  customSent,
  entry,
  joinParts,
  numberAt,
  type Part,
  readCustom,
  text,
  type View,
} from './record.js';
import { addressesOf, addressesSent, phonesOf, phonesSent } from './points.js';
import { instantOf } from './time.js';

/** The unified fields that are one text field each, with the field. */
const textFields = {
  name: 'Name',
  website: 'Website',
  industry: 'Industry',
  description: 'Description',
  parentOrganizationId: 'ParentId',
  ownerId: 'OwnerId',
} as const;

function detailsOf(record: SObject, view: View) {
  const website = text(record, 'Website');
  const employees = numberAt(record, 'NumberOfEmployees');
  const revenue = Decimal.safeParse(String(numberAt(record, 'AnnualRevenue')));
  const currency = currencyOf(record, view.settings);
  return {
    ...Object.fromEntries(
      Object.entries(textFields).flatMap(([field, key]) => {
        const value = text(record, key);
        return value === undefined ? [] : [[field, value] as const];
      }),
    ),
    ...entry('domain', website === undefined ? undefined : normalizeDomain(website)),
    ...entry(
      'employeeCount',
      employees !== undefined && Number.isInteger(employees) && employees >= 0 ? employees : undefined,
    ),
    ...entry('annualRevenue', revenue.success ? { amount: revenue.data, ...entry('currency', currency) } : undefined),
  };
}

/** The unified organization of an account. Accounts have no status, so every one is active. */
export function organizationOf(record: SObject, view: View): Organization {
  return Organization.parse({
    type: 'company',
    id: record.Id,
    ...entry('createdAt', instantOf(text(record, 'CreatedDate'))),
    ...entry('updatedAt', instantOf(text(record, 'SystemModstamp'))),
    customFields: readCustom(record, view),
    name: text(record, 'Name') ?? record.Id,
    ...detailsOf(record, view),
    emails: [],
    phones: phonesOf(record, accountPoints.phones),
    addresses: addressesOf(record, accountPoints.addresses),
    status: 'active',
  });
}

function detailsSent(changes: OrganizationUpdate): Part {
  const { annualRevenue, employeeCount } = changes;
  const texts = Object.entries(textFields).flatMap(([field, key]) => {
    const value = Object.entries(changes).find(([name]) => name === field)?.[1];
    return typeof value === 'string' ? [[key, value] as const] : [];
  });
  const value = {
    ...Object.fromEntries(texts),
    ...entry('NumberOfEmployees', employeeCount),
    ...entry('AnnualRevenue', annualRevenue === undefined ? undefined : Number(annualRevenue.amount)),
  };
  return { ok: true, value };
}

/** The account fields to send for a create or an update of an organization. The fields to clear are emptied first. */
export function accountSent(
  given: OrganizationUpdate,
  view: View,
  emptied: readonly string[] = [],
): Outcome<JsonObject> {
  const written = domainToWebsite({ changes: given, clear: emptied });
  if (!written.ok) return written;
  const { changes, clear } = written.value;
  return joinParts([
    { ok: true, value: clearedSent(accountUnified, clear, view) },
    detailsSent(changes),
    phonesSent(changes.phones, accountPoints, view),
    addressesSent(changes.addresses, accountPoints, view),
    customSent(changes.customFields, view),
    currencySent(view, [['annualRevenue', changes.annualRevenue?.currency]], changes.customFields),
  ]);
}
