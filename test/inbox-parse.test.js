// Reading one mail: every field of the parsed shape, checked against real
// looking mails in test/fixtures/inbox (bounces from Gmail, Microsoft 365,
// Postfix, Exim and qmail, a delay notice, a human reply, a ticket receipt, an
// HTML only mail and odd encodings). Every person, company and mailbox in them
// is made up; the domains are reserved for examples.

import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { test } from "node:test"
import {
  MAX_LINKS,
  MAX_REASON_LENGTH,
  MAX_TEXT_LENGTH,
  autoSubmittedFrom,
  decodeEntities,
  htmlLinks,
  htmlToText,
  messageIds,
  parseDeliveryStatus,
  parseHeaderBlock,
  parseRawMessage,
  stripAngle,
  textLinks,
} from "../src/inbox/parse.js"

const FIXTURES = new URL("./fixtures/inbox/", import.meta.url)

function parseFixture(name) {
  return parseRawMessage(readFileSync(new URL(name, FIXTURES)))
}

// The exact keys the next layer depends on.
const SHAPE = [
  "autoSubmitted",
  "bounceReason",
  "bouncedMessageId",
  "date",
  "failedRecipients",
  "from",
  "inReplyTo",
  "isBounce",
  "links",
  "messageId",
  "references",
  "subject",
  "text",
  "to",
].sort()

// A small mail of our own, for the cases no fixture covers.
function mail(headers, body = "Hello.") {
  return `${Object.entries({ From: "Sam Sender <sam@example.net>", To: "alex.examplestone@example.com", Subject: "Hello", ...headers })
    .filter(([, v]) => v !== null)
    .map(([k, v]) => `${k}: ${v}`)
    .join("\n")}\n\n${body}`
}

test("every fixture parses into exactly the agreed shape", async () => {
  const names = [
    "auto-reply-ticket.eml",
    "exim-bounce.eml",
    "gmail-bounce-address-not-found.eml",
    "gmail-delay-notice.eml",
    "html-only-confirm.eml",
    "human-reply.eml",
    "m365-undeliverable.eml",
    "odd-encodings.eml",
    "postfix-bounce.eml",
    "qmail-failure-notice.eml",
  ]
  for (const name of names) {
    const parsed = await parseFixture(name)
    assert.deepEqual(Object.keys(parsed).sort(), SHAPE, name)
    assert.equal(typeof parsed.text, "string", name)
    assert.ok(Array.isArray(parsed.links) && Array.isArray(parsed.to) && Array.isArray(parsed.references), name)
    assert.ok(parsed.date === null || !Number.isNaN(Date.parse(parsed.date)), name)
  }
})

