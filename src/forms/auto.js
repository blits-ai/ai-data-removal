/**
 * The automatic mode of the forms: the tool fills a provider's form in AND
 * sends it, and opens the confirmation link a provider mails. The guided
 * forms step (./run.js) leaves the last press to the person; this file is
 * what the autopilot uses so nobody has to sit at the keyboard.
 *
 * A form is only sent when all of this holds:
 *   - the page is on the provider's own ground (the trust rule);
 *   - the fields were filled by a tested recipe, by a validated AI mapping,
 *     or by the built in reader (./rules.js), which only reads a form that
 *     says it is for a privacy request;
 *   - no captcha or bot check waits for an answer. The tool never answers
 *     one: such a form is left, and the request goes by mail instead;
 *   - no field the form requires is still empty.
 * Otherwise nothing is pressed and the reason is returned.
 *
 * A form that only takes one email address and no free text is sent once for
 * each address of the profile, so every address is covered.
 */

import { proposeMapping } from "../ai/index.js"
import { sanitizeDescription } from "../ai/mapping.js"
import { appendEntry } from "../log.js"
import { renderRequest } from "../mail/build.js"
import { fillWithMapping, fillWithRecipe } from "./interpreter.js"
import { formFieldValues, isSubmitConfirmed, parseFormRecipe } from "./recipe.js"
import { FORM_READER_VERSION, isSendButton, mapByRules } from "./rules.js"
import { urlIsTrusted } from "./trust.js"

/** Bot checks the visitor has to answer. An invisible score check (reCAPTCHA v3) asks nothing and is not in this list. */
export const BLOCKING_CAPTCHAS = Object.freeze(["recaptcha_v2", "hcaptcha", "turnstile"])

