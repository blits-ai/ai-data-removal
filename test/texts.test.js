// The text each provider gets, and the mail built from it.

import assert from "node:assert/strict"
import { test } from "node:test"
import { buildRequestMail, renderRequest, subjectFor, toEml } from "../src/mail/build.js"
import { buildPlan } from "../src/plan.js"
import { loadRegistry } from "../src/registry.js"
import { PLACEHOLDERS, TEXTS, TEXT_VERSION, fillTemplate, templatePlaceholders, textForForm } from "../src/texts.js"
import { decodeQp } from "./support/fake-smtp.js"
import { PERSON, US_PERSON, provider } from "./support/helpers.js"

const LEFTOVER = /\{[a-z_]+\}/

test("the GDPR text is in the first person and keeps the legal substance", () => {
  const { subject, body } = renderRequest(PERSON, provider(), "gdpr")
  assert.equal(subject, "Request to erase my personal data under Article 17 GDPR")
  for (const needle of [
    "Dear Example Data privacy team,",
    "I make this request myself, in my own name.",
    "Under Article 17 of the GDPR",
    "Under Article 21(2) and (3) I also object",
    "(Article 15(1)(g))",
    "(Article 19)",
    "your customers, and the data suppliers you obtained it from",
    "Article 12(3) of the GDPR gives you one month",
    "Name: Alex Examplestone",
    "Company: Examplestone Widgets",
    "Country: Netherlands",
    "LinkedIn profile: https://www.linkedin.com/in/alex-examplestone-synthetic",
    "Email addresses: alex.examplestone@example.com, alex@example.org",
    "Phone number: +44 7700 900123",
    "Kind regards,\n\nAlex Examplestone",
  ]) {
    assert.ok(body.includes(needle), `missing: ${needle}`)
  }
  assert.doesNotMatch(body, LEFTOVER)
})

test("the plain text asks the same without citing a law", () => {
  const { subject, body } = renderRequest(US_PERSON, provider(), "plain")
  assert.equal(subject, "Request to delete my personal data")
  assert.doesNotMatch(body, /GDPR|Article/)
  for (const needle of ["I ask you to delete all personal data", "tell me from which sources", "pass this request on", "within one month", "I make this request myself"]) {
    assert.ok(body.includes(needle), `missing: ${needle}`)
  }
  assert.ok(!body.includes("Company:"), "an empty company line is left out")
  assert.ok(!body.includes("Phone number:"), "an empty phone line is left out")
  assert.ok(!body.includes("LinkedIn profile:"))
  assert.doesNotMatch(body, LEFTOVER)
  assert.doesNotMatch(body, /\n{3,}/)
})

test("no text speaks for someone else, names a third party sender or uses a dash as punctuation", () => {
  for (const [kind, t] of Object.entries(TEXTS)) {
    const all = `${t.subject}\n${t.body}`
    assert.doesNotMatch(all, /Blits|on behalf|mandate|authori[sz]ation|instructed|Chamber of Commerce/i, kind)
    assert.doesNotMatch(all, /[–—]| - /, kind)
    for (const name of templatePlaceholders(t.body)) assert.ok(PLACEHOLDERS.includes(name), `${kind} uses {${name}}`)
  }
  assert.equal(TEXT_VERSION, "1.1")
})

test("the template filler refuses unknown and missing placeholders", () => {
  assert.throws(() => fillTemplate("Hi {nickname}", { nickname: "x" }), /Unknown placeholder/)
  assert.throws(() => fillTemplate("Hi {full_name}", {}), /No value/)
  assert.equal(fillTemplate("A\nCompany: {company}\nB", { company: "  " }), "A\nB")
})

test("the form version of a text asks for the answer by email", () => {
  const { body } = renderRequest(PERSON, provider(), "gdpr")
  assert.ok(body.includes("by replying to this email"))
  const form = textForForm(body)
  assert.ok(!form.includes("replying to this email"))
  assert.ok(form.includes("by email to the address I gave in this form"))
})

test("a provider's subject prefix becomes the subject", () => {
  assert.equal(subjectFor("OPT OUT", "Request to delete my personal data"), "OPT OUT")
  assert.equal(subjectFor(null, "Request to delete my personal data"), "Request to delete my personal data")
  assert.equal(subjectFor("  ", "X"), "X")
  const [item] = buildPlan(PERSON, [provider({ subjectPrefix: "Privacy Request" })])
  assert.equal(buildRequestMail(PERSON, item, "alex@example.org").subject, "Privacy Request")
})

test("the mail carries the person as sender, the provider's address and the text", async () => {
  const [item] = buildPlan(PERSON, [provider()])
  const mail = buildRequestMail(PERSON, item, "alex.examplestone@example.com")
  assert.deepEqual(mail.from, { name: "Alex Examplestone", address: "alex.examplestone@example.com" })
  assert.equal(mail.to, "privacy@example.net")
  assert.equal(mail.textKind, "gdpr")
  assert.equal(mail.textVersion, TEXT_VERSION)
  const eml = (await toEml(mail)).toString("utf8")
  const [head, ...rest] = eml.split(/\r?\n\r?\n/)
  assert.match(head, /^From: Alex Examplestone <alex\.examplestone@example\.com>$/m)
  assert.match(head, /^To: privacy@example\.net$/m)
  assert.match(head, /^Subject: Request to erase my personal data under Article 17 GDPR$/m)
  assert.match(head, /^Message-ID: <[^>]+>$/m)
  assert.match(head, /^Date: /m)
  assert.match(head, /^Content-Type: text\/plain; charset=utf-8$/m)
  assert.match(head, /^X-Unsent: 1$/m)
  const body = decodeQp(rest.join("\n\n"))
  assert.ok(body.includes("I make this request myself"))
  assert.ok(body.includes("Kind regards,"))
})

test("no mail of the real list has a leftover placeholder, for a full and a sparse profile", () => {
  const { registry } = loadRegistry()
  let checked = 0
  for (const person of [PERSON, US_PERSON]) {
    for (const item of buildPlan(person, registry.providers).filter((i) => i.mail)) {
      const mail = buildRequestMail(person, item, person.emails[0])
      assert.doesNotMatch(mail.subject, LEFTOVER)
      assert.doesNotMatch(mail.text, LEFTOVER, item.provider.slug)
      assert.ok(mail.text.startsWith(`Dear ${item.provider.name} privacy team,`))
      checked++
    }
  }
  assert.ok(checked > 300)
})

test("the position goes only to a provider that asks for it", () => {
  const person = { ...PERSON, position: "Director" }
  const asks = renderRequest(person, provider({ asksFor: ["company", "position"] }), "gdpr").body
  assert.match(asks, /^Company: Examplestone Widgets\nPosition: Director\nCountry: Netherlands$/m)
  for (const other of [provider(), provider({ asksFor: ["company"] })]) {
    assert.ok(!renderRequest(person, other, "gdpr").body.includes("Position:"), "no other provider learns the position")
  }
  assert.ok(!renderRequest(PERSON, provider({ asksFor: ["position"] }), "plain").body.includes("Position:"), "an empty position line is left out")
})
