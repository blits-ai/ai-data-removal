/**
 * The field mapping an AI model proposes for a form without a tested recipe,
 * and its validation.
 *
 * THE PRIVACY DESIGN (fixed). The model never receives the person's details.
 * It receives:
 *   1. the form's own description, read from the page: labels, names, types,
 *      options and required flags, with no value anybody typed;
 *   2. the NAMES of the values the tool can fill in (PROFILE_FIELD_NAMES),
 *      the same list for everybody.
 * It answers, per form field, which value NAME goes there, or which of the
 * form's own options to choose. The tool checks that answer against
 * MAPPING_SCHEMA and against the form, fills in the values locally, and shows
 * the person what it filled before they submit anything.
 *
 * As a second line, sanitizeDescription removes any profile value that a page
 * might show in its own text before the description leaves this computer.
 */

import { FORM_FIELDS } from "../forms/recipe.js"
import { validate } from "../schema.js"

/** The names the model may use. Names only: never values. */
export const PROFILE_FIELD_NAMES = FORM_FIELDS

export const FIELD_KINDS = Object.freeze(["text", "email", "tel", "url", "number", "date", "textarea", "select", "radio", "checkbox"])

const TEXT_KINDS = ["text", "email", "tel", "url", "number", "date", "textarea"]
const CHOICE_KINDS = ["select", "radio"]

/**
 * The answer the model must give. Written for OpenAI structured output in
 * strict mode: every key required, no extra keys, null where a key does not
 * apply.
 */
export const MAPPING_SCHEMA = Object.freeze({
  type: "object",
  additionalProperties: false,
  required: ["fields"],
  properties: {
    fields: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["field_id", "action", "profile_field", "option_value"],
        properties: {
          field_id: { type: "string" },
          action: { type: "string", enum: ["fill", "choose", "check", "leave_empty"] },
          profile_field: { type: ["string", "null"], enum: [...PROFILE_FIELD_NAMES, null] },
          option_value: { type: ["string", "null"] },
        },
      },
    },
  },
})

/**
 * @typedef {Object} FieldDescription
 * @property {string} id            f1, f2, ... set by the tool on the page
 * @property {string} kind          one of FIELD_KINDS
 * @property {string} label
 * @property {string} name
 * @property {string} placeholder
 * @property {boolean} required
 * @property {number | null} maxLength
 * @property {Array<{ value: string, label: string }>} options
 */

/**
 * @typedef {Object} FormDescription
 * @property {string} pageTitle
 * @property {string} heading
 * @property {FieldDescription[]} fields
 */

/**
 * @typedef {Object} MappedAction
 * @property {string} fieldId
 * @property {string} kind
 * @property {string} label
 * @property {"fill" | "choose" | "check"} action
 * @property {string | null} profileField
 * @property {string | null} optionValue
 */

function escapeRegExp(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
}

/**
 * Remove every profile value from the description's texts, as a second line
 * behind the rule that the description holds only the page's own words.
 * The request text is not scrubbed word by word (its words are ordinary
 * words such as "delete" and "data"); it is never in a description because
 * the description is read before anything is filled in and holds no values.
 * @param {FormDescription} description
 * @param {Record<string, string | null>} values the person's form values
 * @param {string[]} [extra] more values to remove, such as every address of the profile
 * @returns {FormDescription}
 */
export function sanitizeDescription(description, values, extra = []) {
  const named = ["first_name", "last_name", "full_name", "email", "phone", "linkedin_url", "company"].map((k) => values[k])
  const secrets = [...named, ...extra]
    .filter((v) => typeof v === "string")
    .map((v) => v.trim())
    .filter((v) => v.length >= 2 && v.length <= 400)
    .sort((a, b) => b.length - a.length)
  const patterns = [...new Set(secrets)].map((s) => new RegExp(`(?<![\\p{L}\\p{N}])${escapeRegExp(s)}(?![\\p{L}\\p{N}])`, "giu"))
  const scrub = (text) => {
    let out = String(text ?? "")
    for (const re of patterns) out = out.replace(re, "[removed]")
    return out
  }
  // Country names and codes are left alone: they are the options of a country list.
  const keep = new Set([values.country_name, values.country_code].filter(Boolean).map((v) => String(v).toLowerCase()))
  const scrubUnlessCountry = (text) => (keep.has(String(text ?? "").toLowerCase()) ? String(text) : scrub(text))
  return {
    pageTitle: scrub(description.pageTitle),
    heading: scrub(description.heading),
    fields: description.fields.map((f) => ({
      ...f,
      label: scrubUnlessCountry(f.label),
      name: scrub(f.name),
      placeholder: scrub(f.placeholder),
      options: f.options.map((o) => ({ value: scrubUnlessCountry(o.value), label: scrubUnlessCountry(o.label) })),
    })),
  }
}

