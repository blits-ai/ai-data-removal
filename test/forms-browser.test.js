// The form filling in a real browser, on local fixture pages opened as file:
// addresses. Nothing here opens a provider's page and nothing is submitted:
// every fixture records submissions in window.__submissions, and each test
// checks that list stays empty.
//
// Needs Google Chrome or Microsoft Edge installed (playwright-core drives the
// installed browser, headless here). Without one these tests are skipped.

import assert from "node:assert/strict"
import { join } from "node:path"
import { pathToFileURL } from "node:url"
import { after, before, test } from "node:test"
import { sanitizeDescription } from "../src/ai/mapping.js"
import { fillWithMapping, fillWithRecipe } from "../src/forms/interpreter.js"
import { launchBrowser, openFormPage } from "../src/forms/page.js"
import { formFieldValues } from "../src/forms/recipe.js"
import { runOneForm } from "../src/forms/run.js"
import { urlIsTrusted } from "../src/forms/trust.js"
import { readEntries } from "../src/log.js"
import { renderRequest } from "../src/mail/build.js"
import { buildPlan } from "../src/plan.js"
import { PERSON, ROOT, personSecrets, provider, scriptedIo, tempHome } from "./support/helpers.js"

const FIXTURES = join(ROOT, "test", "fixtures", "forms")
const fixture = (name) => pathToFileURL(join(FIXTURES, name)).href
const FAST = { formWaitMs: 2_000, stepWaitMs: 1_500, waitForMs: 3_000 }
const TEXT = renderRequest(PERSON, provider(), "gdpr").body
const VALUES = formFieldValues(PERSON, TEXT)
const trustFixtures = (url) => url.startsWith("file:")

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

async function open(name, isTrusted = trustFixtures) {
  const page = await openFormPage(launched.context, isTrusted)
  await page.goto(fixture(name))
  return page
}

const submissions = (page) => page.page.evaluate("window.__submissions ? window.__submissions.length : 0")
const valueOf = (page, sel) => page.page.locator(sel).inputValue()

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
    // A recipe that lists the submit button as a step by mistake: it is never pressed.
    { action: "click", selector: "#send" },
  ],
  captcha: { kind: "none", siteKeySelector: null },
  submitSelector: "#send",
  success: { textIncludes: ["Your request has been received"], urlIncludes: null },
}

test("a recipe fills the form and never presses submit", async (t) => {
  if (skipReason) return t.skip(skipReason)
  const page = await open("opt-out-basic.html")
  t.after(() => page.close())
  const report = await fillWithRecipe(page, BASIC_RECIPE, VALUES, FAST)
  assert.equal(report.formFound, true)
  assert.equal(report.filled, 6)
  assert.deepEqual(report.forPerson, [])
  assert.equal(await valueOf(page, "#first"), "Alex")
  assert.equal(await valueOf(page, "#last"), "Examplestone")
  assert.equal(await valueOf(page, "#email"), "alex.examplestone@example.com")
  assert.equal(await valueOf(page, "#country"), "NL")
  assert.equal(await valueOf(page, "#type"), "delete")
  assert.ok((await valueOf(page, "#message")).startsWith("Dear Example Data privacy team,"))
  assert.equal(await page.page.isChecked("#consent"), true)
  assert.equal(await page.page.isChecked("#newsletter"), false)
  assert.equal(await submissions(page), 0, "the form was not submitted")
  assert.equal(await page.page.isHidden("#done"), true)
})

test("a click step that would submit is refused even when it is not the recipe's submit selector", async (t) => {
  if (skipReason) return t.skip(skipReason)
  const page = await open("opt-out-basic.html")
  t.after(() => page.close())
  // Fill the two fields the fixture checks, then try to press the button through a click step.
  const recipe = { ...BASIC_RECIPE, submitSelector: "button.not-there", steps: [{ action: "fill", selector: "#email", field: "email" }, { action: "check", selector: "#consent" }, { action: "click", selector: "button#send" }] }
  await fillWithRecipe(page, recipe, VALUES, FAST)
  assert.equal(await page.click("#send"), false)
  assert.equal(await submissions(page), 0)
})

