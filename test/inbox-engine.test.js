// The answers: which provider a mail belongs to, what it means, what the tool
// does next, and the fixed follow up texts. No network: the messages are plain
// objects in the shape src/inbox/parse.js returns. Every company and address
// here is invented (example.net and friends).

import assert from "node:assert/strict"
import { test } from "node:test"
import { urlIsTrusted } from "../src/forms/trust.js"
import { RULES_VERSION, buildClassifyInput, classifyByRules, classifyReply, looksLikeRequestMail, pickActionLink, pickFormLink, redactPerson, stripQuoted, validateClassification } from "../src/inbox/classify.js"
import { decide, messageKey, providerStates } from "../src/inbox/engine.js"
import { buildMatcher, providerMailDomains } from "../src/inbox/match.js"
import { MAX_REPLIES_PER_PROVIDER, buildReplyMail, replyAddress } from "../src/inbox/replies.js"
import { buildPlan } from "../src/plan.js"
import { PERSON, personSecrets, provider } from "./support/helpers.js"

const QUOTED = "\n\nOn Fri, 11 Dec 2026 10:32:53 GMT Alex Examplestone wrote:\n> Dear privacy team,\n> I ask you to erase all personal data. Please verify your identity and use the form.\n"

function msg(overrides = {}) {
  return {
    mailbox: "INBOX",
    uid: 1,
    messageId: "answer-1@vendor.example.net",
    inReplyTo: null,
    references: [],
    from: { name: "Privacy", address: "privacy@alpha.example.net" },
    to: ["alex.examplestone@example.com"],
    subject: "Re: Request to erase my personal data under Article 17 GDPR",
    date: "2026-12-11T10:35:00.000Z",
    text: "",
    links: [],
    isBounce: false,
    failedRecipients: [],
    bounceReason: null,
    bouncedMessageId: null,
    autoSubmitted: false,
    ...overrides,
  }
}

const PROVIDERS = [
  provider({ slug: "alpha", name: "Alpha Data", privacyEmail: "privacy@alpha.example.net", trustedDomains: ["alpha.example.net"] }),
  provider({ slug: "beta", name: "Beta Leads", channel: "both", privacyEmail: "privacy@beta.example.net", formUrl: "https://beta.example.net/opt-out", trustedDomains: ["beta.example.net"] }),
  provider({ slug: "gamma", name: "Gamma", privacyEmail: "privacy@gamma.example.net", trustedDomains: ["gamma.example.net"] }),
]
const SENT = [
  { status: "sent", slug: "alpha", to: "privacy@alpha.example.net", messageId: "<req-alpha@mail.example.com>", at: "2026-12-11T10:30:00.000Z" },
  { status: "sent", slug: "beta", to: "privacy@beta.example.net", messageId: "<req-beta@mail.example.com>", at: "2026-12-11T10:31:00.000Z" },
  { status: "sent", test: true, slug: "test", to: "alex.examplestone@example.com", messageId: "<test@mail.example.com>", at: "2026-12-11T10:29:00.000Z" },
]
const matcher = () => buildMatcher({ sentEntries: SENT, providers: PROVIDERS })
const plan = () => buildPlan(PERSON, PROVIDERS)

test("a mail is tied to its provider by thread, by bounce and by sender domain", () => {
  const m = matcher()
  assert.deepEqual(m.match(msg({ inReplyTo: "req-alpha@mail.example.com" })), { slug: "alpha", via: "reply" })
  assert.deepEqual(m.match(msg({ from: { name: "", address: "bot@help.zendesk.example.org" }, references: ["x@y", "req-beta@mail.example.com"] })), { slug: "beta", via: "reply" })
  assert.deepEqual(m.match(msg({ isBounce: true, from: { name: "", address: "mailer-daemon@googlemail.com" }, failedRecipients: ["privacy@beta.example.net"] })), { slug: "beta", via: "bounce" })
  assert.deepEqual(m.match(msg({ isBounce: true, from: { name: "", address: "postmaster@x.example.org" }, bouncedMessageId: "req-alpha@mail.example.com" })), { slug: "alpha", via: "bounce" })
  assert.deepEqual(m.match(msg({ from: { name: "", address: "support@tickets.alpha.example.net" } })), { slug: "alpha", via: "sender" })
  // Before the request went out, a mail from the same company is not an answer.
  assert.equal(m.match(msg({ from: { name: "", address: "news@alpha.example.net" }, date: "2026-12-01T08:00:00.000Z" })), null)
  // A provider nothing was sent to, and a stranger.
  assert.equal(m.match(msg({ from: { name: "", address: "privacy@gamma.example.net" } })), null)
  assert.equal(m.match(msg({ from: { name: "", address: "someone@unrelated.example.org" } })), null)
  assert.equal(m.earliestContact().toISOString(), "2026-12-11T10:30:00.000Z")
})

test("only mails that can belong to a request are read in full", () => {
  const m = matcher()
  // A privacy service answers for the company: its sender name holds the company's own domain.
  const service = { from: { name: "Privacy Team at alpha.example.net", address: "noreply@privacy-service.example.org" }, date: "2026-12-11T12:00:00.000Z" }
  assert.equal(m.isCandidate(service), true)
  assert.deepEqual(m.match(msg(service)), { slug: "alpha", via: "name" })
  assert.equal(m.isCandidate({ ...service, from: { ...service.from, address: "somebody@gmail.com" } }), false)
  assert.equal(m.isCandidate({ ...service, from: { ...service.from, name: "Privacy Team at notalpha.example.net" } }), false)
  assert.equal(m.isCandidate({ inReplyTo: "<req-alpha@mail.example.com>", from: { address: "a@b.example.org" } }), true)
  assert.equal(m.isCandidate({ from: { address: "mailer-daemon@googlemail.com" } }), true)
  assert.equal(m.isCandidate({ from: { address: "x@y.example.org" }, contentType: "multipart/report; report-type=delivery-status" }), true)
  assert.equal(m.isCandidate({ from: { address: "ticket@beta.example.net" }, date: "2026-12-11T12:00:00.000Z" }), true)
  assert.equal(m.isCandidate({ from: { address: "friend@example.org" }, subject: "Lunch?", date: "2026-12-11T12:00:00.000Z" }), false)
  assert.equal(m.isCandidate({ from: { address: "deals@shop.example.org" }, date: "2026-12-11T12:00:00.000Z" }), false)
})

test("a public mail service and a shared form host never count as a provider's domain", () => {
  assert.deepEqual(providerMailDomains(provider({ privacyEmail: "smallvendor@gmail.com", trustedDomains: ["smallvendor.example.net", "forms.gle/abc", "privacyportal.onetrust.com/webform/x"] })), ["smallvendor.example.net"])
})

test("the quoted request under an answer is not read as the answer", () => {
  assert.equal(stripQuoted(`Hi,\nWe removed you.${QUOTED}`), "Hi,\nWe removed you.")
  assert.equal(stripQuoted("Line one\n\n-----Original Message-----\nFrom: x\nplease verify your identity"), "Line one")
  assert.equal(stripQuoted("Answer\n\nFrom: Alex\nSent: Friday\nold text"), "Answer")
})

