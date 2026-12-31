# Changelog

## Unreleased

- Provider list: Selectabase holds only people who work at a business in the United Kingdom and people in the United Kingdom on its postal consumer lists. It now gets a request only from someone in the United Kingdom who says that fits them.
- The answer rules: "found no personal data relating to you" counts as no data; "we hereby refuse to further process this matter" is a refusal.
- Fixed: `status` showed a due date one day early in a time zone west of UTC.
- The inbox now knows a mail from a privacy center platform that sends under the company's domain, as in `example-com+1234@mail.us.transcend.io` (People Data Labs sends its answers this way).

## 1.2.0 (2026-12-24)

A company that holds a narrow group of people only no longer gets mail from everyone.

- New in the provider list: `scope`, the only people a company holds data about, with the page that says so. `setup` shows it and asks whether that is you, only when the company covers a country you live or work in. Without a yes the company gets no request. A profile made before this version sends such a company nothing until you ran `setup` again; `preview` and `status` say so.
- New in the provider list: `asksFor`, the details a company needs besides a name to find you (`company`, `position`). `setup` asks your position after a yes to such a company. The position stands in the request to that company only, never in the others.
- New group `business_information`, for a company register or credit information company that lists people by their link to a company.
- Provider list: Informa D&B is a business information company, not a contact database. It holds sole traders in Spain and people linked to a company registered in Spain, and it needs the company and the position to find a person.
- The request texts are version 1.1: one new line, "Position:", which is left out unless the company asks for it and you gave one.
- An older copy of the tool cannot read this list (`update-data` says the list did not pass the checks and keeps the list it has). Run the tool again with `npx github:blits-ai/ai-data-removal` to get this version.

## 1.1.0 (2026-12-11)

The tool can now do the whole job on its own.

