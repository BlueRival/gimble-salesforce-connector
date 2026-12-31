# @gimble/salesforce

<img src="https://bluerival.com/oss/gimble/_assets/_mascot/icon_center_300.png" alt="The gimble gibbon" width="180" align="right">

[![Release](https://github.com/BlueRival/gimble-salesforce-connector/actions/workflows/release.yml/badge.svg)](https://github.com/BlueRival/gimble-salesforce-connector/actions/workflows/release.yml)
[![codecov](https://codecov.io/gh/BlueRival/gimble-salesforce-connector/branch/main/graph/badge.svg)](https://codecov.io/gh/BlueRival/gimble-salesforce-connector)
[![Quality Gate Status](https://sonarqube.us/api/project_badges/measure?project=BlueRival_gimble-salesforce-connector&metric=alert_status)](https://sonarqube.us/summary/new_code?id=BlueRival_gimble-salesforce-connector)
[![OpenSSF Scorecard](https://api.scorecard.dev/projects/github.com/BlueRival/gimble-salesforce-connector/badge)](https://scorecard.dev/viewer/?uri=github.com/BlueRival/gimble-salesforce-connector)
[![Socket Badge](https://badge.socket.dev/npm/package/@gimble/salesforce)](https://badge.socket.dev/npm/package/@gimble/salesforce)

**The Salesforce connector of [gimble](https://github.com/BlueRival/gimble), which puts one interface in front of many CRM systems.**

[Documentation](https://bluerival.com/oss/gimble/crms#salesforce) &middot; [Change log](https://github.com/BlueRival/gimble-salesforce-connector/blob/main/CHANGELOG.md)

<br clear="right">

## Setup

There are three ways to link an org. In the browser, people sign in through an app of yours, which steps 2 and 3 set up. With
a client id and secret, your customer makes an app in their own org and nobody signs in. A certificate does the same with a private key in place of
the secret. For these two you can skip step 2.

For the first, you need a Salesforce org to register your app in, on Professional, Enterprise, Performance, Unlimited or Developer Edition,
and a user with the permission "Create, edit, and delete External Client Apps". A Developer Edition org is free.

### 1. Install

```sh
npm install @gimble/core @gimble/salesforce @gimble/express @gimble/storage-postgres
```

### 2. Register an external client app

From Salesforce Help:
[Create an External Client App](https://help.salesforce.com/s/articleView?id=xcloud.create_a_local_external_client_app.htm&type=5) and
[Configure the External Client App OAuth Settings](https://help.salesforce.com/s/articleView?id=xcloud.configure_external_client_app_oauth_settings.htm&type=5).

1. In Setup, enter `App Manager` in the Quick Find box and select **App Manager**. Click **New External Client App**.
2. Enter a name, an API name and a contact email address.
3. Choose the **Distribution State**. **Local** works only in the org where you make the app: use it for your own org or for
   tests. **Packaged** is for an app that your customers install in their orgs.
4. Under OAuth Settings, select **Enable OAuth**.
5. As the **callback URL**, enter the `publicUrl` of your transport, then `/salesforce/return`, such as
   `https://app.example.com/api/crm/salesforce/return`. It must use https. Several addresses go on separate lines.
6. Select the two scopes that show `api` and `refresh_token` in parentheses.
7. Select **Require Secret for the Web Server Flow** and **Require Proof Key for Code Exchange (PKCE) extension for Supported
   Authorization Flows**. The connector sends both.
8. Save. Then open the app's OAuth settings and copy the consumer key and the consumer secret. Salesforce can ask you to
   prove who you are first.

### 3. Options

`new Salesforce(options)` takes these.

| Option           | Required    | What it is                                                                                      |
| ---------------- | ----------- | ----------------------------------------------------------------------------------------------- |
| `clientId`       | with an app | The consumer key of your app. With it and the secret, people can sign in through the browser.   |
| `clientSecret`   | with an app | The consumer secret of your app.                                                                |
| `loginHost`      | no          | Where users sign in. The default is `login.salesforce.com`.                                     |
| `defaultVersion` | no          | The version of Salesforce's API for new connections. There is one so far, which is the default. |
| `limits`         | no          | The request limits, in place of the ones under [Request limits](#request-limits).               |
| `timeoutMs`      | no          | How long one try of a request may take, in milliseconds. The default is 30,000.                 |

Pass an org's My Domain host (`<name>.my.salesforce.com`) as `loginHost` when its users sign in there. A sandbox needs its own:
`<name>--<sandbox>.sandbox.my.salesforce.com`. `test.salesforce.com` is not accepted.

### 4. Add it to the core

```js
import { createCore } from '@gimble/core';
import { ExpressTransport } from '@gimble/express';
import { Salesforce } from '@gimble/salesforce';
import { PostgresStorage } from '@gimble/storage-postgres';

const core = createCore({
  encryptionKey: process.env.GIMBLE_KEY,
  storage: new PostgresStorage({ url: process.env.DATABASE_URL }),
  transport: new ExpressTransport({
    app,
    publicUrl: 'https://app.example.com/api/crm',
    userId: (request) => request.session.userId,
  }),
  connectors: [new Salesforce({ clientId: '...', clientSecret: '...' })],
});
await core.start();
const salesforce = core.connector('salesforce');
```

### 5. Link an account

With your app, in the browser. Send the person to `url`, and keep `id` with your customer:

```js
const { id, url } = await salesforce.auth.oauth.create({
  userId: request.session.userId,
  successUrl: 'https://app.example.com/crm/linked',
  failureUrl: 'https://app.example.com/crm/not-linked',
});
```

With an app of the customer. This works with your app and without one:

```js
const made = await salesforce.auth.clientCredentials.create({
  myDomain: 'example.my.salesforce.com',
  clientId: '...',
  clientSecret: '...',
});
// { ok: true, id: '...' }
```

With a certificate, whose private key you pass in PEM form:

```js
const made = await salesforce.auth.certificate.create({
  myDomain: 'example.my.salesforce.com',
  clientId: '...',
  username: 'integration@example.com',
  privateKey: '...',
});
```

Then read and write:

```js
const crm = await salesforce.connect(id);
const page = await crm.contacts.list({ pageSize: 50 });
```

What each of these does is in the [README of `@gimble/core`](https://github.com/BlueRival/gimble#readme).

### 6. What your customer does

In the browser: they sign in to Salesforce and approve the app. Each sign-in links one org, with the rights of the user who signed in, and
that user needs access to the API. With a packaged app, an admin installs the package in their org first.

With a client id and secret, an admin of their org does this once:

1. In Setup, open **App Manager**, click **New External Client App**, and make a **Local** app with **Enable OAuth** and the
   scope that shows `api` in parentheses. Salesforce asks for a callback URL, which this sign-in does not use.
2. In the app's **Settings**, under **Flow Enablement**, select **Enable Client Credentials Flow**.
3. In the app's **Policies**, select **Enable Client Credentials Flow** again and name the user to run as. The link has the
   rights of that user, who needs access to the API.
4. Give you the consumer key, the consumer secret, and the My Domain address, which is in Setup under **My Domain**.

With a certificate, an admin does this once:

1. Make the app as above, with the scopes that show `api` and `refresh_token` in parentheses.
2. In the app's **Settings**, under **Flow Enablement**, select **Enable JWT Bearer Flow** and upload the certificate that
   belongs to the private key.
3. In the app's **Policies**, set **Permitted Users** to **Admin approved users are pre-authorized**, and add a profile or
   permission set of the user the link works as.
4. Give you the consumer key, the username, and the My Domain address.

### How the sign-in behaves

- Every request goes to the org's own host, which Salesforce names at sign-in.
- Salesforce does not say when an access token expires: it lasts as long as the org's session timeout. When a request
  is refused for the token, the connector gets a new one with the refresh token. Revoking a link revokes the refresh
  token, which ends its access tokens too.
- A link with a client id and secret, or with a certificate, has no refresh token. The connector asks for each new token with
  the values you passed, which
  the core stores encrypted. Deleting the link ends its access token.

## Request limits

The connector paces requests to the limits of a Developer Edition org: 15,000 a day and 5 at a time. Other editions allow
more, by edition and licenses. A request refused because a limit is used up reads as `quota_exhausted`. To use the limits of
your customers' orgs, pass them all, such as:

```js
new Salesforce({
  clientId: '...',
  clientSecret: '...',
  limits: [
    { kind: 'daily_quota', scope: 'tenant', limit: 100_000 },
    { kind: 'concurrency', scope: 'tenant', limit: 25 },
  ],
});
```

## Objects

- Users: list, get and search by exact email address (active users only), read only. Name, first and last name, email,
  status and time zone are read. The accounts of the system and users with Chatter only are left out of lists and
  searches, because Salesforce does not let them own every kind of record. A user who cannot
  log in (`IsActive` false) is archived, and is listed only when `includeArchived` is set. Lists come in Salesforce's
  page size, up to 2,000 users; `pageSize` is not used. A list of changes uses `SystemModstamp` at whole seconds, and
  Salesforce documents that this time does not change for every field change, so such a list may miss a change.
- The `type` of every organization is `company`.
- Organizations (accounts): list, get, create, update and delete. Name, website and domain, industry, description,
  employees, annual revenue, parent organization, owner, phone and fax, and the billing and shipping addresses are read
  and written. Every other field of the account, standard or custom, is in `customFields`. Salesforce keeps one work
  number, one fax number, one billing address and one shipping address on an account, so a write with more, or with a
  phone of another kind, is refused. An address of another kind goes to the first of the two places that is free. A deleted account goes to the Recycle Bin.
  The domain is that of the website, and a domain that is written becomes the website: Salesforce has one field for
  both. Search finds accounts by exact name, and by domain: the accounts whose website has that domain, with or without
  `www.`, in any case. Search reads the records directly, so a change is found at once.
- Person accounts, in an org that has them, are contacts without an organization, never organizations. Deals, tasks, notes
  and emails of such a person link to the contact. Deleting the contact deletes the person account. A new contact is
  an ordinary one.
- Contacts: list, get, create, update and delete. First and last name, title, organization (the contact's account), owner,
  birthday, email, phones and the mailing and other addresses are read and written; the full name is read only, and
  a last name is required to create one. Every other field of the contact, standard or custom, is in
  `customFields`. Salesforce keeps one email address, one number of each kind (work, mobile, home, other and fax),
  one mailing address and one other address on a contact, so a write with more, or with a phone of another kind, is
  refused. An address of another kind goes to the first of the two places that is free.
  The email address is read with the kind `other`. A deleted contact goes to the Recycle Bin. Search finds
  contacts by exact email address, in any case, and by phone: the contacts one of whose numbers has exactly the same
  digits, however it is written. A country code counts as digits.
- Leads: list, get, create, update, delete and convert. First and last name, title, organization name, website, lead source, lead
  status, owner, email, phones and the address are read and written; the full name and whether the lead was converted
  (with the organization, contact and deal it became) are read only. A last name and an organization name are required to create
  one. A lead owned by a queue has no owner; the queue's id is in the custom field `owner_queue`. Salesforce keeps one
  email address, one work, one mobile and one fax number, and one address on a lead, so a write with more, or with a
  phone of another kind, is refused. The address may be of any kind. The email address and the address are read with the kind `other`. The date of a
  conversion is in `customFields`. A deleted lead goes to the Recycle Bin. Search finds leads
  by exact email address and by phone, as for contacts.
- Converting a lead: into a new or an existing organization and contact, with or without a new deal. Salesforce always gives a
  lead an organization, and takes an existing contact only together with its organization. The lead gets the first status your org
  has for converted leads. A pipeline, a stage and a close date of the deal are written after the conversion; without them the deal
  starts in the first stage and closes at the end of the quarter. When that last write fails, the error names the
  records that were made. An owner is given to new records only. A conversion cannot be undone.
- Deals: list, get, create, update and delete, from opportunities. Name, amount, probability, close date, organization (the
  opportunity's account), owner, lead source, pipeline and stage are read and written; whether the deal is open, won or lost
  follows its stage and is read only. `closedAt` is when a closed deal came to its stage, read only. Its contacts are its contact roles, the primary contact first; writing the list
  adds and removes roles to match it and makes the first contact primary, in one call that changes everything or
  nothing. At most 200 contacts can be added, and 200 removed, in one write. A name and a close date are required to
  create one; the probability cannot be cleared, because an emptied one becomes that of the stage. A deal created with no stage starts in the first open stage
  of its pipeline. The amount of an opportunity with products is
  the total of its products, so a write to it is refused. Every other field of the opportunity, standard or custom, is
  in `customFields`. A deleted deal goes to the Recycle Bin. Search finds deals by
  exact name.
- Tasks: list, get, create, update and delete, from tasks that are not calls. Subject, description, due date,
  status, priority, owner and links are read and written; when the task was completed is read only. A task links to
  at most one contact or lead and at most one organization or deal, and in an org with Shared Activities on to up to 50
  contacts or one lead; links to other records are left out. `maxLinks` in the capabilities says which of the two holds. The due date has
  no time. Whether a task is done follows its status: writing done sends a status that agrees with it. A
  task owned by a queue has no owner. Every other field of the task, standard or custom, is in `customFields`. A
  deleted task goes to the Recycle Bin.
- Calls: list, get, create, update and delete, from tasks that are calls. Subject, description, owner, links, the
  day of the call, its direction (inbound or outbound), its length in seconds and its result are read and written.
  Salesforce keeps the day of a call and no time, so a call's time is midnight UTC and a write must give one. A call
  links as a task does. An internal call has no direction. A new call is saved closed, with the org's default closed
  task status. Every other field, standard or custom, is in `customFields`. A deleted call goes to the Recycle Bin.
- Meetings: list, get, create, update and delete, from events. Subject, description, location, owner, links, start,
  end and whether the meeting is all day are read and written. An all-day meeting starts at midnight UTC of its first
  day, ends at midnight UTC after its last day, and must be written that way. A change to the start, the end or
  all day reads the meeting first and keeps what the change leaves out; a new start with no end keeps the length. A
  meeting links as a task does. Its attendees are contacts,
  leads and users, with their answers, at most 200 in one write; a person with only an email address, or the owner of the
  meeting, is refused. A new time takes every answer back. The copy of a meeting that Salesforce makes for each invited
  user is left out. Every other field, standard or custom, is in
  `customFields`. A deleted meeting goes to the Recycle Bin.
- Notes: list, get, create, update and delete. An org with enhanced notes has them in the `ContentNote` object, and may
  still have classic ones in the `Note` object. Both are read; a new note is an enhanced one where the org has them.
  - The title, body and owner are read and written; a title is required. A deleted note goes to the Recycle Bin.
  - An enhanced note is on any number of organizations, contacts, leads and deals, which can change. It also gives its HTML,
    which is read only: the `body` you write is kept as plain text. Salesforce has no log of the enhanced notes that were
    deleted, so `list_deleted` gives those that the Recycle Bin still holds.
  - A classic note is on exactly one organization, contact, lead or deal, which is set when it is created and cannot change.
    It has no HTML. Whether it is private is in `customFields`, read only in an org with enhanced notes.
  - A note on any other kind of record has no link to it.
- Emails: list, get, log, update and delete, from `EmailMessage` records, which an org has with Email-to-Case or
  Enhanced Email. Drafts are left out. The subject, text and HTML bodies, sender and recipient addresses, time and direction are read
  and set when the email is logged; Salesforce lets an update of a sent email change only whether it is externally
  visible and the custom fields, so an update writes `customFields` only. A logged email is stored as sent; nothing is
  sent. An email is about at most one organization or deal, and involves up to 200 contacts and leads, which are saved with
  it in one call that saves everything or nothing. It has no owner. Every other field is in `customFields`. A deleted email goes to the Recycle Bin.
- Deleted records: every object above lists the records deleted in the last 15 days, oldest deletion first, with the
  record a deleted organization, contact or lead was merged into. When the Recycle Bin has been emptied the list goes back
  less far, and a request from before that time is refused, naming the time from which records can be listed.
- Pipelines: list and get. Each active record type of the opportunity is a pipeline, with the stages of its sales process
  in order. One more, `default`, named "Opportunity stages", has every active stage and holds the deals without a record
  type; an org without record types has only this one. A record type that the connected user cannot use is archived:
  Salesforce refuses to put a deal in it. `default` is archived when the user has a default record type, because Salesforce
  then gives every deal a record type. Each stage's id is its API name.
- Records that changed meanwhile: every record but an email has a `version`, the time of its last change. An update or a
  delete with an older `expectedVersion` returns `conflict` and changes nothing. Salesforce compares whole seconds, so a
  second change within the same second is not noticed.
- Duplicates: a new org refuses a contact, lead or account that is like one it has. The write returns `duplicate`.
- Field definitions: from Salesforce's describe of each object, standard and custom fields alike. A field type
  Gimble has no type for (such as a compound address) is listed as `unsupported`. A picklist that is not restricted can
  hold a value that is not among its options: such a value is not read.
- Custom rich text fields: Salesforce keeps the text as HTML. The value is that text without the tags, and a write
  replaces the HTML, formatting included.
- Custom checkboxes: Salesforce never keeps one empty, so clearing it unchecks it.
- Settings: the org's default time zone and its currency, which is the corporate one in an org with several.
- Amounts, on accounts, opportunities and in custom fields: an amount with no currency is written in the currency
  of the record. In an org with several currencies, an amount with a currency sets the record to that currency, and
  Salesforce converts the record's other amounts to it, so all the amounts of one write must name the same currency.
  In an org with one currency, an amount in any other currency is refused.

## Checked against a Salesforce org

Calls to a Developer Edition org with one currency confirmed the rest. Not checked, because that org does not have them:

- The login host of sandboxes.
- Orgs with several currencies, and sales processes.
- Event series, and meetings made for a group.
- That the Recycle Bin keeps the record a merged record went into.

Home page: https://bluerival.com/oss/gimble/crms#salesforce

## License

Apache License 2.0. If you need a different license, write to oss@bluerival.com and we will discuss the details.

See [LICENSE](https://github.com/BlueRival/gimble-salesforce-connector/blob/main/LICENSE) and [NOTICE](https://github.com/BlueRival/gimble-salesforce-connector/blob/main/NOTICE). Versions up to 0.0.26 keep the MIT license
they were released under.