test("the rules recognise the common answers", () => {
  const cases = [
    ["done", "Hi, Thanks for reaching out. We have added a@example.com and b@example.org to our suppression list, so they will no longer be returned in search results."],
    ["done", "Your personal data has been deleted from our systems."],
    ["done", "We have processed your request and your profile was removed."],
    ["no_data", "We could not find any records matching the details you provided."],
    ["no_data", "We do not hold any personal data about you."],
    ["use_form", "Thanks for contacting Privacy Support. We've received your email. The fastest way to make a request: Remove your profile: Submit the Removal form."],
    ["use_form", "To remove your page, please submit it with this short form: https://vendor.example.net/remove-my-data"],
    ["needs_identity", "Before we can proceed, please send a copy of your passport or another government-issued ID."],
    ["needs_details", "Could you let us know which email address you would like us to remove?"],
    ["refused", "We are unable to process your request because the data is publicly available."],
    ["acknowledged", "Guten Tag, hiermit bestätigen wir Ihnen den Eingang Ihrer Datenschutzanfrage. Diese wird schnellstmöglich bearbeitet."],
    ["acknowledged", "We acknowledge receipt of your request and will respond within 30 days."],
    ["other", "Our winter sale starts today. Save 25 percent on every plan."],
  ]
  for (const [category, text] of cases) assert.equal(classifyByRules(msg({ text: text + QUOTED })).category, category, text)
  assert.equal(classifyByRules(msg({ isBounce: true })).category, "bounce")
})

test("a confirmation mail needs a link, and the right link is picked", () => {
  const links = [
    { url: "https://vendor.example.net/privacy-policy", text: "Privacy policy" },
    { url: "https://vendor.example.net/dr/continue?token=abc", text: "Continue your data-removal request" },
    { url: "https://vendor.example.net/unsubscribe?u=1", text: "Unsubscribe" },
  ]
  const text = "Hello, Use the link below to verify your email address and manage your request to remove your personal data."
  const c = classifyByRules(msg({ text, links }))
  assert.deepEqual([c.category, c.linkIndex], ["verify_link", 1])
  // The same words without any link cannot be a confirmation step.
  assert.notEqual(classifyByRules(msg({ text, links: [] })).category, "verify_link")
  assert.equal(pickActionLink([{ url: "http://vendor.example.net/confirm", text: "Confirm" }]), null)
})

test("a newsletter from a provider's domain is not treated as an answer", () => {
  assert.equal(looksLikeRequestMail(msg({ subject: "New features this month", text: "Try our new dashboards." })), false)
  assert.equal(looksLikeRequestMail(msg({ subject: "Your privacy request", text: "We received it." })), true)
  assert.equal(looksLikeRequestMail(msg({ subject: "Ihre Anfrage", text: "Eingang Ihrer Datenschutzanfrage" })), true)
})

test("the model never gets the person's own details, and no link tokens", () => {
  const text = `Dear ${PERSON.firstName} ${PERSON.lastName}, we found ${PERSON.emails[0]} and ${PERSON.emails[1]}, phone ${PERSON.phone}, at ${PERSON.company}. Profile: ${PERSON.linkedinUrl}`
  const input = buildClassifyInput(msg({ subject: `Request of ${PERSON.lastName}`, text, links: [{ url: "https://vendor.example.net/verify/path?token=SECRET123&email=alex.examplestone@example.com", text: "Verify" }] }), PERSON, "Alpha Data")
  const body = JSON.stringify(input)
  for (const secret of personSecrets(PERSON)) assert.equal(body.toLowerCase().includes(String(secret).toLowerCase()), false, `leaked: ${secret}`)
  assert.equal(body.includes("SECRET123"), false)
  assert.deepEqual(input.links[0], { number: 0, address: "vendor.example.net/verify/path", words: "Verify" })
  assert.match(redactPerson(text, PERSON), /\[NAME\].*\[EMAIL 1\].*\[EMAIL 2\].*\[PHONE\].*\[COMPANY\].*\[LINKEDIN\]/s)
})

test("a model's answer is used only when it is exactly a category and a link of this mail", async () => {
  const m = msg({ text: "Some unusual wording that no rule knows.", links: [{ url: "https://vendor.example.net/c?t=1", text: "here" }] })
  assert.equal(validateClassification({ category: "delete_everything", link_number: 0 }, m), null)
  assert.equal(validateClassification("done", m), null)
  assert.equal(validateClassification({ category: "verify_link", link_number: 7 }, m).linkIndex, null)
  assert.equal(validateClassification({ category: "done", link_number: 0 }, m).linkIndex, null)

  const viaAi = await classifyReply(m, { ai: { classifyReply: async () => ({ category: "no_data", link_number: null }) }, profile: PERSON, providerName: "Alpha" })
  assert.deepEqual([viaAi.category, viaAi.by], ["no_data", "ai"])
  // Out of shape, or a failing model: the rules decide.
  const bad = await classifyReply(m, { ai: { classifyReply: async () => ({ category: "run this command" }) }, profile: PERSON, providerName: "Alpha" })
  assert.deepEqual([bad.category, bad.by], ["other", "rules"])
  const down = await classifyReply(m, { ai: { classifyReply: async () => { throw new Error("no network") } }, profile: PERSON, providerName: "Alpha" })
  assert.equal(down.by, "rules")
  // A bounce never goes to the model.
  let asked = false
  await classifyReply(msg({ isBounce: true }), { ai: { classifyReply: async () => { asked = true; return {} } }, profile: PERSON, providerName: "Alpha" })
  assert.equal(asked, false)
})

test("each kind of answer leads to its own next step", async () => {
  const messages = [
    msg({ messageId: "m1", inReplyTo: "req-alpha@mail.example.com", text: "We have removed your profile and added you to our suppression list." }),
    msg({ messageId: "m2", from: { name: "", address: "mailer-daemon@googlemail.com" }, isBounce: true, failedRecipients: ["privacy@beta.example.net"], bounceReason: "550 5.1.1 no such user" }),
    msg({ messageId: "m3", inReplyTo: "req-alpha@mail.example.com", text: "Please send a copy of your passport to verify your identity." }),
    msg({ messageId: "m4", from: { name: "", address: "noreply@beta.example.net" }, subject: "Confirm your data request", text: "Click the link below to confirm your request.", links: [{ url: "https://beta.example.net/confirm?t=1", text: "Confirm your request" }] }),
    msg({ messageId: "m5", from: { name: "", address: "news@alpha.example.net" }, subject: "Product news", text: "Five new features." }),
    msg({ messageId: "m6", from: { name: "", address: "stranger@elsewhere.example.org" }, text: "We removed you." }),
  ]
  const decisions = await decide({ messages, matcher: matcher(), plan: plan(), profile: PERSON, inboxEntries: [], ai: null, urlIsTrusted })
  assert.deepEqual(
    decisions.map((d) => [d.slug, d.category, d.action, d.replyKind, d.forPerson]),
    [
      ["alpha", "done", "none", null, false],
      ["beta", "bounce", "mark_bounced", null, false],
      ["alpha", "needs_identity", "reply", "needs_identity", false],
      ["beta", "verify_link", "open_link", null, false],
    ],
  )
  assert.equal(decisions[3].link, "https://beta.example.net/confirm?t=1")
})

test("an answer is handled once, and a provider gets a follow up of each kind once", async () => {
  const ask = (id) => msg({ messageId: id, inReplyTo: "req-alpha@mail.example.com", text: "Please send a copy of your ID card." })
  const first = await decide({ messages: [ask("a1"), ask("a2")], matcher: matcher(), plan: plan(), profile: PERSON, inboxEntries: [], ai: null, urlIsTrusted })
  assert.deepEqual(first.map((d) => [d.action, d.forPerson]), [["reply", false], ["none", true]])

  const log = [
    { key: messageKey(ask("a1")), slug: "alpha", category: "needs_identity", action: "reply", replyKind: "needs_identity", result: "sent" },
    { key: "id:other", slug: "alpha", category: "needs_details", action: "reply", replyKind: "needs_details", result: "sent" },
  ]
  const again = await decide({ messages: [ask("a1"), msg({ messageId: "a3", inReplyTo: "req-alpha@mail.example.com", text: "Please use our web form to submit the request." })], matcher: matcher(), plan: plan(), profile: PERSON, inboxEntries: log, ai: null, urlIsTrusted })
  // a1 is known; a3 asks for a form, alpha has none, and the two follow ups are used up.
  assert.equal(again.length, 1)
  assert.deepEqual([again[0].category, again[0].action, again[0].forPerson], ["use_form", "none", true])
  assert.equal(MAX_REPLIES_PER_PROVIDER, 2)
})

