/**
 * The form recipe: a tested description of one provider's web form, and the
 * values the tool types into it.
 *
 * A recipe (version 1) is:
 *   url             the form page (https, on the provider's trusted ground)
 *   formSelector    the CSS selector of the form
 *   steps           fill, select, select_value, check, click and wait_for steps
 *   captcha         the kind of captcha the page showed when it was tested
 *   submitSelector  the button that sends the form: the tool NEVER presses it
 *   success         what the page says after a submit, to recognise it
 *
 * Validation is strict: an unknown key or a selector that can never be one is
 * an error, so a recipe in data/providers.json is exactly this shape.
 */

import { countryName } from "../countries.js"
import { textForForm } from "../texts.js"
import { urlIsTrusted } from "./trust.js"

/** The values a fill or select step may type. */
export const FORM_FIELDS = Object.freeze([
  "first_name",
  "last_name",
  "full_name",
  "company",
  "country_name",
  "country_code",
  "linkedin_url",
  "email",
  "phone",
  "request_text",
])

/** The label of each value, where the tool prints it for you to copy. */
export const FORM_FIELD_LABELS = Object.freeze({
  first_name: "First name",
  last_name: "Last name",
  full_name: "Full name",
  company: "Company",
  country_name: "Country",
  country_code: "Country code",
  linkedin_url: "LinkedIn profile",
  email: "Email address",
  phone: "Phone number",
  request_text: "Request text",
})

export const CAPTCHA_KINDS = Object.freeze(["none", "recaptcha_v2", "recaptcha_v3", "hcaptcha", "turnstile", "other"])

export const RECIPE_LIMITS = Object.freeze({
  version: 1,
  maxSteps: 40,
  maxSelectorChars: 300,
  maxUrlChars: 2000,
  maxValueChars: 200,
  maxSuccessTexts: 10,
  minSuccessTextChars: 2,
  maxSuccessTextChars: 200,
  maxUrlIncludesChars: 500,
})

const RECIPE_KEYS = ["version", "url", "formSelector", "steps", "captcha", "submitSelector", "success"]
const STEP_KEYS = {
  fill: ["selector", "field"],
  select: ["selector", "field"],
  select_value: ["selector", "value"],
  check: ["selector"],
  click: ["selector"],
  wait_for: ["selector"],
}

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value)
}

function unknownKeys(obj, allowed) {
  return Object.keys(obj).filter((k) => !allowed.includes(k))
}

/**
 * A light syntax check of a CSS selector: it refuses what can never be one
 * (control characters, a rule block, markup, unclosed brackets or quotes).
 * @returns {string | null} the problem, or null
 */
export function selectorProblem(selector) {
  if (selector.length === 0) return "is empty"
  if (selector.length > RECIPE_LIMITS.maxSelectorChars) return `is longer than ${RECIPE_LIMITS.maxSelectorChars} characters`
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(selector)) return "holds a control character"
  let quote = null
  let parens = 0
  let brackets = 0
  for (let i = 0; i < selector.length; i++) {
    const c = selector[i]
    if (c === "\\") {
      i++
      continue
    }
    if (quote) {
      if (c === quote) quote = null
      continue
    }
    if (c === '"' || c === "'") quote = c
    else if (c === "{" || c === "}" || c === "<" || c === ";") return "holds a character a selector cannot have"
    else if (c === "(") parens++
    else if (c === ")") parens--
    else if (c === "[") brackets++
    else if (c === "]") brackets--
    if (parens < 0 || brackets < 0) return "closes a bracket it never opened"
  }
  if (quote) return "has a quote that is never closed"
  if (parens !== 0 || brackets !== 0) return "has a bracket that is never closed"
  return null
}

function readSelector(value, where, errors) {
  if (typeof value !== "string") {
    errors.push(`${where} must be a selector (text)`)
    return null
  }
  const trimmed = value.trim()
  const problem = selectorProblem(trimmed)
  if (problem) {
    errors.push(`${where} ${problem}`)
    return null
  }
  return trimmed
}

