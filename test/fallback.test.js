// The human fallback: no browser, an untrusted form page, or a recipe that no
// longer fits. The tool prints each value with its label, asks whether the
// form went through, and logs the answer. No real page is opened.

import assert from "node:assert/strict"
import { test } from "node:test"
import { formsCommand } from "../src/commands/forms.js"
import { runOneForm } from "../src/forms/run.js"
import { readEntries } from "../src/log.js"
import { buildPlan } from "../src/plan.js"
import { saveProfile } from "../src/profile.js"
import { PERSON, provider, scriptedIo, tempHome } from "./support/helpers.js"

const FORM_PROVIDER = provider({
  slug: "form-co",
  name: "Form Co",
  channel: "form",
  privacyEmail: null,
  privacyEmailSourceUrl: null,
  formUrl: "https://privacy.form-co.example.net/opt-out",
  formSourceUrl: "https://form-co.example.net/privacy",
  trustedDomains: ["form-co.example.net"],
  confirmationMode: "link_to_person",
})

/** A page that records what is done to it and never loads anything. */
function fakePage(url) {
  const calls = []
  return {
    calls,
    goto: async (u) => void calls.push(["goto", u]),
    currentUrl: () => url,
    isTrustedNow: () => false,
    waitForSelector: async () => true,
    fill: async (...a) => void calls.push(["fill", ...a]),
    selectOption: async (...a) => void calls.push(["select", ...a]),
    check: async (...a) => void calls.push(["check", ...a]),
    click: async (...a) => void calls.push(["click", ...a]),
    describeFields: async () => {
      calls.push(["describe"])
      return { pageTitle: "", heading: "", fields: [] }
    },
    detectCaptcha: async () => null,
    bodyText: async () => "",
    close: async () => void calls.push(["close"]),
  }
}

test("without a browser every value is printed with its label, and the answer is logged", async (t) => {
  const files = tempHome(t)
  const [item] = buildPlan(PERSON, [FORM_PROVIDER])
  const { io, text } = scriptedIo(["n"])
  const outcome = await runOneForm(item, { io, profile: PERSON, logFile: files.formsLog, context: null, openPage: null, ai: null, now: () => new Date("2026-12-10T10:00:00Z") })
  assert.equal(outcome, "not_submitted")
  const out = text()
  assert.match(out, /Form: https:\/\/privacy\.form-co\.example\.net\/opt-out/)
  assert.match(out, /Open the address above in your browser/)
  assert.match(out, /Full name\s+Alex Examplestone/)
  assert.match(out, /First name\s+Alex/)
  assert.match(out, /Email address\s+alex\.examplestone@example\.com/)
  assert.match(out, /Company\s+Examplestone Widgets/)
  assert.match(out, /Country\s+Netherlands/)
  assert.match(out, /Phone number\s+\+44 7700 900123/)
  assert.match(out, /LinkedIn profile\s+https:\/\/www\.linkedin\.com\/in\/alex-examplestone-synthetic/)
  assert.match(out, /----- start of request text -----\nDear Form Co privacy team,[\s\S]+by email to the address I gave in this form[\s\S]+----- end of request text -----/)
  assert.match(out, /mails a link to the address you entered/)
  assert.match(out, /The tool does not press it/)
  assert.match(out, /Did the form of Form Co go through\?/)
  assert.deepEqual(readEntries(files.formsLog), [
    { slug: "form-co", provider: "Form Co", outcome: "not_submitted", method: "manual", formUrl: "https://privacy.form-co.example.net/opt-out", textKind: "gdpr", successTextSeen: null, at: "2026-12-10T10:00:00.000Z" },
  ])
})

test("a form on a shared host that the list cannot tie to the provider is opened but never filled", async (t) => {
  const files = tempHome(t)
  const shared = { ...FORM_PROVIDER, formUrl: "https://dsr.trustsuperset.com/?orgId=123", trustedDomains: ["form-co.example.net", "dsr.trustsuperset.com"] }
  const [item] = buildPlan(PERSON, [shared])
  const page = fakePage(shared.formUrl)
  const ai = { name: "openai", model: "test", proposeFieldMapping: async () => assert.fail("the AI must not be asked about an untrusted page") }
  const { io, text } = scriptedIo(["y"])
  const outcome = await runOneForm(item, { io, profile: PERSON, logFile: files.formsLog, context: {}, openPage: async () => page, ai })
  assert.equal(outcome, "submitted")
  assert.deepEqual(page.calls.map((c) => c[0]), ["goto", "close"], "opened, nothing filled, nothing described")
  assert.match(text(), /form service many companies use/)
  assert.match(text(), /Email address\s+alex\.examplestone@example\.com/)
  assert.equal(readEntries(files.formsLog)[0].method, "manual")
})

test("skip logs a skip, and stop ends the run without a log line", async (t) => {
  const files = tempHome(t)
  const [item] = buildPlan(PERSON, [FORM_PROVIDER])
  const skip = scriptedIo(["s"])
  assert.equal(await runOneForm(item, { io: skip.io, profile: PERSON, logFile: files.formsLog, context: null, ai: null }), "skipped")
  const quit = scriptedIo(["q"])
  assert.equal(await runOneForm(item, { io: quit.io, profile: PERSON, logFile: files.formsLog, context: null, ai: null }), "quit")
  assert.deepEqual(readEntries(files.formsLog).map((e) => e.outcome), ["skipped"])
})

test("the forms command without a browser walks the form only providers and skips what you sent", async (t) => {
  const files = tempHome(t)
  saveProfile(files.profile, PERSON)
  const noBrowser = async () => {
    throw new Error("No browser in this test.")
  }
  // First run: open the first form and say it went through, then stop.
  const first = scriptedIo(["o", "y", "q"])
  const r1 = await formsCommand({ io: first.io, files, flags: { "no-ai": true }, env: {}, now: () => new Date(), seams: { launchBrowser: noBrowser } })
  assert.equal(r1.submitted, 1)
  assert.match(first.text(), /No browser in this test/)
  const firstName = readEntries(files.formsLog)[0].provider
  const todo = (out) => Number(out.match(/(\d+) forms? to do/)[1])
  // Second run: that form is skipped.
  const second = scriptedIo(["q"])
  await formsCommand({ io: second.io, files, flags: { "no-ai": true }, env: {}, now: () => new Date(), seams: { launchBrowser: noBrowser } })
  assert.match(second.text(), /1 form you already sent is skipped/)
  assert.equal(todo(second.text()), todo(first.text()) - 1)
  assert.ok(!second.text().includes(`: ${firstName}\n`), "the form you sent is not offered again")
})