test("a provider that asks for its form gets the form when it has one, else the text that the mail stands", async () => {
  const wantForm = (slug) => msg({ messageId: `f-${slug}`, inReplyTo: `req-${slug}@mail.example.com`, text: "Please submit your request through our web form." })
  const decisions = await decide({ messages: [wantForm("alpha"), wantForm("beta")], matcher: matcher(), plan: plan(), profile: PERSON, inboxEntries: [], ai: null, urlIsTrusted })
  assert.deepEqual(decisions.map((d) => [d.slug, d.action, d.replyKind]), [["alpha", "reply", "use_form"], ["beta", "send_form", null]])
})

test("a follow up answers in the provider's thread with a fixed text and the person's details", () => {
  const item = plan().find((i) => i.provider.slug === "alpha")
  const answer = msg({ messageId: "ticket-9@alpha.example.net", references: ["req-alpha@mail.example.com"], from: { name: "Desk", address: "desk@alpha.example.net" }, subject: "Re: Request to erase my personal data under Article 17 GDPR" })
  const mail = buildReplyMail({ profile: PERSON, item, kind: "needs_identity", message: answer, fromAddress: PERSON.emails[0] })
  assert.equal(mail.to, "desk@alpha.example.net")
  assert.equal(mail.subject, "Re: Request to erase my personal data under Article 17 GDPR")
  assert.equal(mail.headers["In-Reply-To"], "<ticket-9@alpha.example.net>")
  assert.equal(mail.headers.References, "<req-alpha@mail.example.com> <ticket-9@alpha.example.net>")
  assert.match(mail.text, /Dear Alpha Data privacy team/)
  assert.match(mail.text, /I do not send a copy of an identity document/)
  assert.match(mail.text, /Article 12\(6\)/)
  assert.match(mail.text, /alex\.examplestone@example\.com, alex@example\.org/)
  assert.doesNotMatch(mail.text, /\{[a-z_]+\}/)
  // No dash is used as punctuation in any follow up text.
  for (const kind of ["use_form", "needs_identity", "needs_details", "confirm_erasure"]) {
    const m = buildReplyMail({ profile: PERSON, item, kind, message: answer, fromAddress: PERSON.emails[0] })
    assert.doesNotMatch(m.text, /[–—]| - /)
  }
  // An address nobody reads: the follow up goes to the privacy address.
  assert.equal(replyAddress(msg({ from: { name: "", address: "no-reply@alpha.example.net" } }), item.provider), "privacy@alpha.example.net")
  assert.equal(replyAddress(msg({ from: { name: "", address: "mailer-daemon@x.example.org" } }), provider({ privacyEmail: null })), null)
  // A provider outside the GDPR area with a person outside it gets the text without articles.
  const plain = buildReplyMail({ profile: PERSON, item: { ...item, textKind: "plain" }, kind: "use_form", message: answer, fromAddress: PERSON.emails[0] })
  assert.doesNotMatch(plain.text, /Article/)
})

test("the state of a provider follows its answers, and a final word stays final", () => {
  const states = providerStates([
    { slug: "alpha", category: "acknowledged", note: "received", at: "1" },
    { slug: "alpha", category: "done", note: "removed", at: "2" },
    { slug: "alpha", category: "acknowledged", note: "ticket robot", at: "3" },
    { slug: "beta", category: "verify_link", result: "untrusted", forPerson: true, note: "the link led elsewhere", at: "4" },
    { slug: "gamma", category: "bounce", note: "dead", at: "5" },
  ])
  assert.equal(states.get("alpha").state, "done")
  assert.equal(states.get("beta").state, "needs_you")
  assert.equal(states.get("gamma").state, "bounced")
})

// The answers of a real first run, reworded with invented names. Each one was read wrongly or not at all before.
const FIRST_RUN = {
  deletedAndSuppressed: "Hello Alex,\n\nThank you for your message of December 11, 2026.\n\nWe have no personal data linked to the email address you wrote from (alex.examplestone@example.com): any data linked to it is deleted and on our suppression list, so it will not be added again. Any data linked to the other details you mentioned (alex@example.org and a.examplestone@example.net) is also deleted and on our suppression list.\n\nIf you would like the details of a deletion for another email address, please write to us from that address.",
  nothingFound: "Good morning,\n\nIn response to your inquiry, and following the checks carried out on the basis of the information and identifying details provided in your email, we would like to inform you that we have been unable to locate any records or information associated with those details in our systems.\n\nKind regards",
  notCollected: "Hello,\n\nAlpha group does not collect or source personally identifiable of your country of residence. Therefore, Alpha companies worldwide do not have any personal data or information responsive to your request.\n\nKind Regards,\nAlpha Privacy Team\n\nThis message contains information which may be confidential and privileged. If you have received the message in error, please advise the sender by reply e-mail, and delete the message.",
  dutchWillLook: "Ha Alex,\n\nDank voor je bericht. We verkopen bedrijfsprofielen en leveren in tegenstelling tot onze concurrenten geen persoonsgegevens in onze datasets. Je zou wel in ons CRM voor kunnen komen. Ik zal dit laten onderzoeken en laten verwijderen als dit zo is.\n\nMooie dag!\n\nOp vr 11 dec 2026 om 11:40 schreef Alex Examplestone <alex.examplestone@example.com>:\n> Under Article 17 of the GDPR I ask you to erase my data. Please confirm your identity and use the form.\n",
  receipt: "Dear Sir or Madam,\n\nWe acknowledge receipt of your request and confirm that it has been received successfully. We will respond to your request within the applicable legal timeframe. Thank you for your patience.",
  secure: "Luottamuksellinen / Konfidentiell / Confidential\n\nAvaa viesti / Öppna meddelandet / Open message\n\nOlet saanut luottamuksellisen viestin Alpha Oy:ltä. Pääset lukemaan viestin yllä olevasta linkistä.\n\nYou’ve received a secure e-mail message from Alpha Oy. The message is encrypted and stored on our server for 30 days onwards, then it will be deleted. When you click the link above the message will be displayed in a browser.",
  approved: "Your data removal request was approved.\n\nRequest #221, filed under alex.examplestone@example.com.\n\nDecision log\n2026-12-13 · PENDING → APPROVED\n\nReply to this email if any of this is wrong.",
  spanishAsksMore: "Estimado Sr. Examplestone:\n\nHemos recibido su solicitud relativa a la retirada de datos personales, que ha quedado registrada con la referencia [CAS0000001].\n\nPara localizar de forma precisa la información y evitar actuar sobre datos de otra persona con un nombre coincidente, indíquenos al menos uno de los siguientes elementos: la URL, la sociedad y el cargo al que se refiere, o cualquier otro dato que permita identificar el registro.\n\nSi surgieran dudas razonables sobre su identidad, solicitaremos únicamente la información adicional imprescindible.\n\nAtentamente,\nCustomer Service Department\n\nDe: Alex Examplestone <alex.examplestone@example.com>\nEnviado: viernes, 11 de diciembre de 2026 11:37\nPara: Privacy <privacy@alpha.example.net>\nAsunto: Request to erase my personal data under Article 17 GDPR\n\nUnder Article 17 of the GDPR I ask you to erase my data. Your data has been deleted? Please verify your identity.",
}

