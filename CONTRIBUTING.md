# Contributing

Thank you for helping keep the list correct. Most contributions are changes to
[`data/providers.json`](data/providers.json): a wrong address, a form that
moved, or a company that is missing.

## How a provider entry is checked

Every fact in an entry must be on the provider's **own** website, and the entry
links to the page that says it.

- **The address.** `privacyEmail` must appear on the provider's own privacy
  policy, privacy notice or privacy center, as the place to send privacy or
  deletion requests. Put the link to that page in `privacyEmailSourceUrl`. A
  general support or sales address only counts when that page names it for
  privacy requests. Never add the address of a person.
- **The form.** `formUrl` must be the form the provider itself links for privacy
  or deletion requests. Put the page that links it in `formSourceUrl`. A form on
  a shared form service (Tally, Google Forms, OneTrust and the like) is listed
  in `trustedDomains` with its own path, for example `tally.so/r/abc123`, never
  as the bare host.
- **`trustedDomains`** are the provider's own domains: the domain of its
  website and of its privacy address. The tool only fills in a form on these.
- **`channel`** is `mail` when the provider takes requests by mail, `form` when
  it only takes its form, `both` when it takes either.
- **`regions`** stays empty unless the provider's own page says its data covers
  only some countries.
- **`group`** is `contact_database` for a database that sales tools search,
  `data_source` for a vendor behind such databases, and `business_information`
  for a company register or credit information company that lists people by
  their link to a company.
- **`scope`** (optional) names the only people a provider holds data about,
  when that is a narrow group, with the page that says so. The text follows the
  words "holds personal data about", so it starts with a lower case letter and
  has no full stop. The tool asks the person whether the group fits them and
  sends no request without a yes, so only add a scope the provider's own pages
  support.
- **`asksFor`** (optional) lists what the provider needs besides a name to
  find a person: `company`, `position`. A position is sent only to a provider
  that lists it.
- **`checkedOn`** is the day you checked the entry on the provider's site.
- **`dataSources` and `comesBack`** are short facts from the provider's own
  pages, each with its `sourceUrl`.
- **`formRecipe`** describes how to fill in the form. Only add one you have
  checked against the live form **without submitting it**, and say in
  `formRecipeNote`, in one plain sentence, that you did. The guided `forms`
  step never presses `submitSelector`; the autopilot does, so `submitSelector`
  and `success` must be exact. The tool never touches a captcha, and never
  sends a form that has one that asks for an answer; `hasCaptcha` must match
  `formRecipe.captcha.kind`.

`data/providers.schema.json` describes every field.

## Before you open a pull request

```sh
npm install
npm run validate-data
npm test
```

`validate-data` checks the schema and the rules above (the address domain is in
`trustedDomains`, a form recipe is on trusted ground, slugs are unique). In the
pull request, give the links you used and the day you checked them.

## Code

Plain ESM JavaScript with JSDoc types, no build step, Node 20 or newer, tests
with the built in `node:test` runner. Please keep the dependencies as few as
they are now.

Two rules hold for every change:

- No test sends a real mail or submits a real form. Mail tests use the local
  fake SMTP server in `test/support/fake-smtp.js`; form tests use the fixture
  pages in `test/fixtures/forms/`.
- The tool adds no network call beyond SMTP to the person's own mail provider,
  the forms the person opens, the optional AI call with their own key, and the
  explicit `update-data` command. No analytics, no update checks.

## Writing style

Texts the tool prints, the README and comments are in plain English. No dash as
punctuation: use a comma, a colon, brackets or a new sentence. Write "Blits.ai",
never the bare name.
