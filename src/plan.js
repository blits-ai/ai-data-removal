/**
 * The plan: which providers a profile leads to, and how each is reached.
 *
 *   mail       the provider takes mail (channel mail or both, with a
 *              privacyEmail): one mail from the person's own mailbox
 *   form       the provider only takes its web form (channel form)
 *   both       the provider takes mail and has a form; the mail is sent, the
 *              form is optional (`forms --include-both`)
 *
 * A provider limited to regions that cover none of the person's countries is
 * left out, and so is a provider that holds a narrow group of people only
 * until the person said that group fits them (see ./jurisdiction.js).
 */

import { isRegionLeftOut, isScopeLeftOut, personCountries, requestJurisdiction } from "./jurisdiction.js"

/**
 * @typedef {Object} PlanItem
 * @property {import("./registry.js").Provider} provider
 * @property {"gdpr" | "plain"} textKind
 * @property {boolean} leftOut      true when the region rule or the scope rule leaves it out
 * @property {"region" | "scope" | null} leftOutBy  which rule left it out
 * @property {boolean} scopeOpen    left out by the scope rule because setup never asked (a list newer than the profile)
 * @property {boolean} mail         a mail goes out
 * @property {boolean} formOnly     the form is the only way
 * @property {boolean} formOptional the provider also has a form besides mail
 */

/**
 * @param {import("./profile.js").Profile} profile
 * @param {import("./registry.js").Provider[]} providers
 * @returns {PlanItem[]}
 */
export function buildPlan(profile, providers) {
  const countries = personCountries(profile)
  return providers.map((provider) => {
    const leftOutBy = isRegionLeftOut(provider.regions, countries) ? "region" : isScopeLeftOut(provider, profile) ? "scope" : null
    const leftOut = leftOutBy !== null
    const takesMail = (provider.channel === "mail" || provider.channel === "both") && Boolean(provider.privacyEmail)
    const hasForm = (provider.channel === "form" || provider.channel === "both") && Boolean(provider.formUrl)
    return {
      provider,
      textKind: requestJurisdiction(profile.countryCode, provider.countryCode),
      leftOut,
      leftOutBy,
      scopeOpen: leftOutBy === "scope" && profile.scopes?.[provider.slug] === undefined,
      mail: !leftOut && takesMail,
      formOnly: !leftOut && !takesMail && hasForm,
      formOptional: !leftOut && takesMail && hasForm,
    }
  })
}

/**
 * The counts a person sees before anything goes out.
 * @param {PlanItem[]} plan
 */
export function planCounts(plan) {
  const count = (fn) => plan.filter(fn).length
  return {
    providers: plan.length,
    leftOut: count((i) => i.leftOut),
    leftOutByRegion: count((i) => i.leftOutBy === "region"),
    leftOutByScope: count((i) => i.leftOutBy === "scope"),
    scopeOpen: count((i) => i.scopeOpen),
    mails: count((i) => i.mail),
    mailsGdpr: count((i) => i.mail && i.textKind === "gdpr"),
    mailsPlain: count((i) => i.mail && i.textKind === "plain"),
    formsOnly: count((i) => i.formOnly),
    formsOnlyWithRecipe: count((i) => i.formOnly && i.provider.formRecipe),
    formsOptional: count((i) => i.formOptional),
  }
}