test("the answers of a real first run are read for what they say", () => {
  const kind = (text, extra = {}) => classifyByRules(msg({ text, ...extra })).category
  assert.equal(kind(FIRST_RUN.deletedAndSuppressed), "done")
  // It names "another email address", but says the other details are deleted too: nothing is left to send.
  assert.equal(classifyByRules(msg({ text: FIRST_RUN.deletedAndSuppressed }), { emails: PERSON.emails, mailbox: PERSON.emails[0] }).category, "done")
  assert.equal(kind(FIRST_RUN.nothingFound), "no_data")
  assert.equal(kind(FIRST_RUN.notCollected), "no_data")
  assert.equal(kind(FIRST_RUN.dutchWillLook), "acknowledged")
  assert.equal(kind(FIRST_RUN.receipt), "acknowledged")
  assert.equal(kind(FIRST_RUN.approved, { subject: "Your data removal request — approved" }), "done")
  assert.equal(kind(FIRST_RUN.spanishAsksMore, { subject: "RV: [CAS0000001] Request to erase my personal data under Article 17 GDPR" }), "needs_details")
  // The quoted request under a Spanish or Dutch answer is not read as the answer.
  assert.ok(!stripQuoted(FIRST_RUN.spanishAsksMore).includes("Under Article 17"))
  assert.ok(!stripQuoted(FIRST_RUN.dutchWillLook).includes("Under Article 17"))
  // "Deleted once you ..." is a condition, not a confirmation.
  assert.notEqual(kind("Your data is deleted once you complete the steps we will send you. We need more information: please provide your full name."), "done")
})

test("a secure message notice is left for the person, and its link is never taken for a confirmation link", async () => {
  const secure = msg({
    from: { name: "", address: "privacy@alpha.example.net" },
    text: FIRST_RUN.secure,
    links: [{ url: "https://mail.alpha.example.net/message.cgi?token", text: "Avaa viesti / Öppna meddelandet / Open message" }],
  })
  assert.equal(classifyByRules(secure).category, "secure_message")
  // A model that reads "click the link" as a confirmation does not get its way.
  const ai = { classifyReply: async () => ({ category: "verify_link", link_number: 0 }) }
  const [d] = await decide({ messages: [secure], matcher: matcher(), plan: plan(), profile: PERSON, inboxEntries: [], ai, urlIsTrusted })
  assert.deepEqual([d.slug, d.category, d.action, d.link, d.forPerson], ["alpha", "secure_message", "none", null, true])
  assert.match(d.note, /open the mail from privacy@alpha\.example\.net in your inbox/)
  assert.equal(providerStates([{ slug: "alpha", category: d.category, forPerson: d.forPerson, note: d.note, at: "2026-12-11T11:00:00.000Z" }]).get("alpha").state, "needs_you")
  assert.deepEqual(validateClassification({ category: "secure_message", link_number: 0 }, secure), { category: "secure_message", linkIndex: null, by: "ai", summary: "sent a secure message that only opens on their own site" })
  // A confidentiality footer is not a secure message.
  assert.notEqual(classifyByRules(msg({ text: FIRST_RUN.notCollected })).category, "secure_message")
})

test("an answer from a second domain of the provider closes the request", async () => {
  const providers = [provider({ slug: "delta", name: "Delta Data", channel: "form", privacyEmail: "info@delta.example.net", formUrl: "https://app.delta.example.net/opt-out", trustedDomains: ["delta.example.net", "delta-mail.example.org"] })]
  const m = buildMatcher({ sentEntries: [], formEntries: [{ slug: "delta", outcome: "submitted", at: "2026-12-11T10:38:00.000Z" }], providers })
  const approved = msg({ messageId: "approved-1@delta-mail.example.org", from: { name: "Delta", address: "support@notify.delta-mail.example.org" }, subject: "Your data removal request — approved", date: "2026-12-13T11:31:00.000Z", text: FIRST_RUN.approved })
  assert.equal(m.isCandidate({ from: approved.from, date: approved.date, references: [] }), true)
  const [d] = await decide({ messages: [approved], matcher: m, plan: buildPlan(PERSON, providers), profile: PERSON, inboxEntries: [], ai: null, urlIsTrusted })
  assert.deepEqual([d.slug, d.category, d.via, d.action, d.forPerson], ["delta", "done", "sender", "none", false])
})

// Answers of the second real run, reworded, with invented names.
const SECOND_RUN = {
  ticketReceived: "Your request (22815) has been received and is being reviewed by our support staff.\n\nTo add additional comments, reply to this email.",
  ticketUpdated: "##- Please type your reply above this line -##\n\nYour request (2854251) has been updated. To add additional comments, reply to this email.\n\nThis email is a service from Alpha Support Center.",
  ticketCreated: 'Dear Alex Examplestone,\n\nYour ticket has been created with the ticket ID 422128 and subject "Request to erase my personal data under Article 17 GDPR"\n\nSomeone from our customer service team will review it and respond shortly.',
  germanReceipt: "Guten Tag,\n\nin vorbezeichneter Angelegenheit bestätigen wir den Eingang Ihres Anliegens.\n\nAktuell besteht ein hohes Anfrageaufkommen, wodurch es zu zeitlichen Verzögerungen kommen kann.\n\nWir werden uns schnellstmöglich um Ihr Anliegen kümmern und danken insoweit für Ihre Geduld.",
  italianIdentity: "Buongiorno\n\nper poter procedere con l'istruttoria della Sua richiesta, è necessario che ci trasmetta nuovamente l'istanza debitamente sottoscritta oppure che la invii tramite una casella di posta elettronica certificata (PEC) a Lei intestata, allegando copia di un documento di identità in corso di validità e del codice fiscale.",
  legitimateGrounds: "Hi there,\n\nThank you for contacting Alpha Check. We have handled your request as an objection to the processing of your personal data and a request for erasure.\n\nThe right to erasure is not an absolute right. Having considered the circumstances you have provided as part of your request, we have concluded that there remain legitimate grounds for continuing to process this information.",
  companyNumber: "Geachte heer/mevrouw,\n\nHartelijk dank voor uw bericht. Alpha is een zogenoemd handelsinformatiebureau.\n\nHeeft u een onderneming? Dan verzoeken wij u vriendelijk uw KvK-nummer aan ons door te geven.\n\nWanneer u geen onderneming heeft, beschikt Alpha niet over gegevens van u. Alpha beschikt uitsluitend over gegevens van organisaties die zijn ingeschreven in het Handelsregister.\n\nDear Sir or Madam,\n\nDo you have a company? Then we kindly ask you to provide your Chamber of Commerce number. If you do not have a company, Alpha does not have any data about you.",
  fromThatAddress: "Dear Sender,\n\nOur systems do not collect personal email domains. Consequently, we hold no active consumer records matching your personal identifier.\n\nIf your inquiry relates to a business email address, please re-submit your request from that corporate email account so we can verify your identity and process your request promptly.",
  onlyThisAddress: "Hi,\n\nWe would like to kindly inform you that we found no record of an account nor collected data associated with the email address you provided (alex.examplestone@example.com). If you require information regarding other email addresses you may own, we ask that you please contact us directly using those addresses.",
  confirmElsewhere: "Hello,\n\nWe are writing to confirm that we will honor your requests. Please note that you will be getting an email for this from our system on alex@example.org. It will require you to confirm that you want to proceed.",
  optionalPortal: "Hello,\n\nThank you for contacting the Alpha Privacy Team. Please take this as an acknowledgement that we have received your email and that we are initiating your request. We also encourage you to consider submitting your request through our Privacy Centre. There is no need to resubmit your request nor a requirement to use this system. If you have already submitted a request through the Privacy Centre and want to add to it, please use your confirmation email.",
  optionalSuppression: "Hello,\n\nWe acknowledge receipt of your email regarding your personal data. We will respond to your request within one month of receipt.\n\nIf you wish, you may already add your details to our suppression list using the form below. Once submitted, this prevents any future lookup relating to you.",
  mustUseForm: "Hello,\n\nThank you for contacting Beta.\n\nPlease fill out our privacy Request Removal form at https://beta.example.net/request-removal if you would like to opt-out from our database.",
}
/** The same text as a mail program sends it: cut into short lines in the middle of a sentence. */
const wrapped = (text) => text.replace(/(.{1,60})( |$)/g, "$1\n").trim()
const PARTIAL = "Hello Alex,\n\nThere is no Alpha page about you. All three email addresses are on our do-not-contact list, so you will not receive marketing emails from us.\n\nThis email covers our public pages and our marketing emails only. It does not confirm the other points in your message."
const MAILBOX = PERSON.emails[0]
const withMailbox = { emails: PERSON.emails, mailbox: MAILBOX }

