// The automatic mode of the forms (src/forms/auto.js) in a real browser, on
// local fixture pages opened as file: addresses. Here the tool does press the
// form's button, so every fixture keeps what was sent in the page itself
// (window.__submissions) and nothing leaves the computer. No test opens a
// provider's page.
//
// Needs Google Chrome or Microsoft Edge installed (playwright-core drives the
// installed browser, headless here). Without one the browser tests are skipped.

import assert from "node:assert/strict"
import { join } from "node:path"
import { pathToFileURL } from "node:url"
import { after, before, test } from "node:test"
import { BLOCKING_CAPTCHAS, followLink, looksSubmitted, sendFormAuto } from "../src/forms/auto.js"
import { launchBrowser, openFormPage } from "../src/forms/page.js"
import { FORM_READER_VERSION } from "../src/forms/rules.js"
import { urlIsTrusted } from "../src/forms/trust.js"
import { readEntries } from "../src/log.js"
import { buildPlan } from "../src/plan.js"
import { PERSON, ROOT, personSecrets, provider, tempHome } from "./support/helpers.js"

const FIXTURES = join(ROOT, "test", "fixtures", "forms")
const fixture = (name) => pathToFileURL(join(FIXTURES, name)).href
const FAST = { formWaitMs: 2_000, stepWaitMs: 1_500, waitForMs: 3_000 }
const NOW = () => new Date("2026-12-11T12:00:00.000Z")
/** The fixtures stand in for the provider's own pages. */
const trustFixtures = (url, trusted) => url.startsWith("file:") || urlIsTrusted(url, trusted)

let launched = null
let skipReason = false
before(async () => {
  try {
    launched = await launchBrowser({ headless: true })
  } catch (err) {
    skipReason = `no Chrome or Edge: ${err.message}`
  }
})
after(async () => {
  await launched?.browser.close()
})

/**
 * An openPage that sends every visit to a local fixture and reads the page's
 * own record (`read`, a script) just before the tab closes.
 */
function seam(fixtureName, read = "window.__submissions || []") {
  const pages = []
  const asked = []
  const openPage = async (context, isTrusted, hooks) => {
    const fp = await openFormPage(context, isTrusted, hooks)
    const goto = fp.goto.bind(fp)
    fp.goto = (url) => {
      asked.push(url)
      return goto(fixture(fixtureName))
    }
    const close = fp.close.bind(fp)
    fp.close = async () => {
      pages.push(await fp.page.evaluate(read).catch(() => null))
      await close()
    }
    return fp
  }
  return { openPage, pages, asked }
}

const BASIC_RECIPE = {
  version: 1,
  url: "https://privacy.example.net/opt-out",
  formSelector: "#optout-form",
  steps: [
    { action: "fill", selector: "#first", field: "first_name" },
    { action: "fill", selector: "#last", field: "last_name" },
    { action: "fill", selector: "#email", field: "email" },
    { action: "select", selector: "#country", field: "country_code" },
    { action: "select_value", selector: "#type", value: "Delete my data" },
    { action: "fill", selector: "#message", field: "request_text" },
    { action: "check", selector: "#consent" },
  ],
  captcha: { kind: "none", siteKeySelector: null },
  submitSelector: "#send",
  success: { textIncludes: ["Your request has been received"], urlIncludes: null },
}

function formProvider(overrides = {}) {
  return provider({
    slug: "example-optout",
    name: "Example Optout",
    channel: "form",
    privacyEmail: null,
    privacyEmailSourceUrl: null,
    formUrl: "https://privacy.example.net/opt-out",
    formSourceUrl: "https://example.net/privacy",
    trustedDomains: ["example.net"],
    ...overrides,
  })
}

/** A model that answers with a fixed mapping by label, and keeps what it was sent. */
function mappingAi(byLabel) {
  const seen = []
  return {
    seen,
    name: "openai",
    model: "mock",
    async proposeFieldMapping({ form, profileFields }) {
      seen.push(JSON.stringify({ form, profileFields }))
      return {
        fields: form.fields.map((f) => {
          const key = Object.keys(byLabel).find((label) => f.label.startsWith(label))
          const profileField = key ? byLabel[key] : null
          return { field_id: f.id, action: profileField ? "fill" : "leave_empty", profile_field: profileField, option_value: null }
        }),
      }
    },
  }
}

