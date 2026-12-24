// Which providers a profile leads to: the jurisdiction rule, the region rule and the scope rule.

import assert from "node:assert/strict"
import { test } from "node:test"
import { inGdprArea, parseCountry } from "../src/countries.js"
import { isRegionLeftOut, isScopeLeftOut, personCountries, positionFor, requestJurisdiction } from "../src/jurisdiction.js"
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

test("a provider that holds a narrow group of people gets a request only after the person said it fits them", () => {
  const scope = { text: "people linked to a company registered in Spain", sourceUrl: "https://example.net/privacy" }
  const narrow = provider({ slug: "es-register", countryCode: "ES", regions: ["ES"], group: "business_information", scope, asksFor: ["company", "position"] })
  assert.equal(isScopeLeftOut(provider(), {}), false, "a provider without a scope is never left out by it")
  assert.equal(isScopeLeftOut(narrow, {}), true, "no answer counts as no")
  assert.equal(isScopeLeftOut(narrow, { scopes: { "es-register": false } }), true)
  assert.equal(isScopeLeftOut(narrow, { scopes: { "es-register": true } }), false)
  assert.equal(positionFor(narrow, { position: "Director" }), "Director")
  assert.equal(positionFor(provider(), { position: "Director" }), "")

  const spain = { ...PERSON, countryCode: "ES", workCountryCodes: [] }
  const [unasked] = buildPlan(spain, [narrow])
  assert.deepEqual([unasked.leftOut, unasked.leftOutBy, unasked.scopeOpen, unasked.mail], [true, "scope", true, false])
  const [declined] = buildPlan({ ...spain, scopes: { "es-register": false } }, [narrow])
  assert.deepEqual([declined.leftOutBy, declined.scopeOpen, declined.mail], ["scope", false, false])
  const [confirmed] = buildPlan({ ...spain, scopes: { "es-register": true } }, [narrow])
  assert.deepEqual([confirmed.leftOut, confirmed.leftOutBy, confirmed.mail], [false, null, true])
  const [elsewhere] = buildPlan({ ...PERSON, scopes: { "es-register": true } }, [narrow])
  assert.equal(elsewhere.leftOutBy, "region", "the region rule comes first")

  const counts = planCounts(buildPlan(spain, [narrow, provider()]))
  assert.deepEqual([counts.leftOut, counts.leftOutByRegion, counts.leftOutByScope, counts.scopeOpen, counts.mails], [1, 0, 1, 1, 1])
})

test("on the real list Informa D&B gets no mail from someone in Spain who did not say its group fits them", () => {
  const { registry } = loadRegistry()
  const informa = registry.providers.find((p) => p.slug === "informa-dnb")
  assert.equal(informa.group, "business_information")
  assert.deepEqual(informa.asksFor, ["company", "position"])
  const spain = { ...US_PERSON, countryCode: "ES" }
  const item = (person) => buildPlan(person, registry.providers).find((i) => i.provider.slug === "informa-dnb")
  assert.equal(item(spain).mail, false)
  assert.equal(item({ ...spain, scopes: { "informa-dnb": true } }).mail, true)
  assert.equal(item({ ...PERSON, scopes: { "informa-dnb": true } }).leftOutBy, "region")
})