test("real second run answers: receipts with a ticket number, identity, refusal and a question are told apart", () => {
  const kind = (text, person) => classifyByRules(msg({ text }), person).category
  assert.equal(kind(SECOND_RUN.ticketReceived), "acknowledged")
  assert.equal(kind(SECOND_RUN.ticketUpdated), "acknowledged")
  assert.equal(kind(SECOND_RUN.ticketCreated), "acknowledged")
  assert.equal(kind(SECOND_RUN.germanReceipt), "acknowledged")
  assert.equal(kind(SECOND_RUN.italianIdentity), "needs_identity")
  assert.equal(kind(SECOND_RUN.legitimateGrounds), "refused")
  // "If you have no company, we hold no data about you" is a question for the company number, not an answer.
  assert.equal(kind(SECOND_RUN.companyNumber), "needs_details")
  assert.equal(kind("We checked our systems. We do not have any data about you."), "no_data")
  assert.equal(kind("Dear Sir,\n\nWe have been unable to locate any information associated with your name on our website. Could you please provide us with the URL or link to the page where you saw your name published?"), "needs_details")
})

test("an answer that wants the request from another address of the person is left for the person, with the addresses", async () => {
  for (const text of [SECOND_RUN.fromThatAddress, SECOND_RUN.onlyThisAddress, SECOND_RUN.confirmElsewhere]) {
    assert.equal(classifyByRules(msg({ text }), withMailbox).category, "other_address")
    assert.equal(classifyByRules(msg({ text: wrapped(text) }), withMailbox).category, "other_address", "also when the mail cuts its sentences into short lines")
  }
  // A person with one address has nothing else to send from: the answer is what it says.
  assert.equal(classifyByRules(msg({ text: SECOND_RUN.onlyThisAddress }), { emails: [MAILBOX], mailbox: MAILBOX }).category, "no_data")
  assert.equal(classifyByRules(msg({ text: SECOND_RUN.onlyThisAddress })).category, "no_data")

  const messages = [msg({ messageId: "a1@alpha.example.net", inReplyTo: "req-alpha@mail.example.com", text: SECOND_RUN.onlyThisAddress }), msg({ messageId: "b1@beta.example.net", inReplyTo: "req-beta@mail.example.com", text: SECOND_RUN.confirmElsewhere })]
  // A model that reads "no record" as the whole answer does not get its way.
  const ai = { classifyReply: async () => ({ category: "no_data", link_number: null }) }
  const [send, confirm] = await decide({ messages, matcher: matcher(), plan: plan(), profile: PERSON, inboxEntries: [], ai, urlIsTrusted, mailbox: MAILBOX })
  assert.deepEqual([send.category, send.action, send.forPerson], ["other_address", "none", true])
  assert.match(send.note, /comes from the address itself; send it once from alex@example\.org too/)
  assert.deepEqual([confirm.category, confirm.action, confirm.forPerson], ["other_address", "none", true])
  assert.match(confirm.note, /confirmation mail to alex@example\.org, a mailbox the tool does not read/)
  assert.equal(providerStates([{ key: send.key, slug: "alpha", category: send.category, forPerson: true, note: send.note }]).get("alpha").state, "needs_you")
})

test("short answers of a real third run are read for what they say", () => {
  const kind = (text) => classifyByRules(msg({ text }), withMailbox).category
  assert.equal(kind("I have checked the email address non of them are listed on our system.\n\nThank you"), "no_data")
  assert.equal(kind("Thank you for submitting your request. Your request will be processed and completed within the next 30 days."), "acknowledged")
  assert.equal(kind("We can only check for example.com as that's the email you reached out with. For other, you will have to reach out with that email."), "other_address")
  assert.equal(kind("To proceed with your request, we kindly ask you to contact us directly from each of these email addresses to verify that you are their rightful owner."), "other_address")
  assert.equal(kind("Your details have been removed from our search, API, and enrichment indexes, and we have added them to our suppression list."), "done")
})

test("a confirmation mail to \"the additional addresses\" is for the person, and a later unclear mail leaves an open point open", () => {
  const text = "We will review your request with our internal team. However, before we can proceed, we need to verify ownership of the additional email address(es) provided in your request. To complete this verification, we will send a confirmation email to the additional email address(es)."
  for (const t of [text, wrapped(text)]) {
    const c = classifyByRules(msg({ text: t }), withMailbox)
    assert.deepEqual([c.category, c.variant], ["other_address", "confirm_there"])
  }
  assert.notEqual(classifyByRules(msg({ text }), { emails: [MAILBOX], mailbox: MAILBOX }).category, "other_address")

  // The next mail quotes the first one: only its own words count.
  const next = `Thank you for the confirmation. We are working on this internally and will get back to you with an update soon.\n\n---- on Tue, 15 Dec 2026 19:15:30 +0530 "Alex"<privacy@alpha.example.net> wrote ----\n\n${text}`
  assert.equal(classifyByRules(msg({ text: next }), withMailbox).category, "acknowledged")

  const open = { key: "1", slug: "alpha", category: "other", forPerson: true, note: "an answer the tool could not place" }
  const unclear = { key: "2", slug: "alpha", category: "other", forPerson: false, note: "an answer the tool could not place" }
  const done = { key: "3", slug: "alpha", category: "done", forPerson: false, note: "confirmed" }
  assert.equal(providerStates([open, unclear]).get("alpha").state, "needs_you")
  assert.equal(providerStates([open, unclear, done]).get("alpha").state, "done")
})

test("a form that is only offered leaves the mail standing; a form that is asked for is taken from the answer itself", async () => {
  for (const text of [SECOND_RUN.optionalPortal, SECOND_RUN.optionalSuppression, wrapped(SECOND_RUN.optionalPortal), wrapped(SECOND_RUN.optionalSuppression)]) {
    const c = classifyByRules(msg({ text }))
    assert.deepEqual([c.category, c.optionalForm], ["acknowledged", true])
  }
  assert.equal(classifyByRules(msg({ text: wrapped(SECOND_RUN.mustUseForm) })).category, "use_form")
  const links = [{ url: "https://beta.example.net/privacy-policy", text: "Privacy policy" }, { url: "https://beta.example.net/request-removal", text: "https://beta.example.net/request-removal" }, { url: "https://www.zendesk.com/support/", text: "Zendesk" }]
  assert.equal(pickFormLink(links), 1)
  const messages = [
    msg({ messageId: "b1@beta.example.net", inReplyTo: "req-beta@mail.example.com", text: SECOND_RUN.optionalPortal }),
    msg({ messageId: "b2@beta.example.net", inReplyTo: "req-beta@mail.example.com", text: SECOND_RUN.mustUseForm, links }),
    msg({ messageId: "a1@alpha.example.net", inReplyTo: "req-alpha@mail.example.com", text: SECOND_RUN.optionalPortal }),
  ]
  const [offered, asked, noForm] = await decide({ messages, matcher: matcher(), plan: plan(), profile: PERSON, inboxEntries: [], ai: null, urlIsTrusted })
  // The offered form is sent as an extra; no follow up says "the mail stands", because nobody said it does not.
  assert.deepEqual([offered.category, offered.action, offered.replyKind, offered.forPerson], ["acknowledged", "send_form", null, false])
  assert.deepEqual([asked.category, asked.action, asked.link], ["use_form", "send_form", "https://beta.example.net/request-removal"])
  assert.deepEqual([noForm.category, noForm.action], ["acknowledged", "none"], "a provider without a form in the list: only a receipt")
  // A form address outside the provider's own ground is never taken from a mail.
  const [elsewhere] = await decide({ messages: [msg({ messageId: "b3@beta.example.net", inReplyTo: "req-beta@mail.example.com", text: SECOND_RUN.mustUseForm, links: [{ url: "https://forms.example.org/request-removal", text: "form" }] })], matcher: matcher(), plan: plan(), profile: PERSON, inboxEntries: [], ai: null, urlIsTrusted })
  assert.deepEqual([elsewhere.action, elsewhere.link], ["send_form", null])
})

