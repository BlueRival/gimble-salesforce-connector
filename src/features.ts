// The capabilities the objects of this connector declare. Written from:
// https://developer.salesforce.com/docs/atlas.en-us.api_rest.meta/api_rest/resources_getdeleted.htm (the delete log
// goes back 15 days at most)
import type { CrmError } from '@gimble/core';

/** How many days back deleted records are listed. */
export const deletedWindowDays = 15;

export const readWrite = { readable: true, writable: 'always', requiredOnCreate: false, clearable: true } as const;
export const readOnly = { readable: true, writable: 'never', requiredOnCreate: false, clearable: false } as const;
/** Given when the record is made, and never changed after. */
export const createOnly = { ...readOnly, writable: 'create_only' } as const;
export const unreadable = { ...readOnly, readable: false } as const;

/** Whether the user may not see an object. Its features are then those that every org has. */
export const isHidden = ({ code }: Pick<CrmError, 'code'>) => code === 'not_found' || code === 'permission_denied';
