/**
 * One provider's form, from opening the page to the person's answer.
 *
 *   1. Open the form in the visible browser (or, without a browser, print its
 *      address for the person to open).
 *   2. Fill it in, only while the page is on the provider's trusted ground:
 *      with the tested recipe when there is one; otherwise, when the person
 *      gave an AI key, with a mapping the model proposed from the form's
 *      field list; otherwise, or when either fails, not at all.
 *   3. Print every value the person still has to enter, with its label.
 *   4. The person looks over the form, passes any captcha themselves and
 *      presses the page's own button. In this step the tool never presses
 *      it (the autopilot's own way is in ./auto.js).
 *   5. Ask the person whether the form went through, and log the answer.
 */

import { proposeMapping } from "../ai/index.js"
import { sanitizeDescription } from "../ai/mapping.js"
import { appendEntry } from "../log.js"
import { renderRequest } from "../mail/build.js"
import { fillWithMapping, fillWithRecipe } from "./interpreter.js"
import { FORM_FIELD_LABELS, formFieldValues, isSubmitConfirmed, parseFormRecipe } from "./recipe.js"
import { urlIsTrusted } from "./trust.js"

const CAPTCHA_NAMES = {
  recaptcha_v2: "a reCAPTCHA checkbox",
  recaptcha_v3: "an invisible reCAPTCHA",
  hcaptcha: "an hCaptcha",
  turnstile: "a Cloudflare check",
}

/** The order in which values are printed for the person to copy. */
const PRINT_ORDER = ["full_name", "first_name", "last_name", "email", "company", "country_name", "phone", "linkedin_url", "request_text"]

/**
 * Print values with their labels, for the person to copy into the form.
 * @param {import("../prompt.js").Prompter} io
 * @param {Record<string, string | null>} values
 * @param {string[]} [only] the fields to print; all when left out
 */
export function printValuesForPerson(io, values, only) {
  const fields = PRINT_ORDER.filter((f) => (only ? only.includes(f) : true) && values[f])
  for (const f of fields) {
    if (f === "request_text") {
      io.say(`${FORM_FIELD_LABELS[f]} (copy the lines between the markers):`)
      io.say("----- start of request text -----")
      io.say(values[f])
      io.say("----- end of request text -----")
    } else io.say(`  ${FORM_FIELD_LABELS[f].padEnd(18)} ${values[f]}`)
  }
}

function hostOf(url) {
  try {
    return new URL(url).hostname
  } catch {
    return url
  }
}

/**
 * @typedef {Object} FormContext
 * @property {import("../prompt.js").Prompter} io
 * @property {import("../profile.js").Profile} profile
 * @property {string} logFile
 * @property {any | null} context        a Playwright BrowserContext, or null when no browser runs
 * @property {(context: any, isTrusted: (url: string) => boolean, hooks: any) => Promise<any>} openPage
 * @property {import("../ai/index.js").AiProvider | null} ai
 * @property {(url: string, trusted: string[]) => boolean} [trustRule]   tests replace it for file: pages
 * @property {Partial<{ formWaitMs: number, stepWaitMs: number, waitForMs: number }>} [timing]
 * @property {() => Date} [now]
 */

/**
 * @param {import("../plan.js").PlanItem} item
 * @param {FormContext} ctx
 * @returns {Promise<"submitted" | "not_submitted" | "skipped" | "quit">}
 */