test("a Gmail Address not found bounce: failed address, reason and the original Message-ID", async () => {
  const parsed = await parseFixture("gmail-bounce-address-not-found.eml")
  const { text, links, ...rest } = parsed
  assert.deepEqual(rest, {
    messageId: "6759a1b2.050a0220.3c1d2e.0f3a.GMR@mx.google.com",
    inReplyTo: "a7c3e1f0-1b2c-4d5e-8f90-0a1b2c3d4e5f@example.com",
    references: ["a7c3e1f0-1b2c-4d5e-8f90-0a1b2c3d4e5f@example.com"],
    from: { name: "Mail Delivery Subsystem", address: "mailer-daemon@googlemail.com" },
    to: ["alex.examplestone@example.com"],
    subject: "Delivery Status Notification (Failure)",
    date: "2026-12-10T17:14:23.000Z",
    isBounce: true,
    failedRecipients: ["privacy@nosuchvendor.example"],
    bounceReason:
      "550-5.1.1 The email account that you tried to reach does not exist. Please try double-checking the recipient's email address for typos or unnecessary spaces.",
    bouncedMessageId: "a7c3e1f0-1b2c-4d5e-8f90-0a1b2c3d4e5f@example.com",
    autoSubmitted: true,
  })
  // The human readable part only: the delivery report and the returned original stay out of the text.
  assert.match(text, /^\*\* Address not found \*\*/)
  assert.match(text, /wasn't delivered to privacy@nosuchvendor\.example/)
  assert.doesNotMatch(text, /Reporting-MTA|Final-Recipient|Dear Nosuchvendor/)
  assert.deepEqual(links, [{ url: "https://support.google.com/mail/?p=NoSuchUser", text: "LEARN MORE" }])
})

test("a Microsoft 365 Undeliverable report, with the original headers as text/rfc822-headers", async () => {
  const parsed = await parseFixture("m365-undeliverable.eml")
  assert.equal(parsed.isBounce, true)
  assert.deepEqual(parsed.failedRecipients, ["dpo@closedvendor.example"])
  assert.equal(parsed.bounceReason, "550 5.1.10 RESOLVER.ADR.RecipientNotFound; Recipient not found by SMTP address lookup")
  assert.equal(parsed.bouncedMessageId, "b81f2c44-9e07-4a3d-b5c6-1d2e3f4a5b6c@example.com")
  assert.equal(parsed.messageId, "0c1d7e3a-5b2f-4c8e-a9d1-3f4e5a6b7c8d@AM0PR02MB1234.eurprd02.prod.outlook.com")
  assert.equal(parsed.inReplyTo, "b81f2c44-9e07-4a3d-b5c6-1d2e3f4a5b6c@example.com")
  assert.deepEqual(parsed.from, { name: "Microsoft Outlook", address: "microsoftexchange329e71ec88ae4615bbc36ab6ce41109e@example.com" })
  // The folded subject is joined again.
  assert.equal(parsed.subject, "Undeliverable: Request to erase my personal data under Article 17 GDPR")
  assert.equal(parsed.date, "2026-12-10T10:02:12.000Z")
  assert.equal(parsed.autoSubmitted, true)
  assert.match(parsed.text, /^Your message to dpo@closedvendor\.example couldn't be delivered\./)
  // The HTML has a mailto link and one web link; only the web link counts, once.
  assert.deepEqual(parsed.links, [{ url: "https://go.microsoft.com/fwlink/?LinkId=525920", text: "Send feedback to Microsoft" }])
})

test("a Postfix bounce: MAILER-DAEMON sender, delivery report and the returned message", async () => {
  const parsed = await parseFixture("postfix-bounce.eml")
  assert.equal(parsed.isBounce, true)
  assert.deepEqual(parsed.from, { name: "Mail Delivery System", address: "mailer-daemon@mail.example.net" })
  assert.equal(parsed.subject, "Undelivered Mail Returned to Sender")
  assert.deepEqual(parsed.failedRecipients, ["gdpr@shutdownco.example"])
  // The folded Diagnostic-Code is joined and its "smtp;" type is dropped.
  assert.equal(parsed.bounceReason, "550 5.1.1 <gdpr@shutdownco.example>: Recipient address rejected: User unknown in local recipient table")
  assert.equal(parsed.bouncedMessageId, "3d9e8f7a-6b5c-4d3e-8f2a-1b0c9d8e7f6a@example.com")
  assert.equal(parsed.messageId, "20261210101500.4A7C21A0C3@mail.example.net")
  assert.equal(parsed.inReplyTo, null)
  assert.deepEqual(parsed.references, [])
  assert.equal(parsed.date, "2026-12-10T10:15:00.000Z")
  assert.deepEqual(parsed.links, [])
  assert.match(parsed.text, /^This is the mail system at host mail\.example\.net\./)
})

test("an Exim bounce: X-Failed-Recipients, no report part, the original copied into the text", async () => {
  const parsed = await parseFixture("exim-bounce.eml")
  assert.equal(parsed.isBounce, true)
  assert.equal(parsed.subject, "Mail delivery failed: returning message to sender")
  // The header gives the address in mixed case; it comes back in lower case.
  assert.deepEqual(parsed.failedRecipients, ["optout@gonevendor.example"])
  assert.match(parsed.bounceReason, /^host mx\.gonevendor\.example \[198\.51\.100\.99\] SMTP error .* 550 5\.1\.1 <optout@gonevendor\.example>: mailbox unavailable$/)
  // A folded Message-ID header in the copied original.
  assert.equal(parsed.bouncedMessageId, "7a8b9c0d-1e2f-4a3b-8c4d-5e6f7a8b9c0d@example.com")
  assert.deepEqual(parsed.from, { name: "Mail Delivery System", address: "mailer-daemon@relay.example.org" })
  assert.equal(parsed.autoSubmitted, true)
})

test("a qmail failure notice: recognised from the sender and the subject alone", async () => {
  const parsed = await parseFixture("qmail-failure-notice.eml")
  assert.equal(parsed.isBounce, true)
  assert.deepEqual(parsed.from, { name: "", address: "mailer-daemon@mx.oldhost.example" })
  assert.deepEqual(parsed.failedRecipients, ["remove-me@listbroker.example"])
  assert.equal(parsed.bounceReason, "Sorry, no mailbox here by that name. (#5.1.1)")
  assert.equal(parsed.bouncedMessageId, "0f1e2d3c-4b5a-4968-8776-a5b4c3d2e1f0@example.com")
  // qmail sets no Auto-Submitted header.
  assert.equal(parsed.autoSubmitted, false)
  assert.equal(parsed.date, "2026-12-10T14:02:51.000Z")
})

test("a delay notice is not a bounce, but still names the original mail", async () => {
  const parsed = await parseFixture("gmail-delay-notice.eml")
  assert.equal(parsed.subject, "Delivery Status Notification (Delay)")
  assert.equal(parsed.isBounce, false)
  assert.deepEqual(parsed.failedRecipients, [])
  assert.equal(parsed.bounceReason, null)
  assert.equal(parsed.bouncedMessageId, "5e6f7a8b-9c0d-4e1f-a2b3-c4d5e6f7a8b9@example.com")
  assert.equal(parsed.inReplyTo, "5e6f7a8b-9c0d-4e1f-a2b3-c4d5e6f7a8b9@example.com")
  assert.equal(parsed.autoSubmitted, true)
  assert.match(parsed.text, /Message not delivered yet/)
})

test("a plain human reply: threading headers, lower case addresses, text and links", async () => {
  const parsed = await parseFixture("human-reply.eml")
  const { text, ...rest } = parsed
  assert.deepEqual(rest, {
    messageId: "DB9PR04MB8112C0FFEE5A1B2C3D4E5F6A7B8C@DB9PR04MB8112.eurprd04.example",
    inReplyTo: "c4f1a2b3-7d8e-4f90-a1b2-c3d4e5f6a7b8@example.com",
    references: ["c4f1a2b3-7d8e-4f90-a1b2-c3d4e5f6a7b8@example.com", "ticket-55120.ack@acme-data.example"],
    from: { name: "Dana Fictive (Acme Data Privacy Team)", address: "privacy@acme-data.example" },
    to: ["alex.examplestone@example.com"],
    subject: "RE: Request to erase my personal data under Article 17 GDPR",
    date: "2026-12-11T07:41:05.000Z",
    links: [
      { url: "https://acme-data.example/privacy/my-data", text: "https://acme-data.example/privacy/my-data" },
      { url: "https://acme-data.example/privacy-policy", text: "Privacy policy" },
    ],
    isBounce: false,
    failedRecipients: [],
    bounceReason: null,
    bouncedMessageId: null,
    autoSubmitted: false,
  })
  // The plain text part, with the quoted printable soft breaks joined.
  assert.match(text, /^Dear Alex,\n\nThank you for your request\. Before we can erase your data we need to confirm that the address/)
  assert.match(text, /Could you please tell us the name of the company you worked for when you signed up\?/)
  assert.doesNotMatch(text, /<p>|<html>/)
})

test("an automatic ticket receipt is flagged as auto submitted, and a full stop after a link is not part of it", async () => {
  const parsed = await parseFixture("auto-reply-ticket.eml")
  assert.equal(parsed.autoSubmitted, true)
  assert.equal(parsed.isBounce, false)
  assert.equal(parsed.subject, "[Leadsource] Re: Request to erase my personal data under Article 17 GDPR (Ticket #48213)")
  assert.equal(parsed.inReplyTo, "e2d3c4b5-a697-4b8c-9d0e-1f2a3b4c5d6e@example.com")
  assert.deepEqual(parsed.from, { name: "Leadsource Support", address: "support@leadsource.example" })
  assert.deepEqual(parsed.links, [{ url: "https://help.leadsource.example/hc/requests/48213", text: "" }])
  assert.match(parsed.text, /Your request \(48213\) has been received/)
})

test("an HTML only mail: readable text without scripts or tracking images, and its button link", async () => {
  const parsed = await parseFixture("html-only-confirm.eml")
  assert.equal(parsed.subject, "Please confirm your privacy request")
  assert.equal(parsed.autoSubmitted, false)
  assert.equal(parsed.isBounce, false)
  // No tags, no style or script, no title, no image address; the entities are decoded.
  assert.match(parsed.text, /^We received your privacy request\n\nHello,\n\nSomeone asked us to delete the personal data we hold for alex\.examplestone@example\.com\./)
  assert.match(parsed.text, /\nConfirm your request\n/)
  assert.match(parsed.text, /Prospectly Inc\. \u00b7 1 Example Way \u00b7 Exampletown/)
  assert.doesNotMatch(parsed.text, /<|trackOpen|\.btn|open\/7f3a\.gif|&amp;|&nbsp;/)
  // The &amp; in the link is decoded; mailto, javascript and the image are no links; a repeated link counts once.
  assert.deepEqual(parsed.links, [
    { url: "https://privacy.prospectly.example/confirm?token=q8Zr2Lm5Xw&request=erasure", text: "Confirm your request" },
    { url: "https://prospectly.example/privacy", text: "privacy notice" },
    { url: "https://mailer.prospectly.example/unsubscribe/7f3a", text: "Unsubscribe" },
  ])
})

test("odd encodings: a base64 UTF-8 subject, a Latin-1 name, quoted printable text and a windows-1252 HTML part", async () => {
  const parsed = await parseFixture("odd-encodings.eml")
  assert.equal(parsed.subject, "Ihre Löschanfrage: Bestätigung und nächste Schritte")
  assert.deepEqual(parsed.from, { name: "Björn Exämpelmann", address: "datenschutz@beispiel-firma.example" })
  assert.deepEqual(parsed.to, ["alex.examplestone@example.com", "team@beispiel-firma.example"])
  // A date without the day name, and an In-Reply-To without angle brackets.
  assert.equal(parsed.date, "2026-12-11T08:00:00.000Z")
  assert.equal(parsed.inReplyTo, "9f8e7d6c-5b4a-4321-8fed-cba987654321@example.com")
  assert.equal(parsed.messageId, "20261211080000.GA4711@beispiel-firma.example")
  // The plain part wins over the HTML part; the link broken by a soft line break is whole again.
  assert.equal(
    parsed.text,
    "Guten Tag,\n\nwir haben Ihre Anfrage zur Löschung erhalten. Bitte bestätigen Sie hier:\nhttps://datenschutz.beispiel-firma.example/bestaetigen?id=77&lang=de\n\nMit freundlichen Grüßen\nBjörn Exämpelmann",
  )
  // The same address in the HTML and in the text is one link, with the text the HTML shows.
  assert.deepEqual(parsed.links, [{ url: "https://datenschutz.beispiel-firma.example/bestaetigen?id=77&lang=de", text: "Anfrage bestätigen" }])
})

test("auto submitted: Auto-Submitted other than no, X-Autoreply, X-Autorespond, Precedence auto_reply, bulk or junk", async () => {
  const cases = [
    [{}, false],
    [{ "Auto-Submitted": "no" }, false],
    [{ "Auto-Submitted": "auto-generated" }, true],
    [{ "Auto-Submitted": "auto-replied; owner-email=\"help@example.net\"" }, true],
    [{ "X-Autoreply": "yes" }, true],
    [{ "X-Autorespond": "Out of office" }, true],
    [{ Precedence: "auto_reply" }, true],
    [{ Precedence: "bulk" }, true],
    [{ Precedence: "junk" }, true],
    [{ Precedence: "list" }, false],
  ]
  for (const [headers, expected] of cases) {
    const parsed = await parseRawMessage(mail(headers))
    assert.equal(parsed.autoSubmitted, expected, JSON.stringify(headers))
  }
  assert.equal(autoSubmittedFrom((name) => ({ "auto-submitted": "Auto-Replied" })[name]), true)
  assert.equal(autoSubmittedFrom(() => undefined), false)
})

test("no false bounces: an Undeliverable subject from a person, or a successful delivery report", async () => {
  const fromPerson = await parseRawMessage(mail({ Subject: "Undeliverable: your parcel" }))
  assert.deepEqual([fromPerson.isBounce, fromPerson.failedRecipients, fromPerson.bounceReason], [false, [], null])

  const delivered = await parseRawMessage(
    [
      "From: Mail Delivery System <MAILER-DAEMON@mail.example.net>",
      "To: alex.examplestone@example.com",
      "Subject: Successful Mail Delivery Report",
      'Content-Type: multipart/report; report-type=delivery-status; boundary="b1"',
      "",
      "--b1",
      "Content-Type: text/plain",
      "",
      "Your message was delivered.",
      "--b1",
      "Content-Type: message/delivery-status",
      "",
      "Reporting-MTA: dns; mail.example.net",
      "",
      "Final-Recipient: rfc822; privacy@vendor.example",
      "Action: delivered",
      "Status: 2.0.0",
      "",
      "--b1--",
    ].join("\n"),
  )
  assert.equal(delivered.isBounce, false)
  assert.deepEqual(delivered.failedRecipients, [])
})

test("the limits: text at most 20000 characters, at most 200 links, a reason at most 300 characters", async () => {
  // A link at the very end of a long mail is still found, though the text is cut.
  const long = await parseRawMessage(mail({}, `${"word ".repeat(6000)}\nConfirm here: https://vendor.example/confirm?t=1`))
  assert.equal(MAX_TEXT_LENGTH, 20_000)
  assert.equal(long.text.length, MAX_TEXT_LENGTH)
  assert.deepEqual(long.links, [{ url: "https://vendor.example/confirm?t=1", text: "" }])

  const many = await parseRawMessage(mail({}, Array.from({ length: 250 }, (_, i) => `https://vendor.example/page/${i}`).join("\n")))
  assert.equal(MAX_LINKS, 200)
  assert.equal(many.links.length, MAX_LINKS)
  assert.equal(many.links[0].url, "https://vendor.example/page/0")

  const bounce = await parseRawMessage(
    mail({ From: "Mail Delivery System <mailer-daemon@mail.example.net>", Subject: "Mail delivery failed", "X-Failed-Recipients": "privacy@vendor.example" }, `5.1.1 ${"x".repeat(500)}`),
  )
  assert.equal(bounce.isBounce, true)
  assert.equal(MAX_REASON_LENGTH, 300)
  assert.equal(bounce.bounceReason.length, MAX_REASON_LENGTH)
})

test("a missing or unreadable Date gives null, not the time of reading", async () => {
  assert.equal((await parseRawMessage(mail({}))).date, null)
  assert.equal((await parseRawMessage(mail({ Date: "sometime next week" }))).date, null)
  assert.equal((await parseRawMessage(mail({ Date: "Fri, 11 Dec 2026 10:00:00 +0200" }))).date, "2026-12-11T08:00:00.000Z")
})

test("a mail without From, To or Message-ID still gives the full shape", async () => {
  const parsed = await parseRawMessage("Subject: bare\n\nNothing else.")
  assert.deepEqual(parsed.from, { name: "", address: "" })
  assert.deepEqual(parsed.to, [])
  assert.equal(parsed.messageId, null)
  assert.equal(parsed.text, "Nothing else.")
  await assert.rejects(() => parseRawMessage(null), TypeError)
  await assert.rejects(() => parseRawMessage({ raw: "x" }), TypeError)
})

test("helpers: Message-IDs, header blocks and delivery reports", () => {
  assert.equal(stripAngle("<abc@Example.net>"), "abc@Example.net")
  assert.equal(stripAngle("  abc@example.net  "), "abc@example.net")
  assert.equal(stripAngle("<a@example.net> (sent by the help desk)"), "a@example.net")
  assert.equal(stripAngle(["<first@example.net>", "<second@example.net>"]), "first@example.net")
  assert.equal(stripAngle(""), null)
  assert.equal(stripAngle(undefined), null)

  assert.deepEqual(messageIds("<a@example.net>\n <b@example.net> <a@example.net>"), ["a@example.net", "b@example.net"])
  assert.deepEqual(messageIds(["<a@example.net>", "<c@example.net>"]), ["a@example.net", "c@example.net"])
  assert.deepEqual(messageIds("plain@example.net other@example.net"), ["plain@example.net", "other@example.net"])
  assert.deepEqual(messageIds(undefined), [])

  const block = parseHeaderBlock("Message-ID:\n <id@example.net>\nReceived: one\nReceived: two\n\tfolded\nnot a header line\n\nBody: ignored")
  assert.deepEqual(block.get("message-id"), ["<id@example.net>"])
  assert.deepEqual(block.get("received"), ["one", "two folded"])
  assert.equal(block.has("body"), false)

  const report = parseDeliveryStatus(
    [
      "Reporting-MTA: dns; mx.example.net",
      "X-Original-Message-ID: <orig@example.com>",
      "",
      "Final-Recipient: RFC822; <Gone@Vendor.example>",
      "Status: 5.2.1",
      "Diagnostic-Code: smtp; 550 5.2.1 mailbox disabled",
      "",
      "Final-Recipient: rfc822; slow@vendor.example",
      "Action: delayed",
      "Status: 4.4.7",
    ].join("\r\n"),
  )
  assert.equal(report.originalMessageId, "orig@example.com")
  assert.deepEqual(report.recipients, [
    // No Action field: a 5.x.x status means it failed.
    { address: "gone@vendor.example", action: "", status: "5.2.1", diagnostic: "550 5.2.1 mailbox disabled", failed: true, delayed: false },
    { address: "slow@vendor.example", action: "delayed", status: "4.4.7", diagnostic: "", failed: false, delayed: true },
  ])
})

test("helpers: HTML to text, entities and links", () => {
  assert.equal(
    htmlToText("<html><head><title>T</title><style>p{}</style></head><body><p>One\n  line</p><p>Two<br>lines &amp; more</p><script>x()</script><!-- note --></body></html>"),
    "One line\n\nTwo\nlines & more",
  )
  assert.equal(htmlToText("<table><tr><td>a</td><td>b</td></tr></table>"), "a b")
  assert.equal(decodeEntities("&Auml;&szlig;&nbsp;&#246;&#x00E9;&euro;&unknown;"), "Äß\u00a0öé€&unknown;")
  // Without the semicolon nothing is decoded, so a bare & in a link stays as it is.
  assert.equal(decodeEntities("?a=1&copy=2"), "?a=1&copy=2")

  assert.deepEqual(
    htmlLinks(
      '<a href="https://a.example/x?y=1&amp;z=2">A</a> <a href=\'http://b.example/\'><img src="cid:1" alt="Open"></a> <a href=https://c.example/q>C</a> <a href="mailto:x@example.net">mail</a> <a href="ftp://d.example/">ftp</a> <a name="top">no link</a>',
    ),
    [
      { url: "https://a.example/x?y=1&z=2", text: "A" },
      { url: "http://b.example/", text: "Open" },
      { url: "https://c.example/q", text: "C" },
    ],
  )
  assert.deepEqual(textLinks("See https://a.example/x. Or (https://b.example/wiki_(page)), or <https://c.example/>!"), [
    { url: "https://a.example/x", text: "" },
    { url: "https://b.example/wiki_(page)", text: "" },
    { url: "https://c.example/", text: "" },
  ])
})
