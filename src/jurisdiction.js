/**
 * Which request a provider gets, and whether it gets one at all.
 *
 * THE TEXT RULE. A request is the GDPR request when the person lives in the
 * EU, the EEA or the UK, OR when the provider is established there (its
 * `countryCode` in data/providers.json): the GDPR and the UK GDPR apply to a
 * company established there wherever the person lives (Article 3(1)). Every
 * other request is the plain request, which asks the same without citing a
 * law. A provider without a known country counts as established outside the
 * EU, the EEA and the UK.
 *
 * THE REGION RULE. A provider whose data covers only some countries (a non
 * empty `regions` list) gets a request only when the country the person lives
 * in, or a country they work in, is one of them.
 *
 * THE SCOPE RULE. A provider that holds data about a narrow group of people
 * only (a `scope` in data/providers.json, such as people linked to a company
 * registered in one country) gets a request only after the person said, in
 * `setup`, that the group fits them. No answer counts as no: such a provider
 * should not get mail from people it holds nothing about.
 */

import { inGdprArea } from "./countries.js"

/** @typedef {"gdpr" | "plain"} Jurisdiction */

/**
 * @param {string | null | undefined} personCountryCode
 * @param {string | null | undefined} providerCountryCode
 * @returns {Jurisdiction}
 */
export function requestJurisdiction(personCountryCode, providerCountryCode) {
  return inGdprArea(personCountryCode) || inGdprArea(providerCountryCode) ? "gdpr" : "plain"
}

/**
 * True when a provider limited to `regions` covers none of the person's
 * countries, so it gets no request.
 * @param {readonly string[] | null | undefined} regions
 * @param {readonly string[]} personCountries the country they live in and the countries they work in
 */
export function isRegionLeftOut(regions, personCountries) {
  const list = (regions ?? []).map((r) => r.toUpperCase())
  if (list.length === 0) return false
  return !personCountries.some((c) => list.includes(String(c).toUpperCase()))
}

/**
 * True when a provider with a `scope` was not confirmed by the person, so it
 * gets no request.
 * @param {{ slug: string, scope?: { text: string } | null }} provider
 * @param {{ scopes?: Record<string, boolean> }} profile
 */
export function isScopeLeftOut(provider, profile) {
  if (!provider.scope) return false
  return profile.scopes?.[provider.slug] !== true
}

/**
 * The details a provider gets besides the ones every request carries. A
 * position goes only to a provider that asks for it (`asksFor`), so it is not
 * handed to every company on the list.
 * @param {{ asksFor?: string[] }} provider
 * @param {{ position?: string | null }} profile
 */
export function positionFor(provider, profile) {
  return (provider.asksFor ?? []).includes("position") ? (profile.position ?? "") : ""
}

/**
 * The person's countries: where they live first, then where they work.
 * @param {{ countryCode: string, workCountryCodes?: string[] }} profile
 */
export function personCountries(profile) {
  const out = []
  for (const c of [profile.countryCode, ...(profile.workCountryCodes ?? [])]) {
    const code = String(c ?? "").trim().toUpperCase()
    if (code && !out.includes(code)) out.push(code)
  }
  return out
}