export async function runOneForm(item, ctx) {
  const { io, profile } = ctx
  const provider = item.provider
  const trustRule = ctx.trustRule ?? urlIsTrusted
  const isTrusted = (url) => trustRule(url, provider.trustedDomains)
  const request = renderRequest(profile, provider, item.textKind)
  const values = formFieldValues(profile, request.body)

  const parsed = provider.formRecipe ? parseFormRecipe(provider.formRecipe) : null
  const recipe = parsed?.ok && isTrusted(parsed.recipe.url) ? parsed.recipe : null
  const startUrl = recipe?.url ?? provider.formUrl
  const startTrusted = isTrusted(startUrl)

  io.say("")
  io.say(`${provider.name}`)
  io.say(`  Form: ${startUrl}`)
  if (provider.formSourceUrl && provider.formSourceUrl !== startUrl) io.say(`  The provider links this form from ${provider.formSourceUrl}`)
  if (provider.formRecipeNote) io.say(`  Note: ${provider.formRecipeNote}`)

  let method = "manual"
  let page = null
  /** @type {import("./interpreter.js").FillReport | null} */
  let report = null

  if (ctx.context) {
    try {
      page = await ctx.openPage(ctx.context, isTrusted, {
        onDialog: (message) => io.say(`  The page showed a message: "${String(message).slice(0, 300)}"`),
        onLeaveTrusted: (url) => io.say(`  The page is now on ${hostOf(url)}, which is not an address listed for ${provider.name}. The tool fills in nothing there.`),
      })
      await page.goto(startUrl)
    } catch (err) {
      io.say(`  The page did not open in the browser (${String(err?.message ?? err).split("\n")[0].slice(0, 160)}). Open the address above yourself.`)
      if (page) await page.close()
      page = null
    }
  }

  if (page && !startTrusted) {
    io.say(`  This form is on a form service many companies use, and the provider list cannot tie this page to ${provider.name}. The tool fills in nothing. Check that the page names ${provider.name} before you enter anything.`)
  } else if (page && !page.isTrustedNow()) {
    // Reported by onLeaveTrusted: the start page sent the browser elsewhere.
  } else if (page) {
    if (recipe) {
      report = await fillWithRecipe(page, recipe, values, ctx.timing)
      if (report.filled > 0) method = "recipe"
      else if (!report.leftTrusted) io.say("  The tested recipe no longer fits this page.")
    }
    if (method === "manual" && ctx.ai && page.isTrustedNow()) {
      try {
        const description = await page.describeFields()
        if (description.fields.length === 0) io.say("  The tool found no form fields on this page.")
        else {
          io.say(`  Asking ${ctx.ai.name} (${ctx.ai.model}) which field is which. It gets the form's field list only, none of your details.`)
          const mapping = await proposeMapping(ctx.ai, sanitizeDescription(description, values, profile.emails))
          if (!mapping.ok) io.say(`  The model's answer did not have the right shape, so the tool does not use it.`)
          else {
            report = await fillWithMapping(page, description, mapping.actions, values)
            if (report.filled > 0) method = "ai"
          }
        }
      } catch (err) {
        io.say(`  The AI step did not work: ${String(err?.message ?? err).slice(0, 200)}`)
      }
    }
  } else {
    io.say("  Open the address above in your browser.")
  }

  if (method !== "manual" && report) {
    io.say(`  Filled in ${method === "recipe" ? "with the tested recipe" : "with the AI mapping"}:`)
    for (const d of report.done) io.say(`    ${d.what}${d.value ? `: ${d.value.length > 70 ? `${d.value.slice(0, 67)}...` : d.value}` : ""}`)
    if (report.forPerson.length > 0) {
      io.say("  Still for you to fill in:")
      for (const p of report.forPerson) {
        const shown = p.field === "request_text" ? "(the request text below)" : (p.value ?? "(not in your profile)")
        io.say(`    ${p.what}: ${shown} (${p.reason})`)
      }
      if (report.forPerson.some((p) => p.field === "request_text")) printValuesForPerson(io, values, ["request_text"])
    }
  } else {
    io.say("  Enter these values in the form yourself:")
    printValuesForPerson(io, values)
  }

  if (page) {
    const captcha = await page.detectCaptcha()
    if (captcha) io.say(`  This page has ${CAPTCHA_NAMES[captcha] ?? "a bot check"}. If it asks you something, answer it yourself in the browser window; the tool does not touch it.`)
  } else if (provider.hasCaptcha) {
    io.say("  This form has a captcha or bot check; answer it yourself.")
  }
  if (provider.confirmationMode === "link_to_person") {
    io.say(`  ${provider.name} then mails a link to the address you entered. Open it, or the request does not go ahead.`)
  }
  io.say("  Look over every field, change what you want, and press the form's own button to send it. The tool does not press it.")

  const before = page ? { text: await page.bodyText(), url: page.currentUrl() } : null
  const answer = await io.choose(
    `Did the form of ${provider.name} go through?`,
    [
      { key: "y", label: "Yes, I sent it" },
      { key: "n", label: "No, it did not work or I chose not to send it" },
      { key: "s", label: "Skip for now (ask again next time)" },
      { key: "q", label: "Stop the forms for now" },
    ],
    "s",
  )
  let successSeen = null
  if (page && recipe && before) {
    successSeen = isSubmitConfirmed(recipe.success, before, { text: await page.bodyText(), url: page.currentUrl() })
  }
  if (page) await page.close()

  if (answer === "q") return "quit"
  const outcome = answer === "y" ? "submitted" : answer === "n" ? "not_submitted" : "skipped"
  appendEntry(ctx.logFile, {
    slug: provider.slug,
    provider: provider.name,
    outcome,
    method,
    formUrl: startUrl,
    textKind: item.textKind,
    successTextSeen: successSeen,
    at: (ctx.now ?? (() => new Date()))().toISOString(),
  })
  return outcome
}