/** The page address of a recipe: https, a real host name, no credentials. */
export function recipeUrlProblem(raw) {
  if (raw.length > RECIPE_LIMITS.maxUrlChars) return `is longer than ${RECIPE_LIMITS.maxUrlChars} characters`
  let url
  try {
    url = new URL(raw)
  } catch {
    return "is not a valid address"
  }
  if (url.protocol !== "https:") return "must start with https://"
  if (url.username || url.password) return "must not carry a user name or password"
  if (!url.hostname.includes(".")) return "must name a public host"
  if (/^[0-9.]+$/.test(url.hostname) || url.hostname.startsWith("[")) return "must name a host, not an IP address"
  return null
}

function readStep(raw, index, errors) {
  const where = `Step ${index + 1}`
  if (!isPlainObject(raw)) {
    errors.push(`${where} must be an object`)
    return null
  }
  const action = raw.action
  if (typeof action !== "string" || !(action in STEP_KEYS)) {
    errors.push(`${where} has an unknown action (one of ${Object.keys(STEP_KEYS).join(", ")})`)
    return null
  }
  const extra = unknownKeys(raw, ["action", ...STEP_KEYS[action]])
  if (extra.length > 0) errors.push(`${where} has keys a ${action} step does not take: ${extra.join(", ")}`)
  const selector = readSelector(raw.selector, `${where} selector`, errors)

  if (action === "fill" || action === "select") {
    if (!FORM_FIELDS.includes(raw.field)) {
      errors.push(`${where} field must be one of ${FORM_FIELDS.join(", ")}`)
      return null
    }
    return selector === null ? null : { action, selector, field: raw.field }
  }
  if (action === "select_value") {
    const value = typeof raw.value === "string" ? raw.value.trim() : null
    if (value === null || value.length === 0 || value.length > RECIPE_LIMITS.maxValueChars) {
      errors.push(`${where} value must be text of 1 to ${RECIPE_LIMITS.maxValueChars} characters`)
      return null
    }
    return selector === null ? null : { action, selector, value }
  }
  return selector === null ? null : { action, selector }
}

/**
 * Validate and normalise a recipe.
 * @returns {{ ok: true, recipe: any } | { ok: false, errors: string[] }}
 */
export function parseFormRecipe(raw) {
  const errors = []
  if (!isPlainObject(raw)) return { ok: false, errors: ["The recipe must be an object"] }
  const extra = unknownKeys(raw, RECIPE_KEYS)
  if (extra.length > 0) errors.push(`Unknown keys: ${extra.join(", ")}`)
  if (raw.version !== RECIPE_LIMITS.version) errors.push(`version must be ${RECIPE_LIMITS.version}`)

  let url = null
  if (typeof raw.url !== "string") errors.push("url must be the address of the form page")
  else {
    const problem = recipeUrlProblem(raw.url.trim())
    if (problem) errors.push(`url ${problem}`)
    else url = raw.url.trim()
  }

  const formSelector = readSelector(raw.formSelector, "formSelector", errors)
  const submitSelector = readSelector(raw.submitSelector, "submitSelector", errors)

  const steps = []
  if (!Array.isArray(raw.steps) || raw.steps.length === 0) errors.push("steps must be a list of at least one step")
  else if (raw.steps.length > RECIPE_LIMITS.maxSteps) errors.push(`steps may hold at most ${RECIPE_LIMITS.maxSteps} steps`)
  else {
    raw.steps.forEach((s, i) => {
      const step = readStep(s, i, errors)
      if (step) steps.push(step)
    })
    if (steps.length === raw.steps.length && !steps.some((s) => s.action === "fill" || s.action === "select")) {
      errors.push("steps must fill in at least one value (a fill or select step)")
    }
  }

  let captcha = null
  if (!isPlainObject(raw.captcha)) errors.push("captcha must be an object with kind and siteKeySelector")
  else {
    const c = raw.captcha
    const cExtra = unknownKeys(c, ["kind", "siteKeySelector"])
    if (cExtra.length > 0) errors.push(`captcha has unknown keys: ${cExtra.join(", ")}`)
    if (!CAPTCHA_KINDS.includes(c.kind)) errors.push(`captcha.kind must be one of ${CAPTCHA_KINDS.join(", ")}`)
    else if (c.siteKeySelector === null || c.siteKeySelector === undefined) captcha = { kind: c.kind, siteKeySelector: null }
    else if (c.kind === "none") errors.push("captcha.siteKeySelector must be null when captcha.kind is none")
    else {
      const sel = readSelector(c.siteKeySelector, "captcha.siteKeySelector", errors)
      if (sel !== null) captcha = { kind: c.kind, siteKeySelector: sel }
    }
  }

  let success = null
  if (!isPlainObject(raw.success)) errors.push("success must be an object with textIncludes and urlIncludes")
  else {
    const s = raw.success
    const sExtra = unknownKeys(s, ["textIncludes", "urlIncludes"])
    if (sExtra.length > 0) errors.push(`success has unknown keys: ${sExtra.join(", ")}`)
    const texts = []
    if (!Array.isArray(s.textIncludes)) errors.push("success.textIncludes must be a list of texts")
    else if (s.textIncludes.length > RECIPE_LIMITS.maxSuccessTexts) {
      errors.push(`success.textIncludes may hold at most ${RECIPE_LIMITS.maxSuccessTexts} texts`)
    } else {
      for (const t of s.textIncludes) {
        const v = typeof t === "string" ? t.trim() : ""
        if (v.length < RECIPE_LIMITS.minSuccessTextChars || v.length > RECIPE_LIMITS.maxSuccessTextChars) {
          errors.push(`success.textIncludes entries must be text of ${RECIPE_LIMITS.minSuccessTextChars} to ${RECIPE_LIMITS.maxSuccessTextChars} characters`)
          break
        }
        texts.push(v)
      }
    }
    let urlIncludes = null
    if (s.urlIncludes !== null && s.urlIncludes !== undefined) {
      const v = typeof s.urlIncludes === "string" ? s.urlIncludes.trim() : ""
      if (v.length === 0 || v.length > RECIPE_LIMITS.maxUrlIncludesChars) {
        errors.push(`success.urlIncludes must be null or text of 1 to ${RECIPE_LIMITS.maxUrlIncludesChars} characters`)
      } else urlIncludes = v
    }
    if (texts.length === 0 && urlIncludes === null) errors.push("success needs a text in textIncludes or a urlIncludes")
    success = { textIncludes: texts, urlIncludes }
  }

  if (errors.length > 0 || url === null || formSelector === null || submitSelector === null || captcha === null || success === null) {
    return { ok: false, errors: errors.length > 0 ? errors : ["The recipe is not valid"] }
  }
  return { ok: true, recipe: { version: 1, url, formSelector, steps, captcha, submitSelector, success } }
}