/**
 * Check the model's answer against MAPPING_SCHEMA and the form. A wrong shape
 * rejects the whole answer; an entry that does not fit its field is dropped
 * and reported, the rest is used.
 * @param {unknown} answer
 * @param {FormDescription} description
 * @returns {{ ok: true, actions: MappedAction[], dropped: Array<{ fieldId: string, reason: string }> } | { ok: false, errors: string[] }}
 */
export function validateMapping(answer, description) {
  const errors = validate(MAPPING_SCHEMA, answer)
  if (errors.length > 0) return { ok: false, errors }
  const byId = new Map(description.fields.map((f) => [f.id, f]))
  const actions = []
  const dropped = []
  const seen = new Set()
  for (const entry of /** @type {any} */ (answer).fields) {
    const field = byId.get(entry.field_id)
    const drop = (reason) => dropped.push({ fieldId: entry.field_id, reason })
    if (entry.action === "leave_empty") continue
    if (!field) {
      drop("the form has no such field")
      continue
    }
    if (seen.has(field.id)) {
      drop("the field is mapped twice")
      continue
    }
    if (entry.action === "fill") {
      if (!TEXT_KINDS.includes(field.kind)) drop(`a ${field.kind} field cannot be typed into`)
      else if (!entry.profile_field) drop("fill needs a profile field")
      else if (entry.profile_field === "request_text" && field.kind !== "textarea" && field.kind !== "text") drop("the request text only goes into a text box")
      else {
        seen.add(field.id)
        actions.push({ fieldId: field.id, kind: field.kind, label: field.label || field.name, action: "fill", profileField: entry.profile_field, optionValue: null })
      }
      continue
    }
    if (entry.action === "choose") {
      if (!CHOICE_KINDS.includes(field.kind)) drop(`a ${field.kind} field has no options to choose from`)
      else if (entry.option_value !== null && entry.profile_field !== null) drop("choose takes an option or a profile field, not both")
      else if (entry.option_value !== null) {
        if (!field.options.some((o) => o.value === entry.option_value)) drop("the option is not one of the field's own options")
        else {
          seen.add(field.id)
          actions.push({ fieldId: field.id, kind: field.kind, label: field.label || field.name, action: "choose", profileField: null, optionValue: entry.option_value })
        }
      } else if (entry.profile_field === "country_name" || entry.profile_field === "country_code") {
        seen.add(field.id)
        actions.push({ fieldId: field.id, kind: field.kind, label: field.label || field.name, action: "choose", profileField: entry.profile_field, optionValue: null })
      } else drop("choose needs one of the field's options, or the country")
      continue
    }
    if (entry.action === "check") {
      if (field.kind !== "checkbox") drop(`only a checkbox can be ticked, not a ${field.kind} field`)
      else {
        seen.add(field.id)
        actions.push({ fieldId: field.id, kind: field.kind, label: field.label || field.name, action: "check", profileField: null, optionValue: null })
      }
    }
  }
  return { ok: true, actions, dropped }
}

/**
 * The option of a choice field that matches a profile value (a country), by
 * value or by visible text, case and spacing ignored.
 * @param {FieldDescription} field
 * @param {string | null} value
 */
export function matchOption(field, value) {
  if (!value) return null
  const norm = (s) => String(s ?? "").trim().toLowerCase().replace(/\s+/g, " ")
  const wanted = norm(value)
  return field.options.find((o) => norm(o.value) === wanted) ?? field.options.find((o) => norm(o.label) === wanted) ?? null
}
