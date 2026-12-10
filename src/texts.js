/**
 * The request texts.
 *
 * The person sends each request themselves, in their own name, from their own
 * mailbox. The texts are written in the first person: there is no mandate, no
 * authorization letter and no third party sender.
 *
 * Two texts (see ./jurisdiction.js for which one a provider gets):
 *   gdpr   erasure under Article 17, objection to direct marketing under
 *          Article 21(2) and (3), the sources under Article 15(1)(g), telling
 *          recipients and suppliers under Article 19, and the one month of
 *          Article 12(3);
 *   plain  the same requests without citing a law.
 *
 * A placeholder is `{name}` from PLACEHOLDERS. A line whose placeholders are
 * all empty is left out, so "Company: {company}" disappears for a person who
 * gave no company. An unknown placeholder throws.
 *
 * A change to the wording is a new TEXT_VERSION: the log records the version
 * each mail went out in.
 */

export const TEXT_VERSION = "1.0"

/** The values a text may use. */
export const PLACEHOLDERS = Object.freeze([
  "provider_name",
  "full_name",
  "company",
  "country_name",
  "linkedin_url",
  "emails",
  "phone",
])

const DETAILS = [
  "Name: {full_name}",
  "Company: {company}",
  "Country: {country_name}",
  "LinkedIn profile: {linkedin_url}",
  "Email addresses: {emails}",
  "Phone number: {phone}",
]

const OPENING = [
  "Dear {provider_name} privacy team,",
  "",
  "I am writing about the personal data you hold about me. I make this request myself, in my own name.",
]

const SIGN_OFF = ["Kind regards,", "", "{full_name}"]

/** @typedef {"gdpr" | "plain"} TextKind */

/** @type {Record<TextKind, { subject: string, body: string }>} */
export const TEXTS = Object.freeze({
  gdpr: Object.freeze({
    subject: "Request to erase my personal data under Article 17 GDPR",
    body: [
      ...OPENING,
      "",
      "Under Article 17 of the GDPR (and of the UK GDPR where it applies), I ask you to erase all personal data you hold about me. This includes any profile, any contact details and any data you obtained from others or derived yourself. Under Article 21(2) and (3) I also object to any processing of my personal data for direct marketing, which includes selling, licensing or otherwise passing it on for that purpose.",
      "",
      "I also ask you to:",
      "1. tell me from which sources you obtained my personal data (Article 15(1)(g));",
      "2. inform every recipient to whom you disclosed my personal data, such as your customers, and the data suppliers you obtained it from, of this erasure and objection (Article 19), and tell me who those recipients are;",
      "3. keep nothing about me except what you need to make sure I am not added again.",
      "",
      "If you hold no personal data about me, please tell me so.",
      "",
      "You may know me by these details:",
      "",
      ...DETAILS,
      "",
      "Article 12(3) of the GDPR gives you one month from receipt to act on this request. Please confirm the erasure by replying to this email.",
      "",
      ...SIGN_OFF,
    ].join("\n"),
  }),
  plain: Object.freeze({
    subject: "Request to delete my personal data",
    body: [
      ...OPENING,
      "",
      "I ask you to delete all personal data you hold about me, including any profile, any contact details and any data you obtained from others or derived yourself, and to stop selling, licensing, sharing or using it for marketing.",
      "",
      "I also ask you to:",
      "1. tell me from which sources you obtained my personal data;",
      "2. pass this request on to everyone you shared my personal data with, such as your customers, and to the data suppliers you obtained it from;",
      "3. keep nothing about me except what you need to make sure I am not added again.",
      "",
      "If you hold no personal data about me, please tell me so.",
      "",
      "You may know me by these details:",
      "",
      ...DETAILS,
      "",
      "Please confirm the deletion within one month by replying to this email.",
      "",
      ...SIGN_OFF,
    ].join("\n"),
  }),
})

const PLACEHOLDER_RE = /\{([a-z_]+)\}/g

/** The placeholder names a template uses, in order, without repeats. */
export function templatePlaceholders(template) {
  const out = []
  for (const match of template.matchAll(PLACEHOLDER_RE)) {
    if (!out.includes(match[1])) out.push(match[1])
  }
  return out
}

/**
 * Fill a template. Every placeholder must be known and have a value (an empty
 * string is a value). A line whose placeholders are all empty is dropped.
 * @param {string} template
 * @param {Record<string, string>} values
 */
export function fillTemplate(template, values) {
  const lines = []
  for (const line of template.split("\n")) {
    const names = templatePlaceholders(line)
    for (const name of names) {
      if (!PLACEHOLDERS.includes(name)) throw new Error(`Unknown placeholder {${name}} in a request text`)
      if (!(name in values)) throw new Error(`No value for placeholder {${name}}`)
    }
    if (names.length > 0 && names.every((name) => String(values[name] ?? "").trim() === "")) continue
    lines.push(line.replace(PLACEHOLDER_RE, (_whole, name) => String(values[name] ?? "").trim()))
  }
  return lines.join("\n").replace(/\n{3,}/g, "\n\n").trim()
}

const REPLY_BY_MAIL = "by replying to this email"
const REPLY_BY_FORM = "by email to the address I gave in this form"

/**
 * The request text as it goes into a provider's web form: a form is no email
 * to reply to, so the answer is asked by email to the address in the form.
 */
export function textForForm(text) {
  return text.split(REPLY_BY_MAIL).join(REPLY_BY_FORM)
}
