/**
 * The follow up mails the tool sends in the person's name: an answer in the
 * provider's own thread, with one of the fixed texts of ../texts.js.
 */

import { countryName } from "../countries.js"
import { fullName } from "../profile.js"
import { REPLY_TEXTS, TEXT_VERSION, fillTemplate } from "../texts.js"
import { bareId } from "./match.js"

/** An address nobody reads: the follow up goes to the provider's privacy address instead. */
const NO_REPLY_RE = /(^|[._+-])(no-?reply|do-?not-?reply|donotreply|noreply|mailer-daemon|postmaster|bounces?)([._+-]|@)/i

/** How many follow ups one provider gets at most, whatever it answers. */
export const MAX_REPLIES_PER_PROVIDER = 2

/**
 * @typedef {Object} ReplyMail
 * @property {string} slug
 * @property {string} providerName
 * @property {{ name: string, address: string }} from
 * @property {string} to
 * @property {string} subject
 * @property {string} text
 * @property {"gdpr" | "plain"} textKind
 * @property {string} textVersion
 * @property {"use_form" | "needs_identity" | "needs_details"} replyKind
 * @property {Record<string, string>} headers
 */

/**
 * Where a follow up goes: back to who answered, unless that is an address
 * nobody reads, then to the provider's privacy address.
 * @param {Record<string, any>} message the provider's mail
 * @param {import("../registry.js").Provider} provider
 * @returns {string | null}
 */
export function replyAddress(message, provider) {
  const from = String(message.from?.address ?? "").toLowerCase()
  if (from && !NO_REPLY_RE.test(from)) return from
  return provider.privacyEmail ?? null
}

/**
 * @param {Object} options
 * @param {import("../profile.js").Profile} options.profile
 * @param {import("../plan.js").PlanItem} options.item
 * @param {"use_form" | "needs_identity" | "needs_details"} options.kind
 * @param {Record<string, any>} options.message the provider's mail this answers
 * @param {string} options.fromAddress
 * @returns {ReplyMail | null} null when there is no address to answer
 */
export function buildReplyMail({ profile, item, kind, message, fromAddress }) {
  const { provider, textKind } = item
  const template = REPLY_TEXTS[kind]?.[textKind]
  if (!template) throw new Error(`Unknown follow up text ${kind}`)
  const to = replyAddress(message, provider)
  if (!to) return null
  const text = fillTemplate(template, {
    provider_name: provider.name,
    full_name: fullName(profile),
    company: profile.company ?? "",
    country_name: countryName(profile.countryCode),
    linkedin_url: profile.linkedinUrl ?? "",
    emails: profile.emails.join(", "),
    phone: profile.phone ?? "",
  })
  const subject = String(message.subject ?? "").trim()
  const headers = {}
  const id = bareId(message.messageId)
  if (id) {
    headers["In-Reply-To"] = `<${id}>`
    headers.References = [...(message.references ?? []).map(bareId).filter(Boolean), id].slice(-12).map((r) => `<${r}>`).join(" ")
  }
  return {
    slug: provider.slug,
    providerName: provider.name,
    from: { name: fullName(profile), address: fromAddress },
    to,
    subject: /^re\s*:/i.test(subject) ? subject : `Re: ${subject || "my request to erase my personal data"}`,
    text,
    textKind,
    textVersion: TEXT_VERSION,
    replyKind: kind,
    headers,
  }
}