test("an answer that says it covers only part of the request does not close it", async () => {
  const partial = msg({ messageId: "p1@alpha.example.net", inReplyTo: "req-alpha@mail.example.com", text: PARTIAL })
  // A model that reads it as the end of the request does not get its way.
  const ai = { classifyReply: async () => ({ category: "done", link_number: null }) }
  const [d] = await decide({ messages: [partial], matcher: matcher(), plan: plan(), profile: PERSON, inboxEntries: [], ai, urlIsTrusted })
  assert.deepEqual([d.category, d.action, d.forPerson], ["acknowledged", "none", false])
  assert.match(d.note, /the request stays open/)
  assert.equal(classifyByRules(msg({ text: "We have searched our systems. We hold no personal data matching you, so there is nothing to erase." })).category, "no_data")
  // What will be done is not yet done.
  assert.equal(classifyByRules(msg({ text: "Thank you for the details. We have passed your name and the three email addresses to our team so any record of you is removed." })).category, "acknowledged")
  assert.equal(classifyByRules(msg({ text: "Any record of you is removed from our database." })).category, "done")
})

test("an answer the older rules read wrongly is read again, once, and the new meaning replaces the old one", async () => {
  const message = msg({ messageId: "a1@alpha.example.net", inReplyTo: "req-alpha@mail.example.com", text: SECOND_RUN.companyNumber })
  const old = { key: messageKey(message), slug: "alpha", provider: "Alpha Data", category: "no_data", by: "rules", via: "reply", action: "none", forPerson: false, note: "they hold no data about you" }
  assert.equal(providerStates([old]).get("alpha").state, "no_data")
  const [again] = await decide({ messages: [message], matcher: matcher(), plan: plan(), profile: PERSON, inboxEntries: [old], ai: null, urlIsTrusted })
  assert.deepEqual([again.key, again.revises, again.category, again.action, again.replyKind], [`${old.key}#r${RULES_VERSION}`, old.key, "needs_details", "reply", "needs_details"])
  const logged = { key: again.key, revises: again.revises, slug: "alpha", category: again.category, by: "rules", rules: RULES_VERSION, action: "reply", replyKind: "needs_details", result: "sent", forPerson: false, note: again.note }
  assert.equal(providerStates([old, logged]).get("alpha").state, "in_progress", "the closed state of the wrong reading is gone")
  assert.deepEqual(await decide({ messages: [message], matcher: matcher(), plan: plan(), profile: PERSON, inboxEntries: [old, logged], ai: null, urlIsTrusted }), [], "read again once, not on every pass")
  // An answer the rules still read the same way, and one a model read, are left alone.
  const receipt = msg({ messageId: "a2@alpha.example.net", inReplyTo: "req-alpha@mail.example.com", text: SECOND_RUN.ticketReceived })
  const same = { key: messageKey(receipt), slug: "alpha", category: "acknowledged", by: "rules", via: "reply" }
  const byModel = { ...old, by: "ai" }
  assert.deepEqual(await decide({ messages: [receipt, message], matcher: matcher(), plan: plan(), profile: PERSON, inboxEntries: [same, byModel], ai: null, urlIsTrusted }), [])
})

test("a follow up that could not be delivered does not make the provider's own address dead", async () => {
  const bounce = msg({ messageId: "bounce-9@mail.example.com", isBounce: true, from: { name: "", address: "mailer-daemon@googlemail.com" }, inReplyTo: "req-beta@mail.example.com", failedRecipients: ["bot@tickets.example.org"], bounceReason: "Address not found" })
  const [d] = await decide({ messages: [bounce], matcher: matcher(), plan: plan(), profile: PERSON, inboxEntries: [], ai: null, urlIsTrusted })
  assert.deepEqual([d.slug, d.category, d.action, d.forPerson], ["beta", "bounce", "none", false])
  assert.match(d.note, /follow up to bot@tickets\.example\.org could not be delivered/)
  const dead = msg({ messageId: "bounce-10@mail.example.com", isBounce: true, from: { name: "", address: "mailer-daemon@googlemail.com" }, failedRecipients: ["privacy@beta.example.net"] })
  const [e] = await decide({ messages: [dead], matcher: matcher(), plan: plan(), profile: PERSON, inboxEntries: [], ai: null, urlIsTrusted })
  assert.deepEqual([e.action, e.forPerson], ["mark_bounced", false])
})

