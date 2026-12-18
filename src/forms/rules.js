/**
 * The built in form reader: which value goes into which field, decided by the
 * words of the form itself. It needs no AI model and no key, so the autopilot
 * can send a plain opt out form for anybody.
 *
 * It is careful on purpose. A form is only read when it is clearly the form
 * for a privacy request (see looksLikePrivacyForm), a field is only filled
 * when its own words say what it wants, and a box is only ticked when it is a
 * confirmation the form asks for, never a newsletter. What the reader cannot
 * place stays empty; when the form requires such a field, the caller does not
 * send it.
 *
 * The answer has the same shape as a validated AI mapping (../ai/mapping.js),
 * so the same code fills the form in.
 */

import { inGdprArea } from "../countries.js"

/** Raise this when the reader learns to read more forms: a form an older reader could not send is then tried again. */
export const FORM_READER_VERSION = 2

const TEXT_KINDS = ["text", "email", "tel", "url", "number", "textarea"]

/** A field's own words, in one lower case line: "firstName" and "first_name" both read "first name". */
function wordsOf(...parts) {
  return parts
    .map((p) => String(p ?? ""))
    .join(" ")
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .replace(/[_\-.[\]:*]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase()
}

/** Text fields, most telling first: "company name" is a company, "work email" an address. */
const TEXT_RULES = [
  { field: "linkedin_url", re: /linkedin|linked in/ },
  { field: "email", re: /e ?mail|courriel|correo|\bmail ?adres/ },
  { field: "phone", re: /\b(phone|mobile|telephone|telefoon|telefon|téléphone|teléfono|tel)\b/ },
  { field: "company", re: /\b(company|organi[sz]ation|employer|business name|bedrijf|bedrijfsnaam|unternehmen|firma|société|entreprise|empresa)\b/ },
  { field: "first_name", re: /\b(first ?name|given ?name|forename|fname|voornaam|vorname|prénom|prenom|nombre de pila)\b/ },
  { field: "last_name", re: /\b(last ?name|sur ?name|family ?name|lname|achternaam|familienaam|nachname|nom de famille|apellidos?)\b/ },
  { field: "country_name", re: /\b(country|land|pays|país|pais)\b/ },
  { field: "full_name", re: /\b(full ?name|your name|name|naam|nom|nombre)\b/ },
]

/** Words of a field no profile value belongs in, whatever else its label says. */
const NOT_A_PROFILE_FIELD_RE = /\b(user ?name|login|password|coupon|promo|search|zip|post ?code|postal|city|state|province|street|address line|date of birth|birth|ssn|social security|card|account number|customer (id|number)|order|website|job title|title|role)\b/

const REQUEST_TEXT_RE = /\b(message|comments?|details?|describe|description|request|reason|additional|anything else|notes?|how can we help|bericht|opmerking|toelichting|nachricht|anliegen|mensaje)\b/

/** What the person asks for, strongest first. */
const WANT_TIERS = [/\b(delet|eras|remov|forgotten|verwijder|lösch|supprim|elimin|borrar)/, /\b(opt.?out|do not sell|don't sell|do not share|suppress|unsubscribe|object|stop (processing|using)|afmeld|bezwaar)/]
const OTHER_RIGHT_RE = /\b(access|copy of|know what|correct|rectif|update|portab|restrict|inzage|auskunft|accès)/

const REQUEST_CHOICE_RE = /\b(request|right|rights|type|what (would|do) you|how can we|subject|purpose|inquiry|enquiry|topic|reason|action|regarding|i want|i would like|verzoek|anfrage|demande)\b/
const WHO_CHOICE_RE = /\b(i am|i'm|are you|relationship|capacity|behalf|requester|requestor|submitting as|making this request)\b/
const WHO_SELF_RE = /\b(myself|my ?self|my own|data subject|individual|consumer|the person|self|i am the|yes)\b/
const WHO_NOT_SELF_RE = /\b(agent|on behalf of (someone|another|a )|parent|guardian|attorney|representative|employee of|customer of)\b/
const LAW_CHOICE_RE = /\b(law|regulation|jurisdiction|framework|legislation|region|residen|location|where (are|do) you)\b/
const LAW_GDPR_RE = /\b(gdpr|european|europe|eu|eea|united kingdom|uk)\b/

const NEVER_TICK_RE = /\b(news ?letter|marketing|subscribe|offers?|promot|updates? (from|about)|product news|keep me (informed|posted|updated)|tips|events?|webinar)\b/
const CONFIRM_TICK_RE = /\b(confirm|certify|declare|attest|affirm|agree|consent|acknowledge|accept|accurate|true and|truthful|privacy (policy|notice|statement)|terms|i am the|under penalty|bevestig|akkoord|verklaar|bestätige|j'accepte|acepto)\b/

/**
 * Whether the page's form is the one for a privacy request, and not the
 * newsletter box or the search field that also lives on the page.
 * @param {import("../ai/mapping.js").FormDescription & { formText?: string, pagePath?: string }} description
 */
export function looksLikePrivacyForm(description) {
  // An error page that still shows a contact form is not the provider's opt out form.
  if (/\b(page not found|not found|404|access (to this page )?(has been |is )?denied|forbidden)\b/.test(wordsOf(description.pageTitle))) return false
  const own = wordsOf(description.formText)
  const privacy = (text) => PRIVACY_FORM_RE.test(text)
  // A newsletter box on a privacy page stays a newsletter box.
  if (/\b(news ?letter|subscribe|sign ?up|stay (in touch|up to date|updated)|get (the latest|updates))\b/.test(own) && !REQUEST_WORDS_RE.test(own)) return false
  return privacy(wordsOf(description.pageTitle, description.heading, description.formText, description.pagePath))
}

/** Words only a request form uses; "privacy" alone also stands under every newsletter box. */
const REQUEST_WORDS_RE = /\b(opt.?out|remov|delet|eras|do not sell|data (subject|request|removal|deletion)|gdpr|ccpa|dsar|suppress|unsubscribe|forgotten|verwijder)/
const PRIVACY_FORM_RE = /\b(opt.?out|remov|delet|eras|privacy|do not sell|data (subject|request|removal|deletion|protection)|personal (data|information)|gdpr|ccpa|dsar|suppress|unsubscribe|forgotten|verwijder|datenschutz|données personnelles)/

/** Words on a button that sends a request, and words of a button that does something else (a next step, a code, a newsletter). */
const SEND_BUTTON_RE = /\b(submit|send|request|opt.?out|remove|delete|erase|unsubscribe|suppress|confirm|verstuur|verzend|verzenden|verwijder|absenden|senden|löschen|envoyer|supprimer|enviar|eliminar)/
const WRONG_BUTTON_RE = /\b(subscribe|sign ?up|sign ?in|log ?in|register|search|book|demo|download|get started|start (free|now)|join|try|buy|contact sales|next|continue|code)\b/

/**
 * Whether a button with these words may be pressed by the built in reader.
 * @param {string} words
 */
export function isSendButton(words) {
  const w = wordsOf(words)
  return SEND_BUTTON_RE.test(w) && !WRONG_BUTTON_RE.test(w)
}

function pickWanted(options) {
  const usable = options.filter((o) => wordsOf(o.label, o.value).length > 0)
  for (const tier of WANT_TIERS) {
    const hits = usable.filter((o) => tier.test(wordsOf(o.label, o.value)))
    const clean = hits.filter((o) => !OTHER_RIGHT_RE.test(wordsOf(o.label)))
    if (clean.length > 0) return clean[0]
    if (hits.length > 0) return hits[0]
  }
  return null
}

/**
 * Map a form by its own words.
 * @param {import("../ai/mapping.js").FormDescription & { formText?: string, pagePath?: string }} description
 * @param {{ countryCode?: string | null }} [person]
 * @returns {{ ok: true, actions: import("../ai/mapping.js").MappedAction[] } | { ok: false, reason: string }}
 */
export function mapByRules(description, person = {}) {
  if (!looksLikePrivacyForm(description)) return { ok: false, reason: "the page's form does not say it is for a privacy request" }
  /** @type {import("../ai/mapping.js").MappedAction[]} */
  const actions = []
  const used = new Set()
  const add = (field, action, profileField, optionValue = null) => actions.push({ fieldId: field.id, kind: field.kind, label: field.label || field.name, action, profileField, optionValue })

  for (const field of description.fields) {
    // An example in the box ("jane.doe@example.com") says what it wants; the example itself is no word of the form.
    const example = /@/.test(field.placeholder ?? "") ? "email" : field.placeholder
    const words = wordsOf(field.label, example, field.name)

    if (TEXT_KINDS.includes(field.kind)) {
      if (field.kind === "email" && !used.has("email")) {
        used.add("email")
        add(field, "fill", "email")
        continue
      }
      // A second address box asks to type it again.
      if (field.kind === "email" || (used.has("email") && /\b(confirm|re ?enter|repeat|again|verify)\b.{0,20}e ?mail|e ?mail.{0,20}\b(confirm|again|repeat)\b/.test(words))) {
        add(field, "fill", "email")
        continue
      }
      if (field.kind === "textarea") {
        if (!used.has("request_text")) {
          used.add("request_text")
          add(field, "fill", "request_text")
        }
        continue
      }
      if (NOT_A_PROFILE_FIELD_RE.test(words) && !/e ?mail|linkedin/.test(words)) continue
      const rule = TEXT_RULES.find((r) => r.re.test(words))
      if (rule && !used.has(rule.field)) {
        used.add(rule.field)
        add(field, "fill", rule.field)
        continue
      }
      if (!rule && field.kind === "text" && REQUEST_TEXT_RE.test(words) && !used.has("request_text")) {
        used.add("request_text")
        add(field, "fill", "request_text")
      }
      continue
    }

    if (field.kind === "select" || field.kind === "radio") {
      const optionWords = field.options.map((o) => wordsOf(o.label, o.value))
      const looksLikeCountries = field.options.length >= 20 && optionWords.some((w) => /\b(netherlands|germany|france)\b/.test(w))
      if (/\b(country|land|pays|país|pais)\b/.test(words) || looksLikeCountries) {
        add(field, "choose", "country_name")
        continue
      }
      if (WHO_CHOICE_RE.test(words)) {
        const self = field.options.find((o) => WHO_SELF_RE.test(wordsOf(o.label, o.value)) && !WHO_NOT_SELF_RE.test(wordsOf(o.label, o.value)))
        if (self) add(field, "choose", null, self.value)
        continue
      }
      const wanted = pickWanted(field.options)
      if (wanted && (REQUEST_CHOICE_RE.test(words) || !words || optionWords.filter((w) => WANT_TIERS.some((t) => t.test(w)) || OTHER_RIGHT_RE.test(w)).length >= 2)) {
        add(field, "choose", null, wanted.value)
        continue
      }
      if (LAW_CHOICE_RE.test(words) && person.countryCode && inGdprArea(person.countryCode)) {
        const gdpr = field.options.find((o) => LAW_GDPR_RE.test(wordsOf(o.label, o.value)))
        if (gdpr) add(field, "choose", null, gdpr.value)
      }
      continue
    }

    if (field.kind === "checkbox") {
      if (NEVER_TICK_RE.test(words)) continue
      const isWanted = WANT_TIERS.some((t) => t.test(words)) && !CONFIRM_TICK_RE.test(words)
      if (isWanted && !OTHER_RIGHT_RE.test(words)) add(field, "check", null)
      else if (CONFIRM_TICK_RE.test(words) || (field.required && words.length > 0 && !OTHER_RIGHT_RE.test(words))) add(field, "check", null)
    }
  }

  if (!actions.some((a) => a.profileField === "email")) return { ok: false, reason: "the form has no field for an email address the tool can find" }
  return { ok: true, actions }
}
