// The form recipe format and the values a form gets.

import assert from "node:assert/strict"
import { test } from "node:test"
import { formFieldValues, isSubmitConfirmed, parseFormRecipe, recipeFields, selectorProblem } from "../src/forms/recipe.js"
import { renderRequest } from "../src/mail/build.js"
import { loadRegistry } from "../src/registry.js"
import { PERSON, US_PERSON, provider } from "./support/helpers.js"

const GOOD = {
  version: 1,
  url: "https://privacy.example.net/opt-out",
  formSelector: "#optout-form",
  steps: [
    { action: "fill", selector: "#email", field: "email" },
    { action: "select_value", selector: "#type", value: "delete" },
    { action: "check", selector: "#consent" },
  ],
  captcha: { kind: "none", siteKeySelector: null },
  submitSelector: "#send",
  success: { textIncludes: ["Your request has been received"], urlIncludes: null },
}

test("every recipe in the list parses", () => {
  const { registry } = loadRegistry()
  for (const p of registry.providers.filter((x) => x.formRecipe)) {
    const parsed = parseFormRecipe(p.formRecipe)
    assert.equal(parsed.ok, true, `${p.slug}: ${parsed.errors?.join("; ")}`)
    assert.equal(p.formUrl, parsed.recipe.url, `${p.slug}: formUrl and recipe url agree`)
    assert.equal(p.hasCaptcha, parsed.recipe.captcha.kind !== "none", `${p.slug}: hasCaptcha agrees with the recipe`)
  }
})

test("a valid recipe is returned normalised", () => {
  const parsed = parseFormRecipe(GOOD)
  assert.equal(parsed.ok, true)
  assert.deepEqual(recipeFields(parsed.recipe), ["email"])
})

test("a recipe outside the format is refused with a reason", () => {
  const bad = (patch) => parseFormRecipe({ ...GOOD, ...patch })
  assert.match(bad({ extra: 1 }).errors.join(), /Unknown keys: extra/)
  assert.match(bad({ url: "http://privacy.example.net/" }).errors.join(), /https/)
  assert.match(bad({ url: "https://192.168.1.1/form" }).errors.join(), /IP address/)
  assert.match(bad({ url: "https://user:pw@example.net/" }).errors.join(), /user name or password/)
  assert.match(bad({ formSelector: "form { color: red }" }).errors.join(), /cannot have/)
  assert.match(bad({ submitSelector: "button[type=submit" }).errors.join(), /never closed/)
  assert.match(bad({ steps: [{ action: "check", selector: "#x" }] }).errors.join(), /at least one value/)
  assert.match(bad({ steps: [{ action: "fill", selector: "#x", field: "password" }] }).errors.join(), /field must be one of/)
  assert.match(bad({ steps: [{ action: "type", selector: "#x" }] }).errors.join(), /unknown action/)
  assert.match(bad({ captcha: { kind: "none", siteKeySelector: "#k" } }).errors.join(), /must be null/)
  assert.match(bad({ success: { textIncludes: [], urlIncludes: null } }).errors.join(), /success needs/)
  assert.equal(selectorProblem("form:has(#a) input[name=\"b\"]"), null)
})

test("a form gets the first address, the profile values and the form version of the text", () => {
  const p = provider()
  const text = renderRequest(PERSON, p, "gdpr").body
  const v = formFieldValues(PERSON, text)
  assert.equal(v.email, "alex.examplestone@example.com")
  assert.equal(v.full_name, "Alex Examplestone")
  assert.equal(v.country_name, "Netherlands")
  assert.equal(v.country_code, "NL")
  assert.equal(v.company, "Examplestone Widgets")
  assert.ok(v.request_text.includes("by email to the address I gave in this form"))
  const sparse = formFieldValues(US_PERSON, renderRequest(US_PERSON, p, "plain").body)
  assert.deepEqual([sparse.company, sparse.phone, sparse.linkedin_url], [null, null, null])
})

test("only a success text that is new on the page counts", () => {
  const success = { textIncludes: ["request has been received"], urlIncludes: "/thanks" }
  assert.equal(isSubmitConfirmed(success, { text: "Form", url: "https://x/a" }, { text: "Your request has been received", url: "https://x/a" }), true)
  assert.equal(isSubmitConfirmed(success, { text: "request has been received", url: "https://x/a" }, { text: "request has been received", url: "https://x/a" }), false)
  assert.equal(isSubmitConfirmed(success, { text: "", url: "https://x/a" }, { text: "", url: "https://x/thanks" }), true)
})
