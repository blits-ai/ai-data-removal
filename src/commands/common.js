/**
 * What every command shares: the context, the profile, the plan.
 */

import { loadProfile } from "../profile.js"
import { buildPlan } from "../plan.js"
import { loadRegistry } from "../registry.js"

/**
 * @typedef {Object} CommandContext
 * @property {import("../prompt.js").Prompter} io
 * @property {ReturnType<typeof import("../paths.js").homeFiles>} files
 * @property {Record<string, any>} flags
 * @property {Record<string, string | undefined>} env
 * @property {() => Date} now
 * @property {Record<string, any>} [seams]  the tests replace the transport, the browser, fetch and the clock here
 */

export class UserError extends Error {
  constructor(message) {
    super(message)
    this.name = "UserError"
  }
}

/** The profile, or a plain error that says to run setup. */
export function requireProfile(ctx) {
  const profile = loadProfile(ctx.files.profile)
  if (!profile) throw new UserError(`There is no profile yet in ${ctx.files.home}. Run "ai-data-removal setup" first.`)
  return profile
}

/** The provider list in use, and where it came from. */
export function registryFor(ctx) {
  return loadRegistry({ localFile: ctx.files.providers })
}

/**
 * The plan of a profile, limited by --only when given.
 * @param {CommandContext} ctx
 * @param {import("../profile.js").Profile} profile
 */
export function planFor(ctx, profile) {
  const { registry } = registryFor(ctx)
  let plan = buildPlan(profile, registry.providers)
  const only = parseList(ctx.flags.only)
  if (only.length > 0) {
    const unknown = only.filter((slug) => !plan.some((i) => i.provider.slug === slug))
    if (unknown.length > 0) throw new UserError(`Unknown provider: ${unknown.join(", ")}. "ai-data-removal list" shows every slug.`)
    plan = plan.filter((i) => only.includes(i.provider.slug))
  }
  return plan
}

/** "a, b ,c" to ["a", "b", "c"]. */
export function parseList(value) {
  if (!value) return []
  return String(value)
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean)
}

/** "1 mail", "2 mails". */
export function plural(n, one, many) {
  return `${n} ${n === 1 ? one : many}`
}

/**
 * A date as "10 December 2026".
 * @param {Date} date
 * @param {string} [timeZone] "UTC" for a date that was worked out in UTC, such as a due date; else the local zone
 */
export function longDate(date, timeZone) {
  return new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone }).format(date)
}
