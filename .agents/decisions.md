# Decisions about Salesforce

What this connector does where Salesforce leaves a choice, and what is not settled yet. "The contract", "the spec" and section
numbers without a file name mean the documents in https://github.com/BlueRival/gimble/tree/main/.agents.

- Notes: `vendors/salesforce.md`.
- API: REST API, version pinned in one constant (`v67.0` at the time of writing); changing it is a reviewed change.
  Lead conversion is the one call outside REST (see Objects).
- Sign-in: `oauth` only. Salesforce sends `state` back to the return address (seen in a sign-in on 2026-12-27). OAuth 2.0 authorization code with PKCE (S256) through an external client app; connected apps can no longer
  be created. One org per sign-in. The org id is `tenant.tenantId`. The org's My Domain URL from the token
  response is stored in `credentials.attributes.instanceUrl`, and every call goes to it. `apiBase` is
  `<instanceUrl>/services/data/<version>`. Revoke endpoint exists. Whether a refresh gives a new refresh token is not known.
- Environments: the option `loginHost`, default `login.salesforce.com`; sandboxes use the sandbox login host
  (unsettled, below).
- allowedHosts: `login.salesforce.com`, the sandbox login host once settled, `*.my.salesforce.com`.
- Objects:
  - user: `User`, read only. Lists and searches leave out the user types `AutomatedProcess`, `CloudIntegrationUser` and
    `CsnOnly`. Seen in an org: a `CsnOnly` user can own nothing (`OP_WITH_INVALID_USER_TYPE_EXCEPTION`), and the other two
    can own accounts, deals, leads and tasks but no meetings (`INSUFFICIENT_ACCESS_ON_CROSS_REFERENCE_ENTITY`).
  - organization: `type` is always `company`, the one kind this connector gives. `Account`. A person account (one person kept as an account and a
    contact in one, `IsPersonAccount`) is a contact, never an organization: see person accounts below. Every field describe gives
    that has no unified home is in `customFields`, standard fields included. `Phone` is the one work number and
    `Fax` the one fax number; `Billing...` and `Shipping...` fields are the one billing and one shipping address. An
    address of any other kind goes to the first free place, on contacts and leads too. A write with a phone of another
    kind, two of one kind, or more addresses than places is `validation_failed`. `status` is
    always `active`: nothing deactivates an account, a contact, a lead or a deal, and a deleted one is not listed. `domain` is read from `Website` and written to it by core's `domainToWebsite`. Records are read with a SOQL query, a get by `WHERE Id = '<id>'`,
    so a get reads the same columns as a list, relationship fields included. A create or update is read back the same
    way, since the vendor answers with the id only.
  - contact: `Contact`. `organizationId` from `AccountId`, the primary account only. `name` is `Name`, read only;
    `LastName` is required on create. One email (`Email`, kind `other`); `Phone` is `work` and primary,
    `MobilePhone` `mobile`, `HomePhone` `home`, `OtherPhone` `other`, `Fax` `fax`; `Mailing...` and `Other...` fields
    are the one mailing and one other address. A written list sets every field of its kind and empties the kinds it
    leaves out; what does not fit is `validation_failed`, as for organizations. `birthday` from `Birthdate`. Fields with no
    unified home are in `customFields`, standard ones included; `status` is always `active`; reads and read-backs are
    SOQL queries, as for organizations.
  - person accounts, only in an org whose `Account` and `Contact` have `IsPersonAccount`: given as contacts, without
    an `organizationId`, since their account is the person again. Queries of organizations ask for
    `IsPersonAccount = false`. A link of a deal, activity, note, email or converted lead to the account of a person is
    given as a link to `PersonContactId`, found with one more query for the page, and only when a record names an
    account. A deal whose account is a person has that contact in `contactIds`; writing `contactIds` without it empties
    `AccountId`. Salesforce keeps one account on a deal, so giving the deal an organization takes such a person off it.
    A delete of the contact is refused by Salesforce (`INVALID_PERSON_ACCOUNT_OPERATION`), so the account is deleted,
    with the version checked on the contact. Gimble creates no person accounts: a new contact is an ordinary one. All
    seen in an org on 2026-12-30.
  - lead: `Lead`. The query also reads `Owner.Type`: when it is not `User`, `ownerId` is absent and the owner id is
    in `customFields.owner_queue`, a read-only `text` field that Gimble adds to the lead's definitions (the key HubSpot
    uses). `name` is `Name`, read only; `lastName` (`LastName`) and `organizationName` (`Company`) are required on create
    and cannot be cleared, nor can `leadStatus` (`Status`) or `ownerId`. `website` from `Website`, `source` from
    `LeadSource`. One email (`Email`, kind `other`); `Phone` is `work` and primary, `MobilePhone` `mobile`, `Fax`
    `fax`; the address fields with no prefix (`Street`, `City`, ...) are the one address, kind `other`. `converted`
    from `IsConverted`; `convertedOrganizationId`, `convertedContactId` and `convertedDealId` from `ConvertedAccountId`,
    `ConvertedContactId` and `ConvertedOpportunityId`, all read only. `convertedAt` is not readable: `ConvertedDate`
    is a date, not an instant, and stays in `customFields`. `status` is always `active`.
  - deal: `Opportunity`. `contactIds` from `OpportunityContactRole`, read in the same query by the subquery `(SELECT
ContactId, IsPrimary FROM OpportunityContactRoles)`, the primary contact first; the order of the other contacts is
    the CRM's. The opportunity's `ContactId` (read only, the primary contact) is not mapped to `contactIds`, so it is a
    custom field value, like the other standard fields with no unified field. Writing `contactIds` makes the deal's
    contact roles match the list, the first one primary, in one `POST composite` call with `allOrNone: true` and
    `collateSubrequests: false`, so a write that fails rolls back whole and never stops halfway: there is no `partial`.
    A create sends the opportunity, then one `composite/sobjects` create of the roles, which name the new opportunity by
    the reference `@{record.id}`. An update first reads the deal's roles (`Id`, `ContactId`, `IsPrimary`), then sends
    the opportunity's `PATCH`, a `composite/sobjects` delete of the roles whose contact left the list, a
    `composite/sobjects` update of `IsPrimary` on kept roles whose flag changes (the old primary first), and a
    `composite/sobjects` create of the new roles, each only when it has rows. A kept role keeps its `Role`. Clearing
    `contactIds` deletes every role. A write that would create or delete more than 200 roles at once (the limit of one
    `composite/sobjects` call) is `validation_failed` before any call. The composite call answers 200 even when it
    fails: `classify` finds the subrequest whose error is not `PROCESSING_HALTED` or
    `ALL_OR_NONE_OPERATION_ROLLED_BACK`, and classifies it by its status and code as any other answer. A write with no
    `contactIds` sends the opportunity alone, as before. `outcome` from the opportunity's `IsClosed` and `IsWon`, which
    follow its stage. `stageId` is `StageName`, `name` `Name`, `closeDate` `CloseDate` (both required on create and not
    clearable), `amount` `Amount`, `probability` `Probability` (not clearable: an emptied one becomes that of the stage), `organizationId` `AccountId`, `ownerId` `OwnerId`, `source`
    `LeadSource`. `pipelineId` is `RecordTypeId`, and `default` when that is empty; it is not sent to an org that has no such
    field. A create with no stage reads the pipelines and starts the deal in the first open stage of the one given or of
    the default one; with none open it is `validation_failed`. `amount` is read only when the
    opportunity has line items (the vendor ignores writes to it then): an update that changes or clears it first reads
    `HasOpportunityLineItem`, and a write returns `validation_failed`. `lostReason` is not readable:
    there is no standard field for it. `closedAt` (settled 2026-12-28 on an org) is `LastStageChangeDate` of a closed deal, which
    is also the moment a won deal became lost. That field is empty until the first change of stage, so a deal created
    closed gives the time of the first row of its `OpportunityHistories`, when that row has the stage the deal has. When it has another
    stage, the change is older than the field and `closedAt` is absent. `CloseDate` is a date people edit. `status` is always `active`.
  - pipeline: one per active record type of the opportunity, from `recordTypeInfos` of its describe, because a sales
    process belongs to a record type and a deal holds its record type, not its process. Its stages are the values of
    `ui-api/object-info/Opportunity/picklist-values/<record type id>/StageName`, one call per record type, joined with the
    active `OpportunityStage` rows for the outcome and the probability. One more, `default`, named "Opportunity stages",
    has every active stage in `SortOrder` and holds the deals without a record type (more than one page of stages is
    `unsupported`). A record type with `available` false is archived, and so is `default` when the user has a default
    record type: a write that puts a deal in it is `validation_failed`, and one for a deal that is in it leaves it there. A stage's id is its `ApiName`, the value an
    opportunity's `StageName` holds; its name is `MasterLabel`; its probability is `DefaultProbability`.
  - task: `Task` rows matching `(TaskSubtype = null OR TaskSubtype != 'Call') AND IsRecurrence = false`, with the null branch written out
    because the SOQL reference does not say whether `!=` matches null. Every query, read-back, update and delete is
    limited to those rows: an update or a delete first runs `SELECT Id FROM Task WHERE Id = ... AND <filter>`, and
    no row is `not_found`. `subject` is `Subject`, `body` `Description`, `due` `ActivityDate` (`dueKinds: ['date']`;
    an instant is `validation_failed`), `taskStatus` `Status`, `priority` `Priority` (`High`, `Normal`, `Low`; any
    other value is left out), `completedAt` `CompletedDateTime` (read only). `ownerId` is `OwnerId`, read only when
    `Owner.Type` is `User`. Links: `WhoId` is a contact or a lead and `WhatId` an organization or a deal, chosen by
    `Who.Type` and `What.Type`; links to other objects are left out on read, and a write with more than one of each
    is `validation_failed`. A write of links sends both fields, null for the one left out. `done` is `IsClosed`,
    which the vendor sets from the status and which no one can write, so the features declare `done` written
    through `taskStatus` (connector contract section 2). A write that gives `done` reads the `TaskStatus` rows
    (`ApiName`, `IsClosed`, `IsDefault`, in `SortOrder`) and sends the given `taskStatus` when it agrees with `done`,
    or else the default status that agrees, or the first one when the default does not; a `taskStatus` that
    disagrees with `done` is `validation_failed`, and an account with no fitting status is too.
    Unsettled: links to `What` objects other than accounts and opportunities.
  - Shared Activities (task, call and meeting), seen in an org on 2026-12-30: describe lists `WhoCount` only when it is
    on, and never lists `TaskWhoIds` or `EventWhoIds`, though a query and a write take them. With it on, the links are
    every id of that column (several are always contacts), and a write of links sends the column with `WhoId`: a `WhoId`
    alone answers 204 and changes nothing when there are several contacts. A lead goes in `WhoId` with the column empty.
    A lead is refused while contacts are linked, also in the change that takes them off (400
    `FIELD_INTEGRITY_EXCEPTION`), so an update that links a lead first empties the links and then sets the lead, in one
    composite call. The version is checked by the first of the two. An activity takes 50 contacts and refuses 51.
    `maxLinks` of the three objects says 50 contacts where the tasks of the org have `WhoCount`, and 1 elsewhere; a lead,
    an organization and a deal are always one each.
  - call: `Task` rows matching `TaskSubtype = 'Call' AND IsRecurrence = false`, limited as for tasks. `subject` is `Subject`, `body`
    `Description`, `ownerId` `OwnerId` (as for tasks), `at` `ActivityDate` as midnight UTC (`timePrecision: 'day'`;
    a call with no `ActivityDate` reads the UTC day of `CreatedDate`), `direction` `CallType` (`Inbound`,
    `Outbound`; `Internal` is left out), `durationSeconds` `CallDurationInSeconds`, `outcome` `CallDisposition` (free
    text of 255 characters). Links as for tasks. `phone` and `bodyHtml` are not declared. A create sends
    `TaskSubtype: 'Call'`, which cannot be updated, and a closed `Status`, the default closed `TaskStatus` row or the
    first closed one, because a logged call has happened; an account with no closed status is `rejected`. `Status`,
    `Priority`, `IsClosed` and `CompletedDateTime` are custom fields of a call. Unsettled: whether a call
    logged in the vendor's interface sets `ActivityDate`.
  - meeting: `Event`. `subject` is `Subject`, `body` `Description`, `location` `Location`, `ownerId` `OwnerId` (as
    for tasks), links as for tasks. A meeting that is not all day reads `startAt` from `StartDateTime` (else
    `ActivityDateTime`) and `endAt` from `EndDateTime` (else the start plus `DurationInMinutes`). An all-day meeting
    (`IsAllDayEvent`) reads `startAt` as midnight UTC of `ActivityDate` and `endAt` as midnight UTC of the day after
    `EndDate` (else one day after the start). A write that changes `startAt`, `endAt` or `allDay` first reads the
    meeting, fills in what the change leaves out (an end not given keeps the meeting's length), and sends the whole
    timing: `IsAllDayEvent`, then `StartDateTime` and `EndDateTime`, or for an all-day meeting `ActivityDate` and
    `DurationInMinutes` of 1440 a day. An all-day start that is not midnight UTC, or an end that is not whole days
    after it, is `validation_failed`. `bodyHtml` is not declared.
    Every query has `IsChild = false`: a user who is invited gets an event of their own, which is the same meeting again.
    `attendees` are the `EventRelation` rows, read by a subquery: `RelationId` with `Relation.Type` (contact, lead or
    user; a calendar is left out), `Relation.Name`, and `Status`, where `New` is `none`, `Maybe` is `tentative` and an
    `Uninvited` row is left out. The email address is not read, because the subquery gives none. A write makes the rows
    match the list in one composite call with `allOrNone`, as for the contact roles of a deal. An answer that is not given
    stays. An update cannot set `New` again, so such a person is removed and invited again. The vendor sets every answer
    to `New` when the time changes, so a write of both sends the answers again. An attendee with no record is
    `validation_failed`, and the vendor refuses the owner. Without Shared Activities there is no `IsInvitee` or
    `IsParent` column, and every row is an invitee. With it, seen in an org on 2026-12-30, the contacts the meeting is
    linked to are rows too (`IsParent` true, `IsInvitee` false, no `Status`), and a person has one row: a second is
    refused with `DUPLICATE_VALUE`, and deleting the row of a linked contact takes the link away. So a linked contact is
    invited, or no longer invited, by a change of `IsInvitee`, which may name any status, `New` included. The rows are
    read with `FIELDS(STANDARD)`, which gives the two columns where they exist. A write of `WhoId` makes or takes away
    rows, so it goes last in the composite call when a write also names attendees. Seen in the same org: an
    event with an invitee has `IsGroupEvent` true. A series made with `Recurrence2PatternText` becomes one `Event` row
    for each day within about a second, so each day is a meeting of its own, and deleting the first leaves the others.
  - note: `Note`, and `ContentNote` in an org that has enhanced notes (below). In `Note`, `subject` is `Title`, which the vendor requires, `body` is
    `Body`, `ownerId` is `OwnerId` (always a user). `ParentId` is the one link: an account is an organization, and a contact,
    lead or opportunity is itself (`Parent.Type` says which; any other parent is left out). The vendor sets `ParentId`
    only on create, so `links` is `create_only` and a note is created with exactly one link. `IsPrivate` is in
    `customFields`. `bodyHtml` is not declared. Deletion is recoverable.
  - enhanced note: `ContentNote`, a document whose id starts with `069` (a classic note: `002`). An org turns it on, and
    keeps its classic notes, which still can be made, changed and deleted. So one unified object covers both: the id says
    which kind a note is, a list gives the classic notes and then the enhanced ones, and a new note is an enhanced one.
    The connector describes `ContentNote` beside `Note` (404 without enhanced notes) and then lists the field `Content`
    among those of notes; `narrow` reads that and takes the HTML, the change of links and the second link away from an
    org without it. In an org with it, moving a classic note to another record is `validation_failed`, and the fields only
    classic notes have are read only. `subject` is `Title`, `bodyHtml` is `Content`, read only as in the other
    connectors, and `body` is its text; a write of `body` is sent as HTML. `links` are the `ContentDocumentLink` rows
    without the one of the owner, made with `ShareType` `V`.
  - email: `EmailMessage`, which the vendor offers only in orgs with Email-to-Case or Enhanced Email. Drafts (`Status`
    `5`) are left out. `subject` is `Subject`, `body` is `TextBody`, `bodyHtml` is `HtmlBody`, `from` is `FromAddress`,
    `at` is `MessageDate` (`CreatedDate` when a row has none). `direction` is `Incoming`: true is `inbound`, false is
    `outbound`. The vendor lets an update of a sent email change only `IsExternallyVisible` and custom fields, so every
    unified field is `create_only` and not clearable, and an update sends `customFields` only (core lists it when the
    org has a custom field that can be written). A new email is created with `Status` `3` (Sent), the one status the
    vendor allows outside a case. There is no owner: `ownerId` is not readable. `RelatedToId` is at most one link: an
    account is an organization, an opportunity is a deal (`RelatedTo.Type` says which; any other record is left out). `to` and
    `cc` are `ToAddress` and `CcAddress`, which the vendor keeps separated by `; ` whatever separator it is sent. The
    contacts and leads an email involves are its `EmailMessageRelation` rows, of any `RelationType`, each person once,
    read by a subquery. A new email with such links is one composite call with `allOrNone`: the email, then a relation of
    the type `OtherAddress` for each person, at most 200. The vendor does not turn an address into a relation by itself,
    and refuses a contact without an address in `ToIds`, so `ToIds` is not used. Seen in an org on 2026-12-27. `listDeleted` works as for the other objects. Deletion
    is recoverable.
  - Lead conversion: only the SOAP API has it (`convertLead`; the org's REST actions have none). The access token goes in
    the `SessionHeader`, because the bearer header alone answers `INVALID_SESSION_ID`, so the body is of the kind
    `signed`, which core writes again after a refresh. The elements are sent in the order of the vendor's schema. Seen in
    an org on 2026-12-27: a refused conversion answers 200 with `success` false and a `statusCode`
    (`CANNOT_UPDATE_CONVERTED_LEAD`, `DUPLICATES_DETECTED`, `INVALID_ID_FIELD`, `REQUIRED_FIELD_MISSING`,
    `INVALID_STATUS`); a missing lead gives `UNKNOWN_EXCEPTION`, so the lead is read first; a refused call answers 500
    with a fault. The answer is read by the names of a few elements, without an XML parser: text in it has its `<`
    escaped. Lead, stage and converted status are checked before the call, because a conversion cannot be undone.
- Sync: SOQL filtered on `SystemModstamp` at whole seconds (`modifiedSince: best_effort`: the vendor documents that
  `SystemModstamp` does not capture every field change). Lists page with `nextRecordsUrl`, 2,000 rows
  at most per page.
- Deletes: the deleted endpoint per object, 15 days back at most (`deletedWindowDays: 15`; shorter when the recycle bin
  is emptied: a README note says so). `mergedInto` from `MasterRecordId`, read through `queryAll` for the deleted ids.
  The endpoint has no pages and no order, so each page reads it whole from `since` to the start of the next minute (it
  ignores seconds), sorts by deletion time and id, and gives 200; the cursor names the last deletion given. An
  `earliestDateAvailable` after `since` is `validation_failed` on `since`. For an object that holds several kinds of
  record (tasks and calls, emails and drafts), a `queryAll` with the kind's condition keeps the rows of the kind; a row
  the recycle bin no longer holds is kept.
- Search: email by SOQL equality (`immediate`); phone by SOQL `LIKE` with `%` around and between the
  digits, on every phone field the org has, then filtered exactly by core's normalizer (`immediate`). A number is kept as
  it was typed, and in an org on 2026-12-27 `LIKE` found `+1 201-555-0143`, `(201) 555-0144`, `2015550145` and
  `201.555.0146` at once, while SOSL in phone fields found none of them minutes after they were created. Such a `LIKE`
  uses no index, so it reads every contact or lead of the org; organization domain by SOQL `LIKE` on `Website`, with the
  normalized domain anywhere in it and `%` and `_` escaped, filtered by the domain normalizer; names by SOQL equality,
  filtered by the name normalizer, because SOQL compares text without case. `Name` of a contact and a lead is made of the
  name parts, and an org's describe gives it as `filterable` (seen on 2026-12-28). Built so far: organizations by name and
  domain, contacts and leads by email, phone and name, users by email, deals by name, all `immediate`.
- Concurrency: `optimisticConcurrency: true` for every record but an email, whose fields nobody can change. The version
  is `LastModifiedDate`, sent as `If-Unmodified-Since`, which counts whole seconds. Seen in an org on 2026-12-27, on
  accounts, contacts, leads, opportunities, tasks, events and notes: an update with an older time answers 412, alone and
  in a composite call; a time in the future answers 400 `BAD_HEADER`; a `DELETE` with the header answers 500. So a delete
  with a version is one composite call, all or none: a `PATCH` of nothing with the header, then the `DELETE`. ETags are
  not used: they work on accounts only, and come only with a read of one record.
- Custom fields: describe per object. The key is the field's API name (custom names end in `__c`). Picklist values
  come from describe and become `FieldOption`s.
- Money: `currency` fields with `CurrencyIsoCode` when the org has multi-currency; otherwise the org's currency from
  `TenantSettings.defaultCurrency`. A write whose amounts name a currency sends it as `CurrencyIsoCode` when describe
  lists that field: Salesforce converts the record's other amounts and takes the amounts of the same call in the new
  currency (Object Reference, Field Types, Currency). The amounts of one write must name one currency. Without
  `CurrencyIsoCode`, only `defaultCurrency` can be named. It is `features.defaultCurrencyIsoCode` of `GET
connect/organization`, because no object of an org with one currency holds it (seen in an org); a user or an org that
  may not read that address has no `defaultCurrency`.
- Limits: `daily_quota` per tenant from the edition (15,000 for Developer Edition; production orgs vary by licenses, so
  the option `limits` replaces it); `concurrency` per tenant 25 (5 on Developer Edition), which the vendor counts only for requests
  over 20 seconds, so it is a safe upper bound. Quota readings from the limit info response header. `crm.limits()`
  may also read the limits resource.
- Errors: a JSON array of `{ errorCode, message, fields }`. `REQUEST_LIMIT_EXCEEDED` (403) is `quota_exhausted`.
  `API_DISABLED_FOR_ORG` is `plan_restricted`.
- Settled from the docs: the access token lasts the app's session timeout and the token response gives no lifetime;
  the id URL holds the org id then the user id; revoke takes `token`, and a refresh token revokes its access tokens.
- Seen in a Developer Edition org on 2026-12-27 (`v67.0`):
  - `StageName` and a task's `Status` hold the `ApiName`. An opportunity with no contact roles gives `null` for the
    subquery.
  - A percent field is described with its scale, and `Probability` has a scale of 0: 33.333 is kept as 33.
  - A task made with no subtype gets `TaskSubtype` `Task`, and `!= 'Call'` finds it. The call fields are there without
    Salesforce CRM Call Center.
  - `ActivityDate`, `ActivityDateTime`, `EndDate` and `DurationInMinutes` follow `StartDateTime` and `EndDateTime`. An
    all-day meeting starts at midnight UTC, and its `EndDate` is its last day.
  - An equal contact is refused with 400 `DUPLICATES_DETECTED` by the duplicate rules every new org has active. It is reported as
    `duplicate`, and so is `DUPLICATE_VALUE`, the code of a unique field.
  - The list of deleted records takes an end time inside the coming minute.
  - A task's `Status` has the same `ApiName` as label. `TaskWhoIds` is no column unless Shared Activities is on.
  - A recurring task is one row for the series, with no `ActivityDate`, and one dated task for each occurrence, and
    so is a recurring call. The row of the series (`IsRecurrence` true) is left out. A call
    made without a date has no `ActivityDate`.
  - An all-day meeting of two days has 2,880 minutes. An answer of an invitee cannot be changed back to `New`.
  - A checkbox is never empty: `null` is refused, so a cleared one is sent as `false`.
  - A rich text field is a `textarea` with `htmlFormatted` true. Its HTML goes to core as it is, marked with `html`.
  - `ContentNote` is there only when the org has enhanced notes turned on (404 otherwise); `Note` was there in both.
  - Enhanced notes, seen on 2026-12-28: a query gives an address in place of `Content`; `ui-api/records/batch` gives the
    text of up to 200 notes as base64, with a 404 result for one that is gone, and its `hasErrors` can be true when
    none failed. A plain text loses its line breaks, so it is sent as HTML. Salesforce removes scripts from the HTML. An
    empty `Content` is refused, `<p></p>` empties the note. A change of `Content` without `Title` makes the title the
    word `null`, so the title always goes with it. A new `OwnerId` is ignored on `ContentNote` and taken on its
    `ContentDocument`. `If-Unmodified-Since` is ignored on `ContentNote` too, and a `PATCH` of nothing on its
    `ContentDocument` heeds it, so every write with a version has that before it in one composite call.
  - A `DELETE` of `sobjects/ContentNote` with the id of a file that is no note deletes that file. So the connector reads
    the id from `ContentNote` first.
  - `ContentNote` and `ContentDocument` have no delete log. `queryAll` gives the deleted notes the Recycle Bin holds, with
    the time of the deletion in `LastModifiedDate`. Changing the links of a note changes no time of it.
  - An address of a request may have about 20,000 characters: 20,761 passed, 23,061 gave 431 and 24,211 gave 414. The same
    query sent in the body of `POST composite` or `composite/batch` passed at 39,645.
- Long queries: a query of more than 15,000 encoded characters is the one subrequest of a `POST composite` call, because
  it does not fit an address. Seen in an org: such a call answers as the query does, its `nextRecordsUrl` included.
- Refresh tokens, seen on 2026-12-30: an External Client App replaces the refresh token on every refresh, ends one that is
  not used for 30 days, and requires PKCE, and none of the three can be turned off. So a refresh returns the new token,
  which core stores, and core renews a connection that nobody uses after 7 days.
- Client credentials, seen on 2026-12-30: only the org's My Domain host takes them, so the customer gives it. The answer has no
  refresh token and no end, so the connector keeps the answers in the attributes of the credentials and asks again with them.
  A missing "run as" user gives 400 `invalid_grant`, a wrong secret 400 `invalid_client`, a wrong
  key 400 `invalid_client_id`. While the session of the token lasts, asking again gives the same token.
- Certificate (JWT bearer), seen on 2026-12-30: works on My Domain and on login.salesforce.com, with `aud` set to either. The
  connector uses My Domain for both sign-ins of a customer's own app, which should also fit a sandbox (not tried). The answer
  has no refresh token and no end. A user who may not use the app and one who does not exist both give 400 `invalid_grant`.
- Unsettled: sandbox login host and sandbox My Domain pattern; whether one token can reach more than one org; Retry-After
  on limit errors. Each needs another org. A contact role subquery gave 210 rows in one answer, seen on 2026-12-30.
- Settled in an org on 2026-12-27: the limit header is `sforce-limit-info: api-usage=1/15000`. A subquery gave 200 contact
  roles in one answer. `convertLead` over SOAP takes the OAuth access token. The stages of a record type are in
  `ui-api/object-info/Opportunity/picklist-values/<record type id>/StageName`.
- Picklists: a field that is not restricted, and some standard ones (`ValidatedFromAddress` of an email), hold values that
  are not among their options. A read leaves such a value out, because the unified model gives only keys of options.
- Sales processes, seen in an org with two record types on 2026-12-27: the API enforces no stage. It takes one of another
  process, and a name that no process has, with 204. A record type the user cannot use is refused: with
  `INVALID_CROSS_REFERENCE_KEY` on a create, and `INSUFFICIENT_ACCESS_ON_CROSS_REFERENCE_ENTITY` on a change. A record type
  can be made available through a permission set. The stages of a record type can be read when it is not available.
- A user with a default record type cannot make a deal without one, seen on 2026-12-28: a create without a record type gets
  the default one, a create with an empty one is refused with `INVALID_CROSS_REFERENCE_KEY`, and a change to an empty one
  answers 204 and gives the default one.