- New command `autopilot`: sends the request mails, reads the answers in your mailbox (IMAP, read only, only the mails that belong to a request), and acts on them. A dead address is marked and the company's form is used instead; a confirmation link is opened and confirmed; "use our form" leads to the form being filled in and sent; a question about your identity or details gets one of three new fixed texts, once; a refusal or anything unclear is left for you.
- `autopilot --install` plans a background job for your user (launchd, a systemd user timer or Task Scheduler) that repeats the pass every hour, and keeps the app password in the credential store of your system (Keychain, Secret Service or DPAPI), never in a file of the tool. `autopilot --uninstall` removes the job and the kept secrets.
- The autopilot fills in **and sends** web forms, after four checks: the page is on the company's own website, the fields came from a tested recipe or a checked AI mapping, no captcha asks for an answer, no required field is empty. The `forms` step is unchanged: there you still press the button yourself.
- The tool still never solves or works around a captcha. A form with one is not sent; the request goes by mail where the company takes mail.
- Fixed: `send` stopped for good on the first network hiccup. It now waits and tries again (after 15 seconds, 1, 3 and 10 minutes) and only then stops.
- Fixed: an app password copied from the web page could fail on spaces nobody sees. The tool now drops them, and the autopilot asks again (three tries) when the mailbox refuses the password, also when a kept password was deleted at the mail provider.
- The answer rules learned from a real first run: "is deleted and on our suppression list" and "your request was approved" close a request; "unable to locate any records" and "we have no personal data" count as no data; answers in Dutch, German, French and Spanish that confirm receipt or ask for more details are recognised, and the quoted request under them is cut off.
- New kind of answer, `secure_message`: a notice that the real answer waits on the company's own site (often behind a consent screen). The tool never opens such a link as a confirmation link; the mail is left for you.
- Provider list: Crustdata mails a link you have to open before it acts, and its decision arrives from a second domain (crustdata.tech).
- The autopilot sends plain opt out forms without a key. A built in form reader places your details by the form's own words, only on a form that says it is for a privacy request. It never ticks a newsletter box, never presses "Subscribe", "Next" or "Get code", and leaves an error page alone. A form an older version could not read is tried again. A field marked as required with only a star counts as required, and a form the page keeps open after the press does not count as sent.
- The answer rules learned from a real second run, with 39 answers: a receipt with a ticket number in it, receipts in German and French, a request for an identity document in Italian, a refusal on "legitimate grounds", and "if you have no company we hold no data, else send your company number", which is a question and not an answer. Mails that cut their sentences into short lines are read as whole sentences.
- An answer that says itself that it covers only part of the request no longer closes it.
- New kind of answer, `other_address`: the company only acts on a request sent from the address itself, or mails its confirmation to another address of yours. The tool reads and sends from one mailbox, so it leaves this for you and names the addresses, also when the company only speaks of "the additional addresses".
- Fixed: a later mail the tool could not place took an open point off the list of what is left for you.
- A form that is only offered ("if you wish", "there is no need to") no longer counts as a demand: the mail stands, the tool sends the form as an extra, and no follow up goes out. A form the company does ask for is opened at the address its answer names, when that is on its own website.
- When the rules get better, the answers of earlier passes are read again, and a changed meaning replaces the old one.
- Fixed: a form that an answer asked for was only tried in the pass that read the answer. It is now tried again in later passes, when that can help.
- Fixed: a follow up that could not be delivered marked the company's own address as dead.
- When the address a request went to is dead and the list later names another one, the request goes out again.
- New: `autopilot --dry-run` reads the answers and says what the tool would do. Nothing is sent, pressed or written down.
- Provider list: the published addresses of Clodura.AI, nowe-firmy.pl and Openmart do not accept mail, so these three are form only now; the forms of HubSpot and LeadIQ moved.
- New command `handled`: tell the tool what you did yourself (an answer by hand, a form with a captcha, a request from another address), so `status` no longer lists it as left for you. `--closed` closes the request.
- Fixed: a company that only lists a form, but took the request up by mail, stayed on the list of what is left for you.
- An answer sent by a privacy service for the company ("Privacy Team at example.com") is now recognised. Its links are opened only on the company's own website.
- A company that wants the address of the page about you on its own site is left for you: your other details do not answer that.
- Fixed: a helpdesk that asked how good its service was had its link opened as if it were a confirmation link. The tool now leaves such a mail alone.
- An answer that comes from a shared helpdesk under the company's own name (support@examplehelp.zendesk.com) is now recognised, also in a new thread.
- A company that has all your details, searched again and still found nothing now counts as "no data", no longer as an open question.
- "If you believe you are on our website, send us the link" is an offer, not a question: an answer that found nothing now closes the request. Receipts in Norwegian, Swedish and Danish are recognised.
- Provider list: Dropcontact added (264 companies now).
- "No se han localizado datos" (Spanish for "no data found") closes the request. A helpdesk that only writes to follow up on the request counts as a receipt, not as an open question.
- An answer that asks for your home address is left for you: the tool never gives it. "We will tell you once your request has been completed" and "after which it is deleted" no longer count as a confirmed removal.
- "Your details are blacklisted from our systems" counts as a confirmed removal.
- An answer that asks whether to go ahead with the erasure gets one fixed yes. "We have found no record of your name" closes the request.
- A request you closed yourself with `handled --closed` before its mail went out no longer gets that mail.
- `setup` says what more than one email address means: some companies want a confirmation or a request from each address itself.
- README: a section on what to expect, from real runs of the tool.
- Fixed: a removal that is only promised ("so any record is removed") no longer closes a request.
- Fixed: a run that stopped left no trace of why. Every run now writes one line to `runs.jsonl`, and `status` shows why the last run stopped.
- Fixed: a helpdesk that repeats your own letter under its answer without quote marks was read as if it asked for a confirmation, and an explanation of what happens "once the account is deleted" counted as a removal.
- Provider list: People Data Labs and RelPro answer from a second domain, and both forms have a captcha. A helpdesk that says your request "could not be created" now leads to the form.
- A form that missed a detail (a company name, a phone number) is tried again as soon as you add it with `setup`, no longer after two weeks.
- `status` shows what the companies answered and what is left for you.
- With your own OpenAI key the autopilot can also place answers the rules do not know. Your name, addresses, phone number, LinkedIn link and company are swapped for placeholders before an answer goes to the model, and the model only picks a category.
- Provider list: Lightcast also takes mail (its form has a captcha), Infonet.fr is limited to France, Audiencelab and AeroLeads are form only (the published address of the first bounces, the second answers that it only takes its form).
- New dependencies: `imapflow` and `mailparser`, for reading the answers.

## 1.0.1 (2026-12-10)

- Fixed: on Node 24 and newer the tool stopped with "readline was closed" when the answers came from a pipe or a file instead of the keyboard.
- The tests now also run on Node 24 and 26.
- `LICENSE` holds the plain MIT text, so GitHub shows the licence; the note on the provider list (CC BY 4.0) stays in the README and in `data/LICENSE`.

## 1.0.0 (2026-12-10)

The first release.

- Guided run and the commands `setup`, `list`, `preview`, `send`, `forms`, `status` and `update-data`.
- Request texts 1.0, in the first person: the GDPR text (Articles 17, 21, 15, 19 and 12) and the plain text.
- Sending from your own mailbox over SMTP, with presets for Gmail and Google Workspace, Outlook.com, Microsoft 365, Yahoo, iCloud and Fastmail; paced (30 to 60 seconds between mails, at most 100 per 24 hours by default) and resumable from a local log.
- Web forms in a visible browser (your installed Chrome or Edge): filled by a tested recipe, by an optional AI field mapping with your own OpenAI key, or by hand with the values printed. The tool never submits a form and never touches a captcha.
- The provider registry `data/providers.json` with 263 providers, its JSON schema and `npm run validate-data`.
