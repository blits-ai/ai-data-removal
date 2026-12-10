// Which providers a profile leads to: the jurisdiction rule and the region rule.

import assert from "node:assert/strict"
import { test } from "node:test"
import { inGdprArea, parseCountry } from "../src/countries.js"
import { isRegionLeftOut, personCountries, requestJurisdiction } from "../src/jurisdiction.js"
import { buildPlan, planCounts } from "../src/plan.js"
import { loadRegistry } from "../src/registry.js"
import { PERSON, US_PERSON, provider } from "./support/helpers.js"

test("the GDPR text when the person lives in the EU, the EEA or the UK, or the provider is established there", () => {
  assert.equal(requestJurisdiction("NL", "US"), "gdpr")
  assert.equal(requestJurisdiction("GB", null), "gdpr")
  assert.equal(requestJurisdiction("NO", "US"), "gdpr")
  assert.equal(requestJurisdiction("US", "DE"), "gdpr")
  assert.equal(requestJurisdiction("US", "GB"), "gdpr")
  assert.equal(requestJurisdiction("US", "US"), "plain")
  assert.equal(requestJurisdiction("US", null), "plain")
  assert.equal(requestJurisdiction("CH", "US"), "plain", "Switzerland is not in the EU, the EEA or the UK")
  assert.equal(requestJurisdiction("ca", "il"), "plain")
  assert.ok(inGdprArea("gb") && inGdprArea("IS") && !inGdprArea("CH") && !inGdprArea(""))
})

test("a provider limited to regions gets a request only when the person lives or works in one", () => {
  assert.equal(isRegionLeftOut([], ["NL"]), false)
  assert.equal(isRegionLeftOut(null, ["NL"]), false)
  assert.equal(isRegionLeftOut(["GB"], ["NL"]), true)
  assert.equal(isRegionLeftOut(["GB"], ["NL", "GB"]), false, "a country of work counts")
  assert.equal(isRegionLeftOut(["US", "CA"], ["us"]), false)
  assert.deepEqual(personCountries({ countryCode: "nl", workCountryCodes: ["DE", "NL", "de"] }), ["NL", "DE"])
})

test("countries are read from codes, names and common aliases", () => {
  assert.equal(parseCountry("nl"), "NL")
  assert.equal(parseCountry("Netherlands"), "NL")
  assert.equal(parseCountry("the netherlands"), "NL")
  assert.equal(parseCountry("UK"), "GB")
  assert.equal(parseCountry("United Kingdom"), "GB")
  assert.equal(parseCountry("Germany"), "DE")
  assert.equal(parseCountry("Atlantis"), null)
})

test("the plan says how each provider is reached", () => {
  const providers = [
    provider({ slug: "mail-only" }),
    provider({ slug: "form-only", channel: "form", privacyEmail: null, privacyEmailSourceUrl: null, formUrl: "https://example.net/optout", formSourceUrl: "https://example.net/privacy" }),
    provider({ slug: "both", channel: "both", formUrl: "https://example.net/optout", formSourceUrl: "https://example.net/privacy" }),
    provider({ slug: "uk-only", regions: ["GB"], countryCode: "GB" }),
    provider({ slug: "de-only", regions: ["DE"], countryCode: "DE" }),
  ]
  const plan = buildPlan(PERSON, providers)
  const by = Object.fromEntries(plan.map((i) => [i.provider.slug, i]))
  assert.deepEqual([by["mail-only"].mail, by["mail-only"].formOnly, by["mail-only"].formOptional], [true, false, false])
  assert.deepEqual([by["form-only"].mail, by["form-only"].formOnly], [false, true])
  assert.deepEqual([by.both.mail, by.both.formOptional, by.both.formOnly], [true, true, false])
  assert.equal(by["uk-only"].leftOut, true)
  assert.equal(by["uk-only"].mail, false)
  assert.equal(by["de-only"].leftOut, false, "the person works in Germany")
  assert.equal(by["de-only"].mail, true)
  for (const i of plan) assert.equal(i.textKind, "gdpr", "the person lives in the Netherlands")

  const us = buildPlan(US_PERSON, providers)
  assert.equal(us.find((i) => i.provider.slug === "mail-only").textKind, "plain")
  assert.equal(us.find((i) => i.provider.slug === "uk-only").textKind, "gdpr", "a UK provider gets the GDPR text from anyone")
  assert.equal(us.find((i) => i.provider.slug === "de-only").leftOut, true)
})

test("on the real list every provider is reached by mail, by form or left out by region", () => {
  const { registry } = loadRegistry()
  for (const person of [PERSON, US_PERSON]) {
    const plan = buildPlan(person, registry.providers)
    const c = planCounts(plan)
    assert.equal(c.mails + c.formsOnly + c.leftOut, c.providers)
    assert.equal(c.mailsGdpr + c.mailsPlain, c.mails)
    assert.ok(c.formsOnly > 0 && c.mails > 100)
  }
  const nl = planCounts(buildPlan(PERSON, registry.providers))
  assert.equal(nl.mailsPlain, 0, "everyone in the Netherlands gets the GDPR text")
  const us = planCounts(buildPlan(US_PERSON, registry.providers))
  assert.ok(us.mailsPlain > 0 && us.mailsGdpr > 0, "a US person gets the plain text from US providers and the GDPR text from European ones")
  const usPlan = buildPlan(US_PERSON, registry.providers)
  for (const i of usPlan) {
    if (i.provider.regions.length > 0) assert.equal(i.leftOut, !i.provider.regions.includes("US"))
  }
})