/** True when the recipe's page is on the provider's trusted ground (shared host rule included). */
export function recipeIsTrusted(recipe, trustedDomains) {
  return urlIsTrusted(recipe.url, trustedDomains)
}

/** The values a recipe types, in order, without repeats. */
export function recipeFields(recipe) {
  const out = []
  for (const step of recipe.steps) {
    if ((step.action === "fill" || step.action === "select") && !out.includes(step.field)) out.push(step.field)
  }
  return out
}

function textOrNull(value) {
  const t = typeof value === "string" ? value.trim() : ""
  return t ? t : null
}

/**
 * The values for one provider's form, from the profile and the request text
 * that provider gets. One address per form: the first in the profile (the
 * request text names all of them). Null means the profile has no value and
 * the field stays empty.
 * @param {import("../profile.js").Profile} profile
 * @param {string} requestText the mail text of this provider
 * @returns {Record<string, string | null>}
 */
export function formFieldValues(profile, requestText) {
  const first = profile.firstName.trim()
  const last = profile.lastName.trim()
  const code = profile.countryCode.trim().toUpperCase()
  return {
    first_name: first,
    last_name: last,
    full_name: `${first} ${last}`.trim(),
    company: textOrNull(profile.company),
    country_name: code ? countryName(code) : null,
    country_code: code || null,
    linkedin_url: textOrNull(profile.linkedinUrl),
    email: profile.emails[0].trim().toLowerCase(),
    phone: textOrNull(profile.phone),
    request_text: textOrNull(textForForm(requestText)),
  }
}

/**
 * Whether the page now says the form went through. Only what is new counts:
 * a text already on the page before proves nothing.
 */
export function isSubmitConfirmed(success, before, after) {
  if (success.urlIncludes && after.url.includes(success.urlIncludes) && !before.url.includes(success.urlIncludes)) return true
  const beforeText = before.text.toLowerCase()
  const afterText = after.text.toLowerCase()
  return success.textIncludes.some((t) => {
    const needle = t.toLowerCase()
    return afterText.includes(needle) && !beforeText.includes(needle)
  })
}
