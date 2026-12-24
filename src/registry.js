/**
 * The provider list: data/providers.json, checked against
 * data/providers.schema.json and the rules the schema cannot express.
 *
 * The list that ships with the tool is used, unless `update-data` saved a
 * newer valid copy in the local folder.
 */

import { existsSync, readFileSync } from "node:fs"
import { isCountryCode } from "./countries.js"
import { parseFormRecipe } from "./forms/recipe.js"
import { domainIsTrusted, urlIsTrusted } from "./forms/trust.js"
import { BUNDLED_PROVIDERS, PROVIDERS_SCHEMA } from "./paths.js"
import { validate } from "./schema.js"

/**
 * @typedef {Object} Provider
 * @property {string} slug
 * @property {string} name
 * @property {string} seoName
 * @property {string | null} legalEntity
 * @property {string | null} countryCode
 * @property {"contact_database" | "data_source" | "business_information"} group
 * @property {1 | 2 | 3 | null} tier
 * @property {string[]} namedBy
 * @property {"mail" | "form" | "both"} channel
 * @property {string | null} privacyEmail
 * @property {string | null} privacyEmailSourceUrl
 * @property {string | null} formUrl
 * @property {string | null} formSourceUrl
 * @property {string | null} subjectPrefix
 * @property {"none" | "link_to_person" | "link_to_us"} confirmationMode
 * @property {boolean} hasCaptcha
 * @property {string | null} euRepresentative
 * @property {string | null} ukRepresentative
 * @property {"yes" | "no" | "unclear"} holdsOwnDatabase
 * @property {Array<{ text: string, sourceUrl: string }>} dataSources
 * @property {Array<{ text: string, sourceUrl: string }>} comesBack
 * @property {string[]} regions
 * @property {{ text: string, sourceUrl: string } | null} [scope]  the only people it holds data about
 * @property {Array<"company" | "position">} [asksFor]  details it needs besides a name to find a person
 * @property {string[]} trustedDomains
 * @property {any | null} formRecipe
 * @property {string | null} formRecipeNote
 * @property {string} checkedOn
 */

/**
 * @typedef {Object} Registry
 * @property {1} schemaVersion
 * @property {string} updated
 * @property {string} license
 * @property {string} source
 * @property {Provider[]} providers
 */

let schemaCache = null

export function providersSchema() {
  schemaCache ??= JSON.parse(readFileSync(PROVIDERS_SCHEMA, "utf8"))
  return schemaCache
}

/**
 * Check a parsed provider list. Errors make the list unusable; warnings are
 * facts a maintainer should look at but the tool handles safely.
 * @param {any} data
 * @returns {{ errors: string[], warnings: string[] }}
 */
export function checkRegistry(data) {
  const errors = validate(providersSchema(), data)
  const warnings = []
  if (errors.length > 0 || !Array.isArray(data?.providers)) return { errors, warnings }

  const seen = new Set()
  for (const p of data.providers) {
    const at = `provider ${p.slug}`
    if (seen.has(p.slug)) errors.push(`${at}: the slug is used twice`)
    seen.add(p.slug)
    if (p.countryCode !== null && !isCountryCode(p.countryCode)) errors.push(`${at}: countryCode ${p.countryCode} is not a country`)
    for (const r of p.regions) if (!isCountryCode(r)) errors.push(`${at}: region ${r} is not a country`)

    if (p.channel === "mail" || p.channel === "both") {
      if (!p.privacyEmail) errors.push(`${at}: channel ${p.channel} needs a privacyEmail`)
      if (!p.privacyEmailSourceUrl) errors.push(`${at}: privacyEmail needs its privacyEmailSourceUrl`)
    }
    if (p.channel === "form" || p.channel === "both") {
      if (!p.formUrl) errors.push(`${at}: channel ${p.channel} needs a formUrl`)
      if (!p.formSourceUrl) errors.push(`${at}: formUrl needs its formSourceUrl`)
    }
    if (p.channel === "mail" && p.formUrl) errors.push(`${at}: channel mail has a formUrl; use channel both`)
    if (p.privacyEmail) {
      const domain = p.privacyEmail.slice(p.privacyEmail.lastIndexOf("@") + 1)
      if (!domainIsTrusted(domain, p.trustedDomains)) errors.push(`${at}: the domain of ${p.privacyEmail} is not in trustedDomains`)
    }
    if (p.formUrl && !urlIsTrusted(p.formUrl, p.trustedDomains)) {
      warnings.push(`${at}: formUrl is not on trusted ground (a shared form host needs an entry with the provider's path), so the tool will not fill it in`)
    }
    if (p.formRecipe) {
      const parsed = parseFormRecipe(p.formRecipe)
      if (!parsed.ok) errors.push(`${at}: formRecipe ${parsed.errors.join("; ")}`)
      else {
        if (!urlIsTrusted(parsed.recipe.url, p.trustedDomains)) errors.push(`${at}: formRecipe.url is not on the provider's trusted ground`)
        if (p.formUrl !== parsed.recipe.url) errors.push(`${at}: formUrl differs from formRecipe.url`)
        if (p.hasCaptcha !== (parsed.recipe.captcha.kind !== "none")) errors.push(`${at}: hasCaptcha does not match formRecipe.captcha.kind`)
      }
      if (!p.formRecipeNote) errors.push(`${at}: a formRecipe needs a formRecipeNote`)
    } else if (p.formRecipeNote) {
      errors.push(`${at}: formRecipeNote without a formRecipe`)
    }
    if (p.group === "data_source" && p.tier === null) warnings.push(`${at}: a data_source without a tier`)
    if (p.scope && /^[A-Z][a-z]/.test(p.scope.text)) errors.push(`${at}: scope.text follows "holds personal data about", so it starts with a lower case letter`)
    if (p.scope && /[.!?]\s*$/.test(p.scope.text)) errors.push(`${at}: scope.text is part of a sentence, so it ends without a full stop`)
    if (p.group === "business_information" && !p.scope) warnings.push(`${at}: a business_information provider without a scope, so everyone in its regions gets asked to write to it`)
  }
  return { errors, warnings }
}

/**
 * Read and check a provider list file.
 * @param {string} file
 * @returns {Registry}
 */
export function readRegistryFile(file) {
  const data = JSON.parse(readFileSync(file, "utf8"))
  const { errors } = checkRegistry(data)
  if (errors.length > 0) throw new Error(`${file} is not a valid provider list: ${errors.slice(0, 5).join("; ")}`)
  return data
}

/**
 * The provider list to use: the local copy from `update-data` when it is
 * valid and not older than the bundled one, else the bundled one.
 * @param {{ localFile?: string }} [options]
 * @returns {{ registry: Registry, origin: "bundled" | "local", file: string }}
 */
export function loadRegistry(options = {}) {
  const bundled = readRegistryFile(BUNDLED_PROVIDERS)
  const local = options.localFile
  if (local && existsSync(local)) {
    try {
      const copy = readRegistryFile(local)
      if (copy.updated >= bundled.updated) return { registry: copy, origin: "local", file: local }
    } catch {
      // A broken local copy is ignored; the bundled list still works.
    }
  }
  return { registry: bundled, origin: "bundled", file: BUNDLED_PROVIDERS }
}

/** How a provider is reached, in words. */
export function channelLabel(provider) {
  if (provider.channel === "mail") return "mail"
  if (provider.channel === "form") return "form only"
  return "mail or form"
}
