/**
 * Filling a form: by a tested recipe, or by a mapping an AI model proposed.
 * Both walk a FormPage (./page.js, or a fake one in the tests) and both stop
 * short of sending the form: the person checks the filled form and presses
 * the page's own button.
 *
 * Unlike a robot that must get everything right, this fills what it can and
 * reports the rest: a field it could not find, a country the form's list does
 * not hold, or a value the profile does not have is listed for the person to
 * fill in by hand.
 */

import { matchOption } from "../ai/mapping.js"
import { UntrustedPageError, markedFieldSelector } from "./page.js"
import { FORM_FIELD_LABELS } from "./recipe.js"

export const DEFAULT_TIMING = Object.freeze({ formWaitMs: 15_000, stepWaitMs: 5_000, waitForMs: 15_000 })

/**
 * @typedef {Object} FillReport
 * @property {boolean} formFound
 * @property {boolean} leftTrusted   the page left the provider's trusted ground, so filling stopped
 * @property {number} filled         how many values were filled or chosen
 * @property {Array<{ what: string, value: string | null, field: string | null }>} done
 * @property {Array<{ what: string, value: string | null, field: string | null, reason: string }>} forPerson
 */

/**
 * Walk a recipe. Never presses recipe.submitSelector, and FormPage.click
 * refuses any element that would submit.
 * @param {any} page a FormPage
 * @param {any} recipe a parsed recipe
 * @param {Record<string, string | null>} values
 * @param {Partial<typeof DEFAULT_TIMING>} [timingOverrides]
 * @returns {Promise<FillReport>}
 */
export async function fillWithRecipe(page, recipe, values, timingOverrides) {
  const timing = { ...DEFAULT_TIMING, ...(timingOverrides ?? {}) }
  /** @type {FillReport} */
  const report = { formFound: false, leftTrusted: false, filled: 0, done: [], forPerson: [] }
  if (!page.isTrustedNow()) {
    report.leftTrusted = true
    return report
  }
  report.formFound = await page.waitForSelector(recipe.formSelector, timing.formWaitMs)
  if (!report.formFound) return report

  for (const step of recipe.steps) {
    const field = step.action === "fill" || step.action === "select" ? step.field : null
    const what = field ? FORM_FIELD_LABELS[field] : step.action === "select_value" ? `the choice "${step.value}"` : null
    const value = field ? values[field] ?? null : step.action === "select_value" ? step.value : null
    try {
      if (!page.isTrustedNow()) throw new UntrustedPageError(page.currentUrl())
      if (step.action === "click" && step.selector === recipe.submitSelector) continue
      const found = await page.waitForSelector(step.selector, step.action === "wait_for" ? timing.waitForMs : timing.stepWaitMs)
      if (!found) {
        if (what) report.forPerson.push({ what, value, field, reason: "the tool did not find this field on the page" })
        continue
      }
      switch (step.action) {
        case "fill":
          if (value === null) report.forPerson.push({ what, value, field, reason: "your profile has no value for it" })
          else {
            await page.fill(step.selector, value)
            report.filled++
            report.done.push({ what, value, field })
          }
          break
        case "select":
        case "select_value":
          if (value === null) report.forPerson.push({ what, value, field, reason: "your profile has no value for it" })
          else if (await page.selectOption(step.selector, value)) {
            report.filled++
            report.done.push({ what, value, field })
          } else report.forPerson.push({ what, value, field, reason: "the form's list has no matching option" })
          break
        case "check":
          await page.check(step.selector)
          report.done.push({ what: "a required box", value: null, field: null })
          break
        case "click":
          await page.click(step.selector)
          break
        case "wait_for":
          break
      }
    } catch (err) {
      if (err instanceof UntrustedPageError) {
        report.leftTrusted = true
        return report
      }
      if (what) report.forPerson.push({ what, value, field, reason: "the page did not take the value" })
    }
  }
  return report
}

/**
 * Fill a form by a validated AI mapping (see ../ai/mapping.js). The values
 * come from the profile, here on this computer.
 * @param {any} page a FormPage
 * @param {import("../ai/mapping.js").FormDescription} description the description the mapping was made for
 * @param {import("../ai/mapping.js").MappedAction[]} actions
 * @param {Record<string, string | null>} values
 * @returns {Promise<FillReport>}
 */
export async function fillWithMapping(page, description, actions, values) {
  /** @type {FillReport} */
  const report = { formFound: true, leftTrusted: false, filled: 0, done: [], forPerson: [] }
  const byId = new Map(description.fields.map((f) => [f.id, f]))
  for (const action of actions) {
    const field = byId.get(action.fieldId)
    if (!field) continue
    const what = action.label ? `"${action.label}"` : `field ${action.fieldId}`
    try {
      if (!page.isTrustedNow()) throw new UntrustedPageError(page.currentUrl())
      if (action.action === "fill") {
        const value = values[action.profileField] ?? null
        if (value === null) {
          report.forPerson.push({ what, value, field: action.profileField, reason: "your profile has no value for it" })
          continue
        }
        if (field.maxLength && value.length > field.maxLength) {
          // The page would cut the text off; the person writes a shorter one.
          report.forPerson.push({ what, value, field: action.profileField, reason: `the field takes at most ${field.maxLength} characters, so shorten the text` })
          continue
        }
        await page.fill(markedFieldSelector(field.id), value)
        report.filled++
        report.done.push({ what, value, field: action.profileField })
      } else if (action.action === "choose") {
        const option = action.optionValue !== null ? field.options.find((o) => o.value === action.optionValue) : matchOption(field, values[action.profileField] ?? null)
        if (!option) {
          report.forPerson.push({ what, value: values[action.profileField] ?? null, field: action.profileField, reason: "the form's list has no matching option" })
          continue
        }
        if (field.kind === "radio") await page.check(markedFieldSelector(field.id, field.options.indexOf(option)))
        else if (!(await page.selectOption(markedFieldSelector(field.id), option.value))) {
          report.forPerson.push({ what, value: option.label, field: null, reason: "the page did not take the choice" })
          continue
        }
        report.filled++
        report.done.push({ what, value: option.label, field: action.profileField })
      } else if (action.action === "check") {
        await page.check(markedFieldSelector(field.id))
        report.done.push({ what: `${what} (ticked)`, value: null, field: null })
      }
    } catch (err) {
      if (err instanceof UntrustedPageError) {
        report.leftTrusted = true
        return report
      }
      report.forPerson.push({ what, value: null, field: action.profileField, reason: "the page did not take the value" })
    }
  }
  return report
}
