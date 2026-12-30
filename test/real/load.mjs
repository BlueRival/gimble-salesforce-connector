import { createCore } from '@gimble/core';
import { Salesforce } from '@gimble/salesforce';

if (new Salesforce({ clientId: 'client-1', clientSecret: 'secret-1' }).name !== 'salesforce')
  throw new Error('The connector has no name.');
if (typeof createCore !== 'function') throw new Error('The core has no createCore function.');
console.log('Loaded with import.');