function ctxFor(t, extra) {
  const files = tempHome(t)
  return { files, ctx: { profile: PERSON, context: launched.context, ai: null, logFile: files.formsLog, trustRule: trustFixtures, timing: FAST, now: NOW, ...extra } }
}

test("the page counts as sent on new words of receipt, not on words that were already there", () => {
  const url = "https://privacy.example.net/opt-out"
  const before = { text: "Remove your data. Email me a verification link. Thank you for visiting.", url }
  assert.equal(looksSubmitted(before, { text: `${before.text} Please complete the captcha.`, url }), false)
  assert.equal(looksSubmitted(before, { text: "Check your email. We sent a verification link. Thank you for visiting.", url }), true)
  assert.equal(looksSubmitted(before, { text: "Thank you for visiting.", url: "https://privacy.example.net/done" }), true, "a new page with words of thanks")
  assert.equal(looksSubmitted(before, { text: "Something went wrong.", url: "https://privacy.example.net/error" }), false)
  assert.deepEqual([...BLOCKING_CAPTCHAS], ["recaptcha_v2", "hcaptcha", "turnstile"], "an invisible score check asks nothing and does not block")
})

test("a form with a tested recipe is filled in and sent once, and the page's own confirmation is checked", async (t) => {
  if (skipReason) return t.skip(skipReason)
  const { openPage, pages, asked } = seam("opt-out-basic.html")
  const { files, ctx } = ctxFor(t, { openPage })
  const [item] = buildPlan(PERSON, [formProvider({ formRecipe: BASIC_RECIPE, formRecipeNote: "A fixture." })])
  const result = await sendFormAuto(item, ctx)
  assert.deepEqual([result.outcome, result.method, result.emailsSent], ["submitted", "recipe", [PERSON.emails[0]]])
  assert.deepEqual(asked, [BASIC_RECIPE.url], "the request text names every address, so one form is enough")
  assert.equal(pages.length, 1)
  assert.equal(pages[0].length, 1)
  const sent = pages[0][0]
  assert.deepEqual([sent.first, sent.last, sent.email, sent.country, sent.type], ["Alex", "Examplestone", PERSON.emails[0], "NL", "delete"])
  for (const email of PERSON.emails) assert.ok(sent.message.includes(email), `the text names ${email}`)
  const [entry] = readEntries(files.formsLog)
  assert.deepEqual(
    [entry.slug, entry.outcome, entry.auto, entry.reason, entry.method, entry.emails, entry.successTextSeen, entry.at],
    ["example-optout", "submitted", true, "submitted", "recipe", [PERSON.emails[0]], true, "2026-12-11T12:00:00.000Z"],
  )
})

test("a form that only takes an email address is sent once for each address, and the model never sees them", async (t) => {
  if (skipReason) return t.skip(skipReason)
  const { openPage, pages } = seam("opt-out-email-only.html")
  const ai = mappingAi({ "Your email address": "email" })
  const { files, ctx } = ctxFor(t, { openPage, ai })
  const [item] = buildPlan(PERSON, [formProvider()])
  const result = await sendFormAuto(item, ctx)
  assert.deepEqual([result.outcome, result.method], ["submitted", "ai"])
  assert.deepEqual(result.emailsSent, [...PERSON.emails])
  assert.deepEqual(pages.map((p) => p.map((s) => s.email)), PERSON.emails.map((e) => [e]), "one tab and one submit for each address")
  assert.equal(ai.seen.length, 2)
  for (const sentToModel of ai.seen) for (const secret of personSecrets(PERSON)) assert.ok(!sentToModel.includes(secret), `the model saw "${secret}"`)
  const [entry] = readEntries(files.formsLog)
  assert.deepEqual([entry.outcome, entry.method, entry.emails], ["submitted", "ai", [...PERSON.emails]])
})

