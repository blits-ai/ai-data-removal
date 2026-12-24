/**
 * One request mail: the text a provider gets, the headers, and the same mail
 * as an .eml file for the preview. The preview and the send use the same
 * builder, so what you read in the preview is what goes out.
 */

import MailComposer from "nodemailer/lib/mail-composer"
import { countryName } from "../countries.js"
import { positionFor } from "../jurisdiction.js"
import { fullName } from "../profile.js"
import { TEXT_VERSION, TEXTS, fillTemplate } from "../texts.js"

/**
 * What the placeholders of a text stand for, for one person and one provider.
 * The request and every follow up use this, so they name the same details.
 * @param {import("../profile.js").Profile} profile
 * @param {import("../registry.js").Provider} provider
 * @returns {Record<string, string>}
 */
export function textValues(profile, provider) {
  return {
    provider_name: provider.name,
    full_name: fullName(profile),
    company: profile.company ?? "",
    position: positionFor(provider, profile),
    country_name: countryName(profile.countryCode),
    linkedin_url: profile.linkedinUrl ?? "",
    emails: profile.emails.join(", "),
    phone: profile.phone ?? "",
  }
}

/**
 * The request text of one provider, filled with the profile.
 * @param {import("../profile.js").Profile} profile
 * @param {import("../registry.js").Provider} provider
 * @param {"gdpr" | "plain"} textKind
 * @returns {{ subject: string, body: string }}
 */
export function renderRequest(profile, provider, textKind) {
  const text = TEXTS[textKind]
  if (!text) throw new Error(`Unknown text kind ${textKind}`)
  return { subject: subjectFor(provider.subjectPrefix, text.subject), body: fillTemplate(text.body, textValues(profile, provider)) }
}

/**
 * The subject. A provider that asks for a text at the start of the subject
 * ("OPT OUT", "Privacy Request") gets exactly that text as the subject.
 * @param {string | null} prefix
 * @param {string} subject
 */
export function subjectFor(prefix, subject) {
  const lead = prefix?.trim()
  return lead ? lead : subject
}

/**
 * @typedef {Object} RequestMail
 * @property {string} slug
 * @property {string} providerName
 * @property {{ name: string, address: string }} from
 * @property {string} to
 * @property {string} subject
 * @property {string} text
 * @property {"gdpr" | "plain"} textKind
 * @property {string} textVersion
 */

/**
 * @param {import("../profile.js").Profile} profile
 * @param {import("../plan.js").PlanItem} item
 * @param {string} fromAddress the mailbox the mail is sent from
 * @returns {RequestMail}
 */
export function buildRequestMail(profile, item, fromAddress) {
  const { provider, textKind } = item
  if (!provider.privacyEmail) throw new Error(`${provider.name} takes no mail`)
  const { subject, body } = renderRequest(profile, provider, textKind)
  return {
    slug: provider.slug,
    providerName: provider.name,
    from: { name: fullName(profile), address: fromAddress },
    to: provider.privacyEmail,
    subject,
    text: body,
    textKind,
    textVersion: TEXT_VERSION,
  }
}

/**
 * The nodemailer message of a request mail. Plain text only, UTF-8.
 * @param {RequestMail} mail
 * @param {Record<string, string>} [extraHeaders]
 */
export function toMessage(mail, extraHeaders = {}) {
  return {
    from: mail.from,
    to: mail.to,
    subject: mail.subject,
    text: mail.text,
    headers: extraHeaders,
  }
}

/**
 * The mail as an .eml file (RFC 5322). `X-Unsent: 1` makes mail programs that
 * honour it, such as Outlook on Windows, open the file as a draft.
 * @param {RequestMail} mail
 * @returns {Promise<Buffer>}
 */
export function toEml(mail) {
  const composer = new MailComposer(toMessage(mail, { "X-Unsent": "1" }))
  return new Promise((resolve, reject) => {
    composer.compile().build((err, message) => (err ? reject(err) : resolve(message)))
  })
}
