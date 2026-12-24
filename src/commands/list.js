/**
 * `list`: the providers, filterable, with how each is reached.
 *
 *   --channel mail|form|both   only providers reached this way
 *   --country XX               only providers established in this country
 *   --search text              name, slug or address contains the text
 *   --mine                     only providers your profile leads to
 *   --json                     the matching entries as JSON
 */

import { countryName, parseCountry } from "../countries.js"
import { isRegionLeftOut, isScopeLeftOut, personCountries } from "../jurisdiction.js"
import { loadProfile } from "../profile.js"
import { channelLabel } from "../registry.js"
import { UserError, registryFor } from "./common.js"

function cut(text, width) {
  const t = String(text ?? "")
  return t.length > width ? `${t.slice(0, width - 3)}...` : t.padEnd(width)
}

/**
 * @param {import("./common.js").CommandContext} ctx
 */
export async function listCommand(ctx) {
  const { io, flags } = ctx
  const { registry, origin } = registryFor(ctx)
  let providers = registry.providers

  if (flags.channel) {
    const wanted = String(flags.channel).toLowerCase()
    if (!["mail", "form", "both"].includes(wanted)) throw new UserError("--channel takes mail, form or both")
    providers = providers.filter((p) => p.channel === wanted)
  }
  if (flags.country) {
    const code = parseCountry(flags.country)
    if (!code) throw new UserError(`Unknown country: ${flags.country}`)
    providers = providers.filter((p) => p.countryCode === code)
  }
  if (flags.search) {
    const needle = String(flags.search).toLowerCase()
    providers = providers.filter((p) =>
      [p.name, p.seoName, p.slug, p.privacyEmail ?? "", p.legalEntity ?? ""].some((v) => v.toLowerCase().includes(needle)),
    )
  }
  if (flags.mine) {
    const profile = loadProfile(ctx.files.profile)
    if (!profile) throw new UserError('--mine needs a profile. Run "ai-data-removal setup" first.')
    const countries = personCountries(profile)
    providers = providers.filter((p) => !isRegionLeftOut(p.regions, countries) && !isScopeLeftOut(p, profile))
  }

  if (flags.json) {
    io.say(JSON.stringify(providers, null, 2))
    return providers
  }

  io.say(`${cut("Provider", 36)} ${cut("Slug", 28)} ${cut("Based in", 16)} ${cut("Reached by", 13)} Address or form`)
  for (const p of providers) {
    const where = p.channel === "form" ? p.formUrl : p.privacyEmail
    const region = (p.regions.length > 0 ? ` (only for ${p.regions.join(", ")})` : "") + (p.scope ? " (a narrow group of people only, setup asks)" : "")
    io.say(`${cut(p.name, 36)} ${cut(p.slug, 28)} ${cut(p.countryCode ? countryName(p.countryCode) : "unknown", 16)} ${cut(channelLabel(p), 13)} ${where}${region}`)
  }
  io.say("")
  io.say(`${providers.length} of ${registry.providers.length} providers. List of ${registry.updated} (${origin === "local" ? "updated copy" : "the copy that came with the tool"}).`)
  return providers
}