test("answers that were misread in a real mailbox", () => {
  const person = { emails: ["jane@example.com", "jane@work.example", "jane@old.example"], mailbox: "jane@example.com" }
  const read = (text, links = []) => classifyByRules({ subject: "Request to erase my personal data under Article 17 GDPR", text, links }, person)

  // A helpdesk repeats the person's own letter under its answer, without quote marks.
  const ticket = "We're all set. Your ticket (#1) has been resolved.\n\nHello,\nThank you for submitting this request. It has been submitted for processing. Any data we have associated with the info provided will be removed from our system and put on the opt out list.\n\nJane Doe\nDec 15, 2026, 11:39 EST\n\nDear Alpha privacy team,\n\nPlease confirm the erasure of my request by replying to this email."
  assert.ok(!stripQuoted(ticket).includes("Please confirm the erasure"))
  assert.equal(read(ticket, [{ url: "https://alpha.example/verify", text: "Verify" }]).category, "acknowledged")

  // An explanation of what happens once an account is deleted is not a removal.
  assert.equal(read("Thank you for your clear and detailed request. The request is reviewed before the deletion is finalized.\u2060\n* Once the account is deleted, it cannot be restored.").category, "acknowledged")
  assert.equal(read("Your account is deleted. Have a nice day.").category, "done")

  assert.equal(read("Thank you for your request. Before we can act on it, we need to reliably identify any records we hold about you. Please reply to this email with one of the following:\n\n- the link to your LinkedIn profile, or\n- your work email address.").category, "needs_details")

  assert.equal(read("Thank you for your request.\n\nYou can remove yourself from our data through our opt-out page: https://alpha.example/optout\n\nOnce your request is processed, your personal data is erased from our data products and your details are added to our suppression list.", [{ url: "https://alpha.example/optout", text: "" }]).category, "use_form")

  assert.equal(read("Your request to optout@alpha.atlassian.net could not be created. If you would still like to get help, please contact the team directly.").category, "use_form")

  assert.equal(read("We have received your message. To ensure a timely response, please submit your individual rights request through our Privacy Center. The Privacy Center will provide you with the available request options and any steps needed to verify your identity.", [{ url: "https://privacy.alpha.example/", text: "Privacy Center" }]).category, "use_form")

  assert.equal(read("Thanks for reaching out. Our data team has confirmed the deletion and blocking of these email addresses. Let me know if you need anything else.").category, "done")

  assert.equal(read("Hello,\n\nthank you for your message. Based on the information you have provided, we do not process any information about you.\n\nKind regards").category, "no_data")
  assert.equal(read("Ha Jane,\n\nWe hebben ons proces inmiddels afgerond en kan bevestigen dat je niet meer in onze systemen voorkomt.").category, "done")
  assert.equal(read("Gentile utente,\n\nGrazie per averci scritto\n\nI dati da te indicati non sono nel nostro data base").category, "no_data")
  assert.equal(read("Here at Alpha in germany there is no data to you stored.").category, "no_data")
  assert.equal(read("Hartelijk dank voor uw bericht. Alpha verwerkt dus geen persoonsgegevens van u als privépersoon, maar enkel gegevens van uw bedrijf.\n\nAlpha verwijdert geen organisatieinformatie op verzoek, omdat deze van belang is voor haar klanten.").category, "refused")
  assert.equal(read("Dear Data Subject,\n\nWe are writing to confirm that your request to exercise your right has been completed.\n\nYour request has been completed.", [{ url: "https://alpha.example/request", text: "View request" }]).category, "done")
  const page = read("We confirm receipt of your request. In order to review your request, we need to locate the requested data, and, therefore, kindly ask you to provide:\n\n* the exact URL of the entry on our website that you would like us to review.")
  assert.deepEqual([page.category, page.variant], ["needs_details", "page_url"])
  assert.equal(read("Thank you for your message. We do not process any information about you without a legal basis. We will get back to you.").category, "acknowledged")

  assert.equal(read("Hello,\n\nWe have your message and are handling it. We will write to you again when it is complete.").category, "acknowledged")

  const proof = read("Your request also names jane@work.example and jane@old.example. We need to confirm they belong to you before we act on them.\n\n1. Reply to this email from jane@work.example or jane@old.example (or forward this email from each address).\n2. Submit our privacy request form once for each address.")
  assert.deepEqual([proof.category, proof.variant, proof.addresses], ["other_address", "send_from_there", ["jane@work.example", "jane@old.example"]])
})

test("a question how good the helpdesk was is left alone, and its links are never opened", async () => {
  const survey = msg({
    inReplyTo: "req-alpha@mail.example.com",
    subject: "Request #1: How would you rate the support you received?",
    text: "Hello,\n\nWe'd love to hear what you think of our customer service. Please answer one simple question by clicking either link below:\n\nHere's a reminder of what this request was about: we confirm that we have received your request.",
    links: [{ url: "https://alpha.example.net/requests/1/satisfaction/new?intention=1", text: "Good, I'm satisfied" }],
  })
  const [d] = await decide({ messages: [survey], matcher: matcher(), plan: plan(), profile: PERSON, inboxEntries: [], ai: { classifyReply: async () => ({ category: "verify_link", link_number: 0 }) }, urlIsTrusted })
  assert.deepEqual([d.category, d.action, d.link, d.forPerson], ["other", "none", null, false])
})

test("a shared helpdesk under the provider's own name belongs to the provider", () => {
  const providers = [provider({ slug: "examplecorp", name: "Examplecorp", privacyEmail: "privacy@examplecorp.example", trustedDomains: ["examplecorp.example"] }), provider({ slug: "acme", name: "Acme", privacyEmail: "privacy@acme.example", trustedDomains: ["acme.example"] })]
  const sentEntries = providers.map((p) => ({ status: "sent", slug: p.slug, to: p.privacyEmail, messageId: `<req-${p.slug}@mail.example.com>`, at: "2026-12-11T10:30:00.000Z" }))
  const m = buildMatcher({ sentEntries, providers })
  const from = (address) => ({ from: { name: "Support", address }, date: "2026-12-12T10:00:00.000Z" })
  assert.equal(m.isCandidate(from("support@examplecorphelp.zendesk.com")), true)
  assert.deepEqual(m.match(msg(from("support@examplecorphelp.zendesk.com"))), { slug: "examplecorp", via: "name" })
  assert.equal(m.isCandidate(from("support@otherhelp.zendesk.com")), false)
  assert.equal(m.isCandidate(from("support@acmetools.zendesk.com")), false, "a short name is too easily somebody else's")
  assert.equal(m.isCandidate({ ...from("support@examplecorphelp.zendesk.com"), date: "2026-12-01T10:00:00.000Z" }), false)
})

test("a privacy center platform that sends under the provider's domain belongs to the provider", () => {
  const providers = [provider({ slug: "examplecorp", name: "Examplecorp", privacyEmail: "privacy@examplecorp.example", trustedDomains: ["examplecorp.example"] })]
  const sentEntries = [{ status: "sent", slug: "examplecorp", to: "privacy@examplecorp.example", messageId: "<req-examplecorp@mail.example.com>", at: "2026-12-11T10:30:00.000Z" }]
  const m = buildMatcher({ sentEntries, providers })
  const from = (address, date = "2026-12-12T10:00:00.000Z") => ({ from: { name: "Examplecorp Privacy Center", address }, date })
  const relay = "examplecorp-example+c2a9e018-1ecd-4e14-9c17-f82faf4ce72d@mail.us.transcend.io"
  assert.equal(m.isCandidate(from(relay)), true)
  assert.deepEqual(m.match(msg(from(relay))), { slug: "examplecorp", via: "name" })
  assert.equal(m.isCandidate(from("othercorp-example+1234@mail.us.transcend.io")), false)
  assert.equal(m.isCandidate(from("examplecorp-example+1234@mail.us.transcend.io.evil.example")), false)
  assert.equal(m.isCandidate(from(relay, "2026-12-01T10:00:00.000Z")), false, "a mail from before the request is no answer")
})

test("a provider that has every detail and still finds nothing has answered", async () => {
  const ask = "We have been unable to locate any information associated with your name on our website.\n\nCould you please provide us with the URL or link to the page where you saw your name published?"
  const message = msg({ inReplyTo: "req-alpha@mail.example.com", text: ask })
  const run = (inboxEntries) => decide({ messages: [message], matcher: matcher(), plan: plan(), profile: PERSON, inboxEntries, ai: null, urlIsTrusted })
  const [first] = await run([])
  assert.deepEqual([first.category, first.action, first.replyKind], ["needs_details", "reply", "needs_details"])
  const [second] = await run([{ key: "id:earlier#reply", slug: "alpha", category: "needs_details", action: "reply", replyKind: "needs_details", result: "sent" }])
  assert.deepEqual([second.category, second.action, second.forPerson], ["no_data", "none", false])
})

test("answers of 16 December that were misread", () => {
  const read = (text, links = []) => classifyByRules({ subject: "Request to erase my personal data under Article 17 GDPR", text, links }, { emails: ["jane@example.com"], mailbox: "jane@example.com" })
  assert.equal(read("Thank you for your email.\n\nWe have searched our records using the details you provided, and we have not found any personal data relating to you.\n\nIf you find your details on any page of our website, please send us the relevant link and we will remove them promptly.").category, "no_data")
  assert.equal(read("Thanks for your email. I've just checked our system, and there is nothing linked to your email addresses. The only piece of data we have is this email you sent us.\n\nI can delete this record too after your confirmation.").category, "no_data")
  assert.equal(read("With regard to the enquiry about your personal data, we would like to inform you that there is no entry for you in our database with the information you have provided.\n\nShould you nevertheless believe that you have found an entry for your person, we kindly ask you to send us the link to the corresponding profile.").category, "no_data")
  assert.equal(read("Alpha cannot delete its clients' prospect data. However, please note that Alpha:\n- has added you to its blacklist, which prevents any future searches concerning you via its tool").category, "done")
  assert.equal(read("These rights are not absolute, and we typically have a legal basis to reject them.\n\nWhen companies receive personal data through our portal, they become Data Controllers.").category, "refused")
  assert.equal(read("No such form has been requested, only clarification. This can be sent in email form. If no such information is provided this matter will be closed.").category, "needs_details")
  assert.equal(read("I'm writing to follow up on your request to erase your personal data. Please let me know if you still need help with this request or would like to continue the conversation.").category, "needs_details")
  assert.equal(read("We hold no personal data about you. We found no records.\n\nWe have added your name to the do-not-contact list we apply to data from our partners.").category, "done")
})