test("a two page form: a Next button is clicked, the second page waited for, still no submit", async (t) => {
  if (skipReason) return t.skip(skipReason)
  const page = await open("opt-out-two-pages.html")
  t.after(() => page.close())
  const recipe = {
    ...BASIC_RECIPE,
    formSelector: "#optout-form",
    steps: [
      { action: "fill", selector: "#email", field: "email" },
      { action: "click", selector: "#next" },
      { action: "wait_for", selector: "#page-2" },
      { action: "select_value", selector: "#type", value: "erasure" },
      { action: "fill", selector: "#name", field: "full_name" },
    ],
  }
  const report = await fillWithRecipe(page, recipe, VALUES, FAST)
  assert.equal(report.filled, 3)
  assert.equal(await valueOf(page, "#type"), "erasure")
  assert.equal(await valueOf(page, "#name"), "Alex Examplestone")
  assert.equal(await submissions(page), 0)
})

test("a recipe that no longer fits the page fills nothing", async (t) => {
  if (skipReason) return t.skip(skipReason)
  const page = await open("opt-out-changed.html")
  t.after(() => page.close())
  const report = await fillWithRecipe(page, BASIC_RECIPE, VALUES, FAST)
  assert.equal(report.formFound, false)
  assert.equal(report.filled, 0)
  assert.equal(await valueOf(page, "#contact-email"), "")
})

test("a missing value or option is left for the person, the rest is filled", async (t) => {
  if (skipReason) return t.skip(skipReason)
  const page = await open("opt-out-basic.html")
  t.after(() => page.close())
  const values = { ...VALUES, country_code: "US", first_name: null }
  const report = await fillWithRecipe(page, BASIC_RECIPE, values, FAST)
  assert.deepEqual(report.forPerson.map((p) => [p.field, p.reason]), [
    ["first_name", "your profile has no value for it"],
    ["country_code", "the form's list has no matching option"],
  ])
  assert.equal(await valueOf(page, "#email"), "alex.examplestone@example.com")
})

test("nothing is filled on a page outside the trusted ground, and filling stops when the page leaves it", async (t) => {
  if (skipReason) return t.skip(skipReason)
  const untrusted = await open("opt-out-basic.html", () => false)
  t.after(() => untrusted.close())
  const r1 = await fillWithRecipe(untrusted, BASIC_RECIPE, VALUES, FAST)
  assert.equal(r1.leftTrusted, true)
  assert.equal(r1.filled, 0)
  assert.equal(await valueOf(untrusted, "#email"), "")

  // Trusted for the first value only, as if the page moved to another host after it.
  let allowed = 1
  const page = await openFormPage(launched.context, () => allowed-- > 0)
  t.after(() => page.close())
  await page.page.goto(fixture("opt-out-basic.html"))
  allowed = 3
  const r2 = await fillWithRecipe(page, BASIC_RECIPE, VALUES, FAST)
  assert.equal(r2.leftTrusted, true)
  assert.equal(await valueOf(page, "#first"), "Alex")
  assert.equal(await valueOf(page, "#last"), "", "nothing after the page left the trusted ground")
})

test("a captcha or bot check is detected to tell the person, nothing more", async (t) => {
  if (skipReason) return t.skip(skipReason)
  const cases = [
    ["opt-out-basic.html", null],
    ["opt-out-recaptcha.html", "recaptcha_v2"],
    ["opt-out-recaptcha-v3.html", "recaptcha_v3"],
    ["opt-out-turnstile.html", "turnstile"],
    ["opt-out-turnstile-scripted.html", "turnstile"],
  ]
  for (const [name, kind] of cases) {
    const page = await open(name)
    assert.equal(await page.detectCaptcha(), kind, name)
    if (name === "opt-out-recaptcha.html") {
      assert.equal(await page.page.inputValue("#g-recaptcha-response"), "", "the captcha field is never touched")
      assert.equal(await page.page.evaluate("window.__captchaCallback"), null)
    }
    await page.close()
  }
})