test("a form with a captcha that asks for an answer is filled in but never sent", async (t) => {
  if (skipReason) return t.skip(skipReason)
  const { openPage, pages } = seam("opt-out-recaptcha.html", "({ sent: window.__submissions.length, token: document.getElementById('g-recaptcha-response').value, callback: window.__captchaCallback })")
  const ai = mappingAi({ Email: "email" })
  const { files, ctx } = ctxFor(t, { openPage, ai })
  const [item] = buildPlan(PERSON, [formProvider({ hasCaptcha: true })])
  const result = await sendFormAuto(item, ctx)
  assert.deepEqual([result.outcome, result.emailsSent], ["captcha", []])
  assert.match(result.detail, /never answers one/)
  assert.deepEqual(pages, [{ sent: 0, token: "", callback: null }], "one visit, nothing sent, the captcha untouched")
  const [entry] = readEntries(files.formsLog)
  assert.deepEqual([entry.outcome, entry.reason, entry.emails], ["not_submitted", "captcha", []])
})

test("a form that requires what the profile does not have is never sent", async (t) => {
  if (skipReason) return t.skip(skipReason)
  const { openPage, pages } = seam("opt-out-phone-required.html")
  const ai = mappingAi({ "Full name": "full_name", "Email address": "email", "Phone number": "phone" })
  const person = { ...PERSON, phone: null }
  const { files, ctx } = ctxFor(t, { openPage, ai, profile: person })
  const [item] = buildPlan(person, [formProvider()])
  const result = await sendFormAuto(item, ctx)
  assert.equal(result.outcome, "missing")
  assert.match(result.detail, /Phone number/)
  assert.deepEqual(pages, [[]], "one visit, nothing sent")
  assert.equal(readEntries(files.formsLog)[0].reason, "missing")
})

test("without a recipe and without a model the built in reader fills in and sends a plain opt out form", async (t) => {
  if (skipReason) return t.skip(skipReason)
  const read = "({ sent: window.__submissions || [], newsletter: document.getElementById('newsletter').checked, trap: document.getElementById('website').value })"
  const { openPage, pages } = seam("opt-out-basic.html", read)
  const { files, ctx } = ctxFor(t, { openPage })
  const [item] = buildPlan(PERSON, [formProvider()])
  const result = await sendFormAuto(item, ctx)
  assert.deepEqual([result.outcome, result.method], ["submitted", "rules"])
  assert.equal(pages.length, 1, "the request text names every address, so the form goes out once")
  const [sent] = pages[0].sent
  assert.deepEqual([sent.first, sent.last, sent.email, sent.country, sent.type], ["Alex", "Examplestone", PERSON.emails[0], "NL", "delete"])
  assert.match(sent.message, /erase/i)
  assert.equal(pages[0].newsletter, false, "the newsletter box is never ticked")
  assert.equal(pages[0].trap, "", "a hidden trap field stays empty")
  const [logged] = readEntries(files.formsLog)
  assert.deepEqual([logged.outcome, logged.method, logged.reader], ["submitted", "rules", FORM_READER_VERSION])
})

test("the built in reader sends nothing through a newsletter box, a step that only mails a code, or an error page", async (t) => {
  if (skipReason) return t.skip(skipReason)
  for (const [fixtureName, outcome] of [
    ["newsletter-on-privacy-page.html", "no_fields"],
    ["opt-out-code-step.html", "no_button"],
    ["not-found-contact.html", "no_fields"],
  ]) {
    const { openPage, pages } = seam(fixtureName)
    const { ctx } = ctxFor(t, { openPage })
    const [item] = buildPlan(PERSON, [formProvider()])
    const result = await sendFormAuto(item, ctx)
    assert.equal(result.outcome, outcome, fixtureName)
    assert.deepEqual(pages, [[]], `${fixtureName}: nothing was sent`)
  }
})

test("a starred field left empty stops the form; a form the page keeps open does not count as sent; a late form is waited for", async (t) => {
  if (skipReason) return t.skip(skipReason)
  const run = async (name) => {
    const { openPage, pages } = seam(name)
    const { files, ctx } = ctxFor(t, { openPage })
    const [item] = buildPlan(PERSON, [formProvider()])
    const result = await sendFormAuto(item, ctx)
    return { result, pages, logged: readEntries(files.formsLog)[0] }
  }
  const starred = await run("opt-out-star-required.html")
  assert.equal(starred.result.outcome, "missing")
  assert.match(starred.result.detail, /Job title/)
  assert.deepEqual(starred.pages, [[]])
  const kept = await run("opt-out-not-taken.html")
  assert.deepEqual([kept.result.outcome, kept.logged.outcome, kept.logged.emails.length, kept.pages.length], ["not_accepted", "not_submitted", 0, 1])
  const late = await run("opt-out-late.html")
  assert.equal(late.result.outcome, "submitted")
  assert.equal(late.pages.length, PERSON.emails.length)
})

