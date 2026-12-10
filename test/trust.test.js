// The trusted domain rule, including the shared form host rule.

import assert from "node:assert/strict"
import { test } from "node:test"
import { domainIsTrusted, hostMatchesDomains, isSharedHost, urlIsTrusted } from "../src/forms/trust.js"
import { loadRegistry } from "../src/registry.js"

test("a page on a trusted domain or a subdomain of one is trusted", () => {
  const trusted = ["apollo.io", "apollo-data.example"]
  assert.equal(urlIsTrusted("https://apollo.io/privacy", trusted), true)
  assert.equal(urlIsTrusted("https://www.apollo.io/privacy", trusted), true)
  assert.equal(urlIsTrusted("https://privacy.apollo.io/a/b?c=d", trusted), true)
  assert.equal(urlIsTrusted("https://APOLLO.IO./x", trusted), true)
})

test("a look alike, a parent domain, http and other schemes are not trusted", () => {
  const trusted = ["apollo.io"]
  assert.equal(urlIsTrusted("https://evilapollo.io/", trusted), false)
  assert.equal(urlIsTrusted("https://apollo.io.example.net/", trusted), false)
  assert.equal(urlIsTrusted("https://io/", trusted), false)
  assert.equal(urlIsTrusted("http://apollo.io/", trusted), false)
  assert.equal(urlIsTrusted("file:///tmp/apollo.io/form.html", trusted), false)
  assert.equal(urlIsTrusted("not a url", trusted), false)
  assert.equal(urlIsTrusted("https://www.apollo.io/", ["www.apollo.io"]), true)
  assert.equal(urlIsTrusted("https://apollo.io/", ["www.apollo.io"]), false, "a subdomain entry does not cover its parent")
})

test("a shared form host counts only through an entry with the provider's own path", () => {
  assert.ok(isSharedHost("tally.so") && isSharedHost("privacyportal-uk.onetrust.com") && !isSharedHost("apollo.io"))
  assert.equal(urlIsTrusted("https://tally.so/r/wkr8gd", ["bettercontact.rocks", "tally.so"]), false, "a bare shared host never counts")
  const trusted = ["bettercontact.rocks", "tally.so/r/wkr8gd"]
  assert.equal(urlIsTrusted("https://tally.so/r/wkr8gd", trusted), true)
  assert.equal(urlIsTrusted("https://tally.so/r/wkr8gd/", trusted), true)
  assert.equal(urlIsTrusted("https://tally.so/r/wkr8gd/thanks", trusted), true)
  assert.equal(urlIsTrusted("https://tally.so/r/wkr8gdX", trusted), false, "a longer id is another form")
  assert.equal(urlIsTrusted("https://tally.so/r/other", trusted), false, "another company's form on the same host")
  assert.equal(urlIsTrusted("https://www.tally.so/r/wkr8gd", trusted), false, "the path entry names one host exactly")
  assert.equal(domainIsTrusted("tally.so", ["tally.so"]), false, "never a sender domain either")
})

test("the plain host match of a recipe ignores path entries", () => {
  assert.equal(hostMatchesDomains("privacy.implisense.pro", ["implisense.com", "implisense.pro"]), true)
  assert.equal(hostMatchesDomains("tally.so", ["tally.so/r/x"]), false)
})

test("on the real list every tested recipe is on trusted ground, and the one query string form is not", () => {
  const { registry } = loadRegistry()
  const recipes = registry.providers.filter((p) => p.formRecipe)
  assert.equal(recipes.length, 8)
  for (const p of recipes) assert.equal(urlIsTrusted(p.formRecipe.url, p.trustedDomains), true, p.slug)
  const swarm = registry.providers.find((p) => p.slug === "the-swarm")
  assert.equal(urlIsTrusted(swarm.formUrl, swarm.trustedDomains), false)
  const shared = registry.providers.filter((p) => p.formUrl && isSharedHost(new URL(p.formUrl).hostname))
  assert.ok(shared.length >= 16)
  assert.equal(shared.filter((p) => urlIsTrusted(p.formUrl, p.trustedDomains)).length, shared.length - 1)
})
