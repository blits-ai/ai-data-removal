// The built in form reader (src/forms/rules.js): which value goes where, by
// the form's own words, with no model. The forms here are plain descriptions
// in the shape FormPage.readForm returns; every name is invented.

import assert from "node:assert/strict"
import { test } from "node:test"
import { isSendButton, looksLikePrivacyForm, mapByRules } from "../src/forms/rules.js"

let n = 0
function field(kind, label, extra = {}) {
  return { id: `f${++n}`, kind, label, name: "", placeholder: "", required: false, maxLength: null, options: [], ...extra }
}
const options = (...labels) => labels.map((label) => ({ value: label.toLowerCase().replace(/\W+/g, "-"), label }))
function form(fields, extra = {}) {
  return { pageTitle: "Opt out | Example Data", heading: "Remove my data", formText: "", pagePath: "/privacy/opt-out", fields, ...extra }
}
const mapped = (result) => Object.fromEntries(result.actions.map((a) => [a.label, a.profileField ?? a.optionValue ?? a.action]))

test("text fields are placed by their own words", () => {
  const result = mapByRules(
    form([
      field("text", "First name"),
      field("text", "Last name"),
      field("text", "Company name"),
      field("email", "Work email"),
      field("text", "LinkedIn profile URL"),
      field("tel", "Phone"),
      field("text", "Job title", { required: true }),
      field("text", "Website (leave blank)"),
      field("text", "Username"),
      field("textarea", "Anything else we should know?"),
    ]),
  )
  assert.equal(result.ok, true)
  assert.deepEqual(mapped(result), {
    "First name": "first_name",
    "Last name": "last_name",
    "Company name": "company",
    "Work email": "email",
    "LinkedIn profile URL": "linkedin_url",
    Phone: "phone",
    "Anything else we should know?": "request_text",
  })
})

test("a field without a label is read from its name or its example", () => {
  const result = mapByRules(form([field("text", "", { name: "fname-field", placeholder: "Jane" }), field("text", "", { name: "lname-field", placeholder: "Doe" }), field("text", "", { name: "contact-field", placeholder: "jane.doe@example.com" })]))
  assert.equal(result.ok, true)
  assert.deepEqual(result.actions.map((a) => a.profileField), ["first_name", "last_name", "email"])
})

test("choices: the country, the person themselves, and erasure before any other right", () => {
  const countries = options("Afghanistan", "France", "Germany", "Netherlands", ...Array.from({ length: 20 }, (_, i) => `Country ${i}`))
  const result = mapByRules(
    form([
      field("email", "Email address"),
      field("select", "Country of residence", { options: countries }),
      field("select", "", { options: countries }),
      field("radio", "What would you like us to do?", { options: options("Send me a copy of my data", "Delete my data", "Opt out of the sale of my data") }),
      field("select", "I am submitting this request as", { options: options("An authorized agent", "Myself") }),
      field("select", "Which law applies to you?", { options: options("CCPA (California)", "GDPR (Europe)") }),
      field("select", "How did you hear about us?", { options: options("A friend", "Search") }),
    ]),
    { countryCode: "NL" },
  )
  assert.equal(result.ok, true)
  const byLabel = mapped(result)
  assert.equal(byLabel["Country of residence"], "country_name")
  assert.equal(byLabel["What would you like us to do?"], "delete-my-data")
  assert.equal(byLabel["I am submitting this request as"], "myself")
  assert.equal(byLabel["Which law applies to you?"], "gdpr-europe-")
  assert.equal("How did you hear about us?" in byLabel, false)
  assert.equal(result.actions.filter((a) => a.profileField === "country_name").length, 2, "a long list of countries without a label is still a country list")
})

test("boxes: the request and a confirmation are ticked, a newsletter and another right never", () => {
  const result = mapByRules(
    form([
      field("email", "Email"),
      field("checkbox", "Opt-out of any sales or sharing of your personal information"),
      field("checkbox", "Delete your data from our commercial dataset"),
      field("checkbox", "Send me a copy of my data"),
      field("checkbox", "I confirm that I am the person this request is about"),
      field("checkbox", "Subscribe to product news and offers", { required: true }),
      field("checkbox", "Remember this device"),
    ]),
  )
  assert.equal(result.ok, true)
  assert.deepEqual(
    result.actions.filter((a) => a.action === "check").map((a) => a.label),
    ["Opt-out of any sales or sharing of your personal information", "Delete your data from our commercial dataset", "I confirm that I am the person this request is about"],
  )
})

test("only a form that says it is for a privacy request is read", () => {
  const email = () => [field("email", "Email")]
  assert.equal(mapByRules(form(email())).ok, true)
  assert.equal(mapByRules(form(email(), { pageTitle: "Example Data", heading: "Welcome", pagePath: "/" })).ok, false, "nothing on the page speaks of a request")
  assert.equal(mapByRules(form(email(), { formText: "Stay up to date. By signing up you agree to our privacy policy." })).ok, false, "a newsletter box on the opt out page")
  assert.equal(mapByRules(form(email(), { formText: "Unsubscribe and remove my data. Email" })).ok, true)
  assert.equal(mapByRules(form(email(), { pageTitle: "Page not found - Example Data" })).ok, false, "an error page with a contact form")
  assert.equal(mapByRules(form([field("text", "Search")])).ok, false, "no field for an address")
  assert.equal(looksLikePrivacyForm(form([], { pageTitle: "Access to this page has been denied", heading: "" })), false)
})

test("only a button that sends a request is pressed", () => {
  for (const words of ["Submit", "Send removal request", "Submit Privacy Request", "Opt out", "Verstuur", "Delete my data"]) assert.equal(isSendButton(words), true, words)
  for (const words of ["Get code", "Send code", "Next", "Continue", "Subscribe", "Sign up", "Book a demo", "Search", ""]) assert.equal(isSendButton(words), false, words)
})
