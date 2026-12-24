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
 * gave no company. An unknown placeholder throws. The position line is filled
 * in only for a provider that asks for it (positionFor in ./jurisdiction.js).
 *
 * A change to the wording is a new TEXT_VERSION: the log records the version
 * each mail went out in.
 */

export const TEXT_VERSION = "1.1"

/** The values a text may use. */
export const PLACEHOLDERS = Object.freeze([
  "provider_name",
  "full_name",
  "company",
  "position",
  "country_name",
  "linkedin_url",
  "emails",
  "phone",
])

const DETAILS = [
  "Name: {full_name}",
  "Company: {company}",
  "Position: {position}",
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

/**
 * The follow up texts: what the tool answers, in the person's name, when a
 * provider reacts to the request with a standard hurdle. One fixed text per
 * hurdle, so every word that goes out can be read here; no model writes them.
 *
 *   use_form        the provider points to its web form and that form cannot
 *                   be sent by the tool (a captcha, a field the profile lacks)
 *   needs_identity  the provider asks for proof of identity
 *   needs_details   the provider asks which address or profile is meant
 *   confirm_erasure the provider asks whether it should go ahead with the
 *                   erasure the request already asked for
 *
 * @type {Record<"use_form" | "needs_identity" | "needs_details" | "confirm_erasure", Record<TextKind, string>>}
 */
export const REPLY_TEXTS = Object.freeze({
  use_form: Object.freeze({
    gdpr: [
      "Dear {provider_name} privacy team,",
      "",
      "Thank you for your answer. You point me to a web form. I made my request by email, with every detail you need to find my record, and I ask you to act on it as it stands.",
      "",
      "Under Article 12(2) of the GDPR you must make it easy for me to use my rights. My request is valid as I sent it, and the one month of Article 12(3) runs from the day you received it.",
      "",
      "My details again:",
      "",
      ...DETAILS,
      "",
      "Please confirm the erasure by replying to this email.",
      "",
      ...SIGN_OFF,
    ].join("\n"),
    plain: [
      "Dear {provider_name} privacy team,",
      "",
      "Thank you for your answer. You point me to a web form. I made my request by email, with every detail you need to find my record. Please act on it as it stands, or tell me exactly which detail is missing.",
      "",
      "My details again:",
      "",
      ...DETAILS,
      "",
      "Please confirm the deletion by replying to this email.",
      "",
      ...SIGN_OFF,
    ].join("\n"),
  }),
  needs_identity: Object.freeze({
    gdpr: [
      "Dear {provider_name} privacy team,",
      "",
      "Thank you for your answer. You ask me to show who I am. I am the person this data is about, and I write to you from my own mailbox. These are my details:",
      "",
      ...DETAILS,
      "",
      "I do not send a copy of an identity document. Article 12(6) of the GDPR lets you ask for more information only where you have reasonable doubts about who I am, and Article 5(1)(c) only for what is needed. You hold my name and contact details, and the details above are enough to find my record and erase it. If one specific detail is still missing, tell me which one.",
      "",
      ...SIGN_OFF,
    ].join("\n"),
    plain: [
      "Dear {provider_name} privacy team,",
      "",
      "Thank you for your answer. You ask me to show who I am. I am the person this data is about, and I write to you from my own mailbox. These are my details:",
      "",
      ...DETAILS,
      "",
      "I do not send a copy of an identity document: the details above are enough to find my record and delete it. If one specific detail is still missing, tell me which one.",
      "",
      ...SIGN_OFF,
    ].join("\n"),
  }),
  needs_details: Object.freeze({
    gdpr: [
      "Dear {provider_name} privacy team,",
      "",
      "Thank you for your answer. These are the details to find my record. Please erase every record that matches any of them:",
      "",
      ...DETAILS,
      "",
      "If you need one more specific detail, tell me which one. Please confirm the erasure by replying to this email.",
      "",
      ...SIGN_OFF,
    ].join("\n"),
    plain: [
      "Dear {provider_name} privacy team,",
      "",
      "Thank you for your answer. These are the details to find my record. Please delete every record that matches any of them:",
      "",
      ...DETAILS,
      "",
      "If you need one more specific detail, tell me which one. Please confirm the deletion by replying to this email.",
      "",
      ...SIGN_OFF,
    ].join("\n"),
  }),
  confirm_erasure: Object.freeze({
    gdpr: [
      "Dear {provider_name} privacy team,",
      "",
      "Thank you for your answer. Yes, please go ahead with the erasure. As my request said, please erase all personal data you hold about me under Article 17 of the GDPR, stop any use of it for direct marketing (Article 21) and keep only what you need to make sure I am not added again.",
      "",
      "Please confirm the erasure by replying to this email.",
      "",
      ...SIGN_OFF,
    ].join("\n"),
    plain: [
      "Dear {provider_name} privacy team,",
      "",
      "Thank you for your answer. Yes, please go ahead with the deletion. As my request said, please delete all personal data you hold about me, stop any use of it for marketing and keep only what you need to make sure I am not added again.",
      "",
      "Please confirm the deletion by replying to this email.",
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