test("answers of 17 December that were misread", () => {
  const read = (text, links = []) => classifyByRules({ subject: "Request to erase my personal data under Article 17 GDPR", text, links }, { emails: ["jane@example.com", "jane@work.example"], mailbox: "jane@example.com" })
  assert.equal(read("Thank you for your patience while we reviewed your request.\n\nAdditionally, this email notice shall serve as confirmation that your request to have your personal data under our control deleted from our systems has been completed.\n\nIf you have any additional questions or concerns, please reach out to us.").category, "done")
  assert.equal(read("Based on the details provided in your request, we are unable to locate any records about you on our site.\n\nIf you believe you appear on our website, please send us a direct link (URL) to the relevant page so we can look into it.\n\nOtherwise, we consider this matter closed.").category, "no_data")
  assert.equal(read("Hei, og takk for din henvendelse som har fått saksnr 12345. Vi vil behandle din sak så snart som mulig.").category, "acknowledged")
  assert.equal(read("Following your request, I can confirm that we have added the email addresses you provided to a privacy list. The public LinkedIn profile has also been removed from the people database.\n\nPlease don't hesitate to contact us if you need more information.").category, "done")
  assert.equal(read("Thank you for your message. We need more information to find your record.").category, "needs_details")
})

test("answers of 18 December that were misread", () => {
  const read = (text) => classifyByRules({ subject: "Request to erase my personal data under Article 17 GDPR", text, links: [] }, { emails: ["jane@example.com", "jane@work.example"], mailbox: "jane@example.com" })
  assert.equal(read("Muy Sr. Doe,\nEn relación con su solicitud, le informamos de que, tras realizar una búsqueda razonable en nuestros sistemas conforme a los datos facilitados, no se han localizado datos personales coincidentes. Si dispone de una URL, sociedad, cargo o referencia adicional, puede facilitárnosla para realizar una comprobación complementaria.").category, "no_data")
  assert.equal(read("Hi Jane, I'm writing to follow up on your request to erase records matching your name and email addresses. If you still need help, please reply at your convenience with any further details or concerns about this request.").category, "acknowledged")
})

test("answers of 20 December that were misread", () => {
  const read = (text) => classifyByRules({ subject: "Request to erase my personal data under Article 17 GDPR", text, links: [] }, { emails: ["jane@example.com", "jane@work.example"], mailbox: "jane@example.com" })
  const postal = read("We have not yet been able to search the relevant systems because the information you have provided is not sufficient. Our search process requires both your full name and a full postal address that identifies the premise.\n\nTo allow us to complete our search, please provide your current address and any previous address(es) that may be relevant.\n\nCustomer data is retained only for the period specified by the customer, up to a maximum of 30 days, after which it is deleted.")
  assert.deepEqual([postal.category, postal.variant], ["needs_details", "postal_address"])
  assert.equal(read("Thank you for reaching out. We acknowledge receipt of your request.\n\nWe process manual removal requests on a monthly basis and will notify you via email once your request has been completed.\n\nNo further action is required on your part at this time.").category, "acknowledged")
  assert.equal(read("We have deleted your profile. We do not need your home address for this.").category, "done")
})

test("answers of 22 December that were misread", () => {
  const read = (text) => classifyByRules({ subject: "Request to erase my personal data under Article 17 GDPR", text, links: [] }, { emails: ["jane@example.com", "jane@work.example"], mailbox: "jane@example.com" })
  assert.equal(read("Hi Jane,\n\nHope you are well and sorry for any inconvenience caused.\n\nWe confirm that your phone number is blacklisted from our systems permanently at the time of your request.\n\n1. Regarding our data sources: public profile pages.\n\n2, 3 have been completed.").category, "done")
  assert.notEqual(read("Your address is not blacklisted yet. We will look into your request.").category, "done")
})

test("answers of 24 December that were misread", async () => {
  const read = (text) => classifyByRules({ subject: "Request to erase my personal data under Article 17 GDPR", text, links: [] }, { emails: ["jane@example.com", "jane@work.example"], mailbox: "jane@example.com" })
  const proceed = read("Dear Jane,\n\nFollowing on from my previous email, I'm writing to inform you that we have now completed the processing of your request.\n\nAttached, you will find a copy of our Article 15 response.\n\nI would appreciate it if you could confirm receipt of this response and let me know if you would like to proceed with the erasure of your data. We will process your request in accordance with applicable legal requirements and inform you once it has been completed.")
  assert.deepEqual([proceed.category, proceed.variant], ["needs_details", "confirm_erasure"])
  assert.equal(read("We have checked our systems and platforms using the name and email addresses provided, and can confirm that we have found no record of either your name or any of the email addresses.").category, "no_data")

  // The tool answers such a question once with the fixed yes, never twice.
  const ask = (id) => msg({ messageId: id, inReplyTo: "req-alpha@mail.example.com", text: "Please let us know whether you would like us to proceed with the deletion." })
  const first = await decide({ messages: [ask("p1"), ask("p2")], matcher: matcher(), plan: plan(), profile: PERSON, inboxEntries: [], ai: null, urlIsTrusted })
  assert.deepEqual(first.map((d) => [d.action, d.replyKind, d.forPerson]), [["reply", "confirm_erasure", false], ["none", null, true]])
  const item = plan().find((i) => i.provider.slug === "alpha")
  const mail = buildReplyMail({ profile: PERSON, item, kind: "confirm_erasure", message: ask("p1"), fromAddress: PERSON.emails[0] })
  assert.match(mail.text, /Yes, please go ahead with the erasure/)
  assert.doesNotMatch(mail.text, /\{[a-z_]+\}/)
})

test("answers of 28 December that were misread", () => {
  const read = (text) => classifyByRules({ subject: "Request to erase my personal data under Article 17 GDPR", text, links: [] }, { emails: ["jane@example.com", "jane@work.example"], mailbox: "jane@example.com" })
  assert.equal(read("Dear Ms Doe,\n\nThank you for your request. We searched the systems where we act as data controller using the details you provided, and found no personal data relating to you.\n\nThere is therefore nothing to erase, sell, license or pass on, no sources to report, and no recipients to inform.\n\nIf you have any questions, you can contact us at gdpr@example.com.").category, "no_data")
  assert.notEqual(read("If we found no personal data relating to you, we will tell you so.").category, "no_data")
  assert.equal(read("Dear Ms Doe,\n\nwe are referring here to the correspondence regarding this matter.\n\nWe would like to inform you once again that, with the exception of requests from data subjects, we do not store any foreign address data in our marketing files. However, since you refuse to provide us with further information to identify you, we are unable to verify your data record in our marketing files and therefore cannot provide information pursuant to Article 15 of the GDPR.\n\nDue to the excessive nature of your repeated correspondence, and due to your breach of the obligation to cooperate under Article 12(6) of the GDPR, we hereby refuse to further process this matter pursuant to Article 12(5)(b) of the GDPR.\n\nYou have the right to file a complaint with the data protection authority.").category, "refused")
})