test("a form on a form service many companies share is not even opened", async (t) => {
  const files = tempHome(t)
  let opened = 0
  const openPage = async () => {
    opened++
    throw new Error("must not open")
  }
  const [item] = buildPlan(PERSON, [formProvider({ formUrl: "https://docs.google.com/forms/d/e/abc/viewform", trustedDomains: ["example.net"] })])
  const result = await sendFormAuto(item, { profile: PERSON, context: null, openPage, ai: mappingAi({}), logFile: files.formsLog, now: NOW })
  assert.equal(result.outcome, "untrusted")
  assert.equal(opened, 0)
  assert.equal(readEntries(files.formsLog)[0].outcome, "not_submitted")
})

test("a page that leads away from the provider's own site gets nothing typed and nothing pressed", async (t) => {
  if (skipReason) return t.skip(skipReason)
  const { openPage, pages } = seam("opt-out-basic.html", "({ sent: window.__submissions.length, email: document.getElementById('email').value })")
  // The real trust rule: a file: address is not the provider's ground.
  const { ctx } = ctxFor(t, { openPage, trustRule: urlIsTrusted })
  const [item] = buildPlan(PERSON, [formProvider({ formRecipe: BASIC_RECIPE, formRecipeNote: "A fixture." })])
  const result = await sendFormAuto(item, ctx)
  assert.equal(result.outcome, "untrusted")
  assert.deepEqual(pages, [{ sent: 0, email: "" }])
})

test("a confirmation link: the one confirm button is pressed, and not the cookie or log in buttons", async (t) => {
  if (skipReason) return t.skip(skipReason)
  const { openPage, pages, asked } = seam("confirm-button.html", "window.__confirmed")
  const { ctx } = ctxFor(t, { openPage })
  const [item] = buildPlan(PERSON, [formProvider()])
  const link = "https://privacy.example.net/verify?token=abc"
  const out = await followLink(link, item, ctx)
  assert.equal(out.result, "confirmed")
  assert.match(out.detail, /pressed "Confirm removal"/)
  assert.deepEqual(asked, [link])
  assert.deepEqual(pages, [1])
})

test("a confirmation link whose page already confirms: nothing is pressed", async (t) => {
  if (skipReason) return t.skip(skipReason)
  const { openPage, pages } = seam("confirm-done.html", "window.__clicked")
  const { ctx } = ctxFor(t, { openPage })
  const [item] = buildPlan(PERSON, [formProvider()])
  const out = await followLink("https://privacy.example.net/verify?token=abc", item, ctx)
  assert.deepEqual([out.result, out.detail], ["confirmed", "the page confirmed the request"])
  assert.deepEqual(pages, [0])
})

test("a confirmation link that lands outside the provider's own site: nothing is pressed", async (t) => {
  if (skipReason) return t.skip(skipReason)
  const { openPage, pages } = seam("confirm-button.html", "window.__confirmed")
  const { ctx } = ctxFor(t, { openPage, trustRule: urlIsTrusted })
  const [item] = buildPlan(PERSON, [formProvider()])
  const out = await followLink("https://privacy.example.net/verify?token=abc", item, ctx)
  assert.equal(out.result, "untrusted")
  assert.match(out.detail, /did nothing there/)
  assert.deepEqual(pages, [0])
})

test("a confirmation link to a page with a captcha is left alone", async (t) => {
  if (skipReason) return t.skip(skipReason)
  const { openPage, pages } = seam("opt-out-recaptcha.html", "window.__submissions.length")
  const { ctx } = ctxFor(t, { openPage, ai: mappingAi({ Email: "email" }) })
  const [item] = buildPlan(PERSON, [formProvider()])
  const out = await followLink("https://privacy.example.net/verify?token=abc", item, ctx)
  assert.equal(out.result, "captcha")
  assert.deepEqual(pages, [0])
})