/** Words a page shows after a form went through. Each is checked on its own, so a page that already says "thank you" in its footer does not hide a new "check your inbox". */
const SUCCESS_PATTERNS = [
  /thank you|thanks for/i,
  /has been (received|submitted|sent|recorded|saved|processed)/i,
  /successfully/i,
  /we('ll| will) (process|review|get back|be in touch)/i,
  /check your (e-?mail|inbox)/i,
  /verification (link|e-?mail)/i,
  /we('ve| have)? sent (you )?an? (e-?mail|verification|link)/i,
  /request (received|submitted)/i,
  /you('ve| have) been (removed|opted out|unsubscribed)/i,
  /opt.?out (request )?(is |was )?(complete|received|confirmed)/i,
  /dziękujemy|bedankt|vielen dank|merci/i,
]

/**
 * Whether the page now says the form went through, without a recipe to tell:
 * new words of thanks or receipt, or a new address that shows such words.
 * @param {{ text: string, url: string }} before
 * @param {{ text: string, url: string }} after
 */
export function looksSubmitted(before, after) {
  const newWords = SUCCESS_PATTERNS.some((re) => re.test(after.text) && !re.test(before.text))
  let moved = false
  try {
    const a = new URL(before.url)
    const b = new URL(after.url)
    moved = a.origin + a.pathname !== b.origin + b.pathname
  } catch {
    moved = false
  }
  return newWords || (moved && SUCCESS_PATTERNS.some((re) => re.test(after.text)))
}

/**
 * @typedef {Object} AutoFormResult
 * @property {"submitted" | "unconfirmed" | "captcha" | "missing" | "no_fields" | "no_button" | "not_accepted" | "untrusted" | "error"} outcome
 * @property {"recipe" | "ai" | "rules" | null} method
 * @property {string[]} emailsSent   the addresses a form went out for
 * @property {string} detail         a few plain words for the person
 */

/**
 * One attempt for one address.
 * @returns {Promise<{ outcome: AutoFormResult["outcome"], method: "recipe" | "ai" | "rules" | null, detail: string, filledRequestText: boolean }>}
 */
async function attempt(item, ctx, email) {
  const provider = item.provider
  const trustRule = ctx.trustRule ?? urlIsTrusted
  const isTrusted = (url) => trustRule(url, provider.trustedDomains)
  const request = renderRequest(ctx.profile, provider, item.textKind)
  const values = { ...formFieldValues(ctx.profile, request.body), email }
  const parsed = provider.formRecipe ? parseFormRecipe(provider.formRecipe) : null
  const recipe = parsed?.ok && isTrusted(parsed.recipe.url) ? parsed.recipe : null
  const startUrl = ctx.startUrl ?? recipe?.url ?? provider.formUrl
  const result = (outcome, detail, method = null, filledRequestText = false) => ({ outcome, method, detail, filledRequestText })

  if (!ctx.startUrl && !isTrusted(startUrl)) return result("untrusted", "the form is on a form service many companies use, and the list cannot tie it to this provider")
  const page = await ctx.openPage(ctx.context, isTrusted, {})
  try {
    await page.goto(startUrl)
    if (!page.isTrustedNow()) return result("untrusted", "the page led away from the provider's own site")

    let report = null
    let method = null
    if (recipe && !ctx.startUrl) {
      report = await fillWithRecipe(page, recipe, values, ctx.timing)
      if (report.filled > 0) method = "recipe"
    }
    if (!method && page.isTrustedNow()) await page.waitForFields(ctx.timing?.formWaitMs)
    if (!method && ctx.ai && page.isTrustedNow()) {
      const description = await page.describeFields()
      if (description.fields.length > 0) {
        const mapping = await proposeMapping(ctx.ai, sanitizeDescription(description, values, ctx.profile.emails))
        if (mapping.ok) {
          report = await fillWithMapping(page, description, mapping.actions, values)
          if (report.filled > 0) method = "ai"
        }
      }
    }
    // No recipe and no model (or the model could not place the fields): the built in reader, by the form's own words.
    let whyNot = "the tool found no form on the page"
    if (!method && page.isTrustedNow()) {
      const description = await page.readForm()
      if (description.fields.length > 0) {
        const mapping = mapByRules(description, { countryCode: ctx.profile.countryCode })
        if (mapping.ok) {
          report = await fillWithMapping(page, description, mapping.actions, values)
          if (report.filled > 0) method = "rules"
        } else whyNot = mapping.reason
      }
    }
    if (report?.leftTrusted) return result("untrusted", "the page led away from the provider's own site")
    if (!method) return result("no_fields", `the tool could not read this form (${whyNot})`)

    const captcha = await page.detectCaptcha()
    if (captcha && BLOCKING_CAPTCHAS.includes(captcha)) return result("captcha", "the form has a bot check that asks for an answer; the tool never answers one", method)

    const formSelector = method === "recipe" ? recipe.formSelector : "[data-aidr-field]"
    const missing = await page.missingRequired(formSelector)
    if (missing.length > 0) return result("missing", `the form requires what the profile does not have: ${missing.slice(0, 4).join(", ")}`, method)

    const submitSelector = method === "recipe" ? recipe.submitSelector : await page.findSubmit()
    if (!submitSelector) return result("no_button", "the tool found no single button that sends this form", method)
    // The built in reader only presses a button whose words send a request, never "Subscribe" or "Next".
    if (method === "rules" && !isSendButton(await page.wordsOf(submitSelector))) return result("no_button", "the form's button does not say it sends a request", method)

    const before = { text: await page.bodyText(), url: page.currentUrl() }
    await page.submit(submitSelector)
    const after = { text: await page.bodyText(), url: page.currentUrl() }
    const confirmed = (method === "recipe" && isSubmitConfirmed(recipe.success, before, after)) || looksSubmitted(before, after)
    // Pressed, but the form still stands there with everything filled in: it was not taken, so it does not count as sent.
    if (!confirmed && method !== "recipe" && (await page.stillFilled())) return result("not_accepted", "the tool pressed the button, but the page kept the form open, so it does not count as sent", method)
    const filledRequestText = report.done.some((d) => d.field === "request_text")
    return result(confirmed ? "submitted" : "unconfirmed", confirmed ? "sent, and the page confirmed it" : "sent, but the page did not clearly confirm it", method, filledRequestText)
  } catch (err) {
    return result("error", `the page did not work (${String(err?.message ?? err).split("\n")[0].slice(0, 140)})`)
  } finally {
    await page.close()
  }
}

/**
 * Fill in and send one provider's form, for every address that needs its own
 * form, and log the outcome in forms.jsonl.
 * @param {import("../plan.js").PlanItem} item
 * @param {Object} ctx
 * @param {import("../profile.js").Profile} ctx.profile
 * @param {any} ctx.context          a Playwright BrowserContext
 * @param {(context: any, isTrusted: (url: string) => boolean, hooks: any) => Promise<any>} ctx.openPage
 * @param {import("../ai/index.js").AiProvider | null} ctx.ai
 * @param {string} ctx.logFile
 * @param {string} [ctx.startUrl]    another address on the provider's ground to start from (a link the provider mailed)
 * @param {(url: string, trusted: string[]) => boolean} [ctx.trustRule]
 * @param {Partial<{ formWaitMs: number, stepWaitMs: number, waitForMs: number }>} [ctx.timing]
 * @param {() => Date} [ctx.now]
 * @returns {Promise<AutoFormResult>}
 */
export async function sendFormAuto(item, ctx) {
  const emails = ctx.profile.emails
  const first = await attempt(item, ctx, emails[0])
  const emailsSent = []
  let outcome = first.outcome
  let detail = first.detail
  if (first.outcome === "submitted" || first.outcome === "unconfirmed") {
    emailsSent.push(emails[0])
    // The request text names every address. A form without room for it only knows the one address typed in.
    if (!first.filledRequestText) {
      for (const email of emails.slice(1)) {
        const next = await attempt(item, ctx, email)
        if (next.outcome === "submitted" || next.outcome === "unconfirmed") emailsSent.push(email)
        else detail = `${detail}; for ${email}: ${next.detail}`
        if (next.outcome === "unconfirmed" && outcome === "submitted") outcome = "unconfirmed"
      }
    }
  }
  appendEntry(ctx.logFile, {
    slug: item.provider.slug,
    provider: item.provider.name,
    outcome: outcome === "submitted" ? "submitted" : outcome === "unconfirmed" ? "sent_unconfirmed" : "not_submitted",
    auto: true,
    reason: outcome,
    detail,
    method: first.method ?? "none",
    reader: FORM_READER_VERSION,
    emails: emailsSent,
    formUrl: ctx.startUrl ?? item.provider.formRecipe?.url ?? item.provider.formUrl,
    textKind: item.textKind,
    successTextSeen: outcome === "submitted",
    at: (ctx.now ?? (() => new Date()))().toISOString(),
  })
  return { outcome, method: first.method, emailsSent, detail }
}

const VERIFIED_RE = /(e-?mail|address|request|identity) (has been |is |was )?(now )?(verified|confirmed|validated)|verification (is )?(complete|successful)|thank you for (confirming|verifying)|successfully (verified|confirmed|opted out|removed|unsubscribed)|request (has been|is|was) (received|submitted|confirmed|recorded)|you('ve| have) been (removed|opted out)|we('ll| will) (now )?(process|remove|delete)/i

/**
 * Open the confirmation link a provider mailed and finish what the page
 * asks: nothing when it already confirms, else one confirm button, else a
 * short form (with AI). Nothing is pressed unless the page is on the
 * provider's own ground after every redirect.
 * @param {string} link
 * @param {import("../plan.js").PlanItem} item
 * @param {Object} ctx the same context as sendFormAuto
 * @returns {Promise<{ result: "confirmed" | "opened" | "untrusted" | "captcha" | "failed", detail: string }>}
 */
export async function followLink(link, item, ctx) {
  const provider = item.provider
  const trustRule = ctx.trustRule ?? urlIsTrusted
  const isTrusted = (url) => trustRule(url, provider.trustedDomains)
  let page = null
  try {
    page = await ctx.openPage(ctx.context, isTrusted, {})
    await page.goto(link)
    if (!page.isTrustedNow()) return { result: "untrusted", detail: `the link led to ${hostOf(page.currentUrl())}, which is not an address listed for ${provider.name}; the tool did nothing there` }
    const first = await page.bodyText()
    if (VERIFIED_RE.test(first)) return { result: "confirmed", detail: "the page confirmed the request" }

    const captcha = await page.detectCaptcha()
    if (captcha && BLOCKING_CAPTCHAS.includes(captcha)) return { result: "captcha", detail: "the page has a bot check that asks for an answer; the tool never answers one" }

    const confirm = await page.findConfirm()
    if (confirm) {
      const before = { text: first, url: page.currentUrl() }
      await page.submit(confirm.selector)
      const after = { text: await page.bodyText(), url: page.currentUrl() }
      if (!page.isTrustedNow()) return { result: "untrusted", detail: "the page led away from the provider's own site after the confirm button" }
      if (VERIFIED_RE.test(after.text) || looksSubmitted(before, after)) return { result: "confirmed", detail: `pressed "${confirm.words}" and the page confirmed it` }
      return { result: "opened", detail: `pressed "${confirm.words}", but the page did not clearly confirm it` }
    }
    // No single button: the page may hold a short form (which profile, which request).
    await page.close()
    page = null
    const form = await attempt(item, { ...ctx, startUrl: link }, ctx.profile.emails[0])
    if (form.outcome === "submitted") return { result: "confirmed", detail: "filled in and sent the form behind the link, and the page confirmed it" }
    if (form.outcome === "captcha") return { result: "captcha", detail: form.detail }
    if (form.outcome === "unconfirmed") return { result: "opened", detail: "filled in and sent the form behind the link, but the page did not clearly confirm it" }
    return { result: "opened", detail: "the link was opened, but the page did not clearly confirm the request" }
  } catch (err) {
    return { result: "failed", detail: `the link did not open (${String(err?.message ?? err).split("\n")[0].slice(0, 140)})` }
  } finally {
    if (page) await page.close()
  }
}

function hostOf(url) {
  try {
    return new URL(url).hostname
  } catch {
    return String(url).slice(0, 60)
  }
}
