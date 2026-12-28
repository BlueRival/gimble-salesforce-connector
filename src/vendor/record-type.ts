// The record types of an object and the stages each one offers, from:
// https://developer.salesforce.com/docs/atlas.en-us.api.meta/api/ (the SOAP API Developer Guide), page
// sforce_api_calls_describesobjects_describesobjectresult.htm (RecordTypeInfo: active, available to the user, the
// default of the user, and the master one, which stands for having no record type)
// https://developer.salesforce.com/docs/atlas.en-us.uiapi.meta/uiapi/ (the User Interface API Developer Guide), page
// ui_api_resources_picklist_values.htm (GET ui-api/object-info/{object}/picklist-values/{recordTypeId}/{field}: the
// values of a picklist for one record type, in order)
import { z } from 'zod';

export const RecordType = z.looseObject({
  recordTypeId: z.string().min(1),
  name: z.string().min(1),
  active: z.boolean(),
  available: z.boolean(),
  defaultRecordTypeMapping: z.boolean(),
  master: z.boolean(),
});
export type RecordType = z.infer<typeof RecordType>;

/** The part of a describe that lists the record types. */
export const RecordTypes = z.looseObject({ recordTypeInfos: z.array(RecordType) });

/** The values a picklist offers for one record type. */
export const PicklistValues = z.looseObject({ values: z.array(z.looseObject({ value: z.string() })) });