test("the form description has labels, types and options, and no value", async (t) => {
  if (skipReason) return t.skip(skipReason)
  const page = await open("opt-out-basic.html")
  t.after(() => page.close())
  await page.page.fill("#email", "typed.before@example.com")
  const d = await page.describeFields()
  assert.equal(d.heading, "Remove my data")
  const byName = Object.fromEntries(d.fields.map((f) => [f.name, f]))
  assert.equal(byName.email.kind, "email")
  assert.equal(byName.email.label, "Work email")
  assert.deepEqual(byName.country.options.map((o) => o.value), ["", "NL", "GB", "DE"])
  assert.equal(byName.message.kind, "textarea")
  assert.equal(byName.consent.kind, "checkbox")
  assert.equal(byName.website, undefined, "a hidden trap field is not described")
  assert.ok(!JSON.stringify(d).includes("typed.before@example.com"), "values are never read")
  assert.equal(await page.page.getAttribute("#email", "data-aidr-field"), byName.email.id)
})

test("a form without a recipe is filled from an AI mapping; the model sees no profile value", async (t) => {
  if (skipReason) return t.skip(skipReason)
  const files = tempHome(t)
  const p = provider({
    slug: "rights-co",
    name: "Rights Co",
    channel: "form",
    privacyEmail: null,
    privacyEmailSourceUrl: null,
    formUrl: "https://privacy.rights-co.example.net/form",
    formSourceUrl: "https://rights-co.example.net/privacy",
    trustedDomains: ["rights-co.example.net"],
  })
  const [item] = buildPlan(PERSON, [p])
  const seen = []
  const ai = {
    name: "openai",
    model: "mock",
    async proposeFieldMapping({ form, profileFields }) {
      seen.push(JSON.stringify({ form, profileFields }))
      const id = (label) => form.fields.find((f) => f.label.startsWith(label)).id
      return {
        fields: [
          { field_id: id("Full name"), action: "fill", profile_field: "full_name", option_value: null },
          { field_id: id("Email address"), action: "fill", profile_field: "email", option_value: null },
          { field_id: id("What would you like"), action: "choose", profile_field: null, option_value: "erase" },
          { field_id: id("Country of residence"), action: "choose", profile_field: "country_name", option_value: null },
          { field_id: id("Tell us more"), action: "fill", profile_field: "request_text", option_value: null },
          { field_id: id("I am the person"), action: "check", profile_field: null, option_value: null },
          { field_id: id("Keep me informed"), action: "leave_empty", profile_field: null, option_value: null },
        ],
      }
    },
  }
  let fp = null
  const openPage = async (context, isTrusted, hooks) => {
    fp = await openFormPage(context, isTrusted, hooks)
    const real = fp.goto.bind(fp)
    fp.goto = () => real(fixture("opt-out-radio.html"))
    const close = fp.close.bind(fp)
    fp.close = async () => {
      // Read the page before the tab closes.
      fp.snapshot = {
        name: await fp.page.inputValue("#fullname"),
        mail: await fp.page.inputValue("#mail"),
        erase: await fp.page.isChecked("input[value=erase]"),
        where: await fp.page.inputValue("#where"),
        details: await fp.page.inputValue("#details"),
        own: await fp.page.isChecked("#own"),
        marketing: await fp.page.isChecked("#marketing"),
        submissions: await submissions(fp),
      }
      await close()
    }
    return fp
  }
  const { io, text } = scriptedIo(["n"])
  const outcome = await runOneForm(item, {
    io,
    profile: PERSON,
    logFile: files.formsLog,
    context: launched.context,
    openPage,
    ai,
    trustRule: (url, trusted) => trustFixtures(url) || urlIsTrusted(url, trusted),
    timing: FAST,
  })
  assert.equal(outcome, "not_submitted")
  assert.equal(seen.length, 1)
  for (const secret of personSecrets(PERSON, TEXT)) assert.ok(!seen[0].includes(secret), `the model saw "${secret}"`)
  assert.deepEqual(fp.snapshot, {
    name: "Alex Examplestone",
    mail: "alex.examplestone@example.com",
    erase: true,
    where: "nl",
    details: fp.snapshot.details,
    own: true,
    marketing: false,
    submissions: 0,
  })
  assert.ok(fp.snapshot.details.startsWith("Dear Rights Co privacy team,"))
  assert.match(text(), /Filled in with the AI mapping/)
  assert.match(text(), /It gets the form's field list only, none of your details/)
  assert.equal(readEntries(files.formsLog)[0].method, "ai")
})

test("the whole form step with a tested recipe: filled, never submitted, the person's answer logged", async (t) => {
  if (skipReason) return t.skip(skipReason)
  const files = tempHome(t)
  const p = provider({
    slug: "example-optout",
    name: "Example Optout",
    channel: "form",
    privacyEmail: null,
    privacyEmailSourceUrl: null,
    formUrl: BASIC_RECIPE.url,
    formSourceUrl: "https://example.net/privacy",
    trustedDomains: ["example.net"],
    formRecipe: BASIC_RECIPE,
    formRecipeNote: "Tested against the live form on 2026-12-09, never submitted; a fixture.",
  })
  const [item] = buildPlan(PERSON, [p])
  let opened = null
  const openPage = async (context, isTrusted, hooks) => {
    opened = await openFormPage(context, isTrusted, hooks)
    const real = opened.goto.bind(opened)
    opened.goto = (url) => {
      assert.equal(url, BASIC_RECIPE.url)
      return real(fixture("opt-out-basic.html"))
    }
    const close = opened.close.bind(opened)
    opened.close = async () => {
      opened.submitted = await submissions(opened)
      await close()
    }
    return opened
  }
  const { io, text } = scriptedIo(["y"])
  const outcome = await runOneForm(item, {
    io,
    profile: PERSON,
    logFile: files.formsLog,
    context: launched.context,
    openPage,
    ai: null,
    trustRule: (url, trusted) => trustFixtures(url) || urlIsTrusted(url, trusted),
    timing: FAST,
  })
  assert.equal(outcome, "submitted")
  assert.equal(opened.submitted, 0, "the tool did not submit; in real use the person presses the button")
  assert.match(text(), /Filled in with the tested recipe/)
  assert.match(text(), /The tool does not press it/)
  const [entry] = readEntries(files.formsLog)
  assert.deepEqual([entry.slug, entry.outcome, entry.method, entry.successTextSeen], ["example-optout", "submitted", "recipe", false])
})

test("a page that shows nothing of the person gives a description the scrubbing leaves unchanged", async (t) => {
  if (skipReason) return t.skip(skipReason)
  const page = await open("opt-out-radio.html")
  t.after(() => page.close())
  const raw = await page.describeFields()
  const clean = sanitizeDescription(raw, VALUES, PERSON.emails)
  assert.deepEqual(clean, raw, "a page that shows nothing of the person needs no scrubbing")
  for (const secret of personSecrets(PERSON, TEXT)) assert.ok(!JSON.stringify(raw).includes(secret))
  const d = await fillWithMapping(page, raw, [], VALUES)
  assert.equal(d.filled, 0)
})

test("a text longer than the field allows is left for the person instead of being cut off", async (t) => {
  if (skipReason) return t.skip(skipReason)
  const page = await open("opt-out-radio.html")
  t.after(() => page.close())
  await page.page.evaluate(() => document.querySelector("#details").setAttribute("maxlength", "200"))
  const description = await page.describeFields()
  const details = description.fields.find((f) => f.name === "details")
  assert.equal(details.maxLength, 200)
  const action = { fieldId: details.id, kind: "textarea", label: "Tell us more", action: "fill", profileField: "request_text", optionValue: null }
  const report = await fillWithMapping(page, description, [action], VALUES)
  assert.equal(report.filled, 0)
  assert.match(report.forPerson[0].reason, /at most 200 characters/)
  assert.equal(await valueOf(page, "#details"), "")
})
