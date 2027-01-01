# Change log

## 0.1.3 - 2027-01-01

- SECURITY.md says that version 0 is strictly for non-production use, and that all our software is used at your own risk and has no warranty.
- SECURITY.md no longer promises a time for an answer or a fix for version 0.

## 0.1.2 - 2026-12-31

- None. Only the notes for contributors change.

## 0.1.1 - 2026-12-31

- Fixed: a Salesforce person account is a contact only, with its deals and activities linked to that contact, and it can be deleted.

## 0.1.0 - 2026-12-31

- `companies` are now `organizations`, and every name with company in it follows, such as `organizationId`.
- Every organization has the type `company`.
- Needs `@gimble/core` 0.1.

## 0.0.32 - 2026-12-31

- Sign in with a certificate of an app in the customer's own org.

## 0.0.31 - 2026-12-31

- Sign in with the client id and secret of an app in the customer's own org.
- Fixed: `loginHost` refused the My Domain hosts of developer orgs.

## 0.0.30 - 2026-12-30

- Internal: a test and notes on how Salesforce replaces refresh tokens.

## 0.0.29 - 2026-12-30

- The capabilities of tasks, calls and meetings say how many records of each type they link to.

## 0.0.28 - 2026-12-30

- Fixed: with Shared Activities on, tasks, calls and meetings give every contact they are linked to, and a write of links leaves exactly the links it names.

## 0.0.27 - 2026-12-30

- Changed: the license is now the Apache License 2.0, which includes a patent grant. It was MIT. Versions up to 0.0.26 keep the MIT license.

## 0.0.26 - 2026-12-30

- Fixed: a recurring task or call no longer appears one extra time without a date.

## 0.0.25 - 2026-12-30

- Fixed: changing the attendees of a meeting no longer removes its linked contacts, and a contact can be both linked and invited, in orgs with Shared Activities on.

## 0.0.24 - 2026-12-30

- Breaking: `Salesforce` replaces the earlier exports, and needs `@gimble/core` 0.0.208 or later.
- Added: the `limits` option.
- Fixed: the `timeoutMs` option.

## 0.0.23 - 2026-12-29

- README: the section "Status" is gone.

## 0.0.22 - 2026-12-29

- The package now needs `@gimble/core`, the new name of `@gimble/server`. Install `@gimble/core` and change your imports to it.

## 0.0.21 - 2026-12-29

- Notes: enhanced notes are read and written where the org has them, with HTML and several links.
- Notes: in an org with enhanced notes, the fields that only classic notes have are read only.

## 0.0.20 - 2026-12-28

- Deals: `closedAt`, read only.

## 0.0.19 - 2026-12-28

- Companies: the domain can be written. It is kept in the website.

## 0.0.18 - 2026-12-28

- Companies, contacts, leads and deals report their status.

## 0.0.17 - 2026-12-28

- Contacts and leads are found by their exact full name.

## 0.0.16 - 2026-12-28

- Each active record type of the opportunity is a pipeline, with the stages of its sales process.
- A deal reads and writes its pipeline, and converting a lead takes a pipeline.
- The pipeline `default` is archived for a user with a default record type, because Salesforce then gives every deal a record type.

## 0.0.15 - 2026-12-27

- Added: conversion of leads.

## 0.0.14 - 2026-12-27

- Added: an update or a delete with `expectedVersion` returns `conflict` when the record changed since it was read.

## 0.0.13 - 2026-12-27

- Internal: the live test is removed. Every test runs against mocked answers.

## 0.0.12 - 2026-12-27

- Internal: coverage has a floor of 90 percent of each kind, and the number of tests is no longer recorded.

## 0.0.11 - 2026-12-27

- Fixed: a custom rich text field is read and written as plain text, not as HTML.
- Fixed: clearing a custom checkbox unchecks it, where it was refused before.

## 0.0.10 - 2026-12-27

- Added: search of contacts and leads by phone.

## 0.0.9 - 2026-12-27

- Added: attendees of meetings.
- Fixed: a meeting with invited users is no longer listed several times.

## 0.0.8 - 2026-12-27

- Added: recipients of emails, and links from emails to contacts and leads.

## 0.0.7 - 2026-12-27

- Fixed: amounts carry the currency of the org, and may be written with it.

## 0.0.6 - 2026-12-27

- Fixed: records can be read in an org with any number of fields.

## 0.0.5 - 2026-12-27

- Fixed: addresses of any kind can be written, users that cannot own records are not listed, duplicates are named as such, and emails and records with a value outside a picklist can be read.

## 0.0.4 - 2026-12-26

- Internal: the live test keeps its connection for later runs.

## 0.0.3 - 2026-12-26

- Internal: the install test installs exactly what the lock file names.

## 0.0.2 - 2026-12-26

- Fixed: the README gives a command for the live tests that works. `npm run test:live` takes no package name anymore.

## 0.0.1 - 2026-12-24

- Added: the Salesforce connector of gimble. It is not yet tested against a real Salesforce org.
