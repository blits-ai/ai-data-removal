/**
 * `forms`: the providers that take only a web form (and, with
 * --include-both, the optional forms of providers that also take mail).
 * Each form opens in a visible browser on your computer and is filled in as
 * far as the tool can; you look it over, pass any captcha yourself, and press
 * the page's own button. The tool then asks whether it went through.
 *
 *   --include-both   also the forms of providers that take mail
 *   --again          also forms you already said you sent
 *   --only a,b       only these providers (slugs)
 *   --browser chrome|msedge
 *   --model name     the AI model (default gpt-6-luna)
 *   --no-ai          never use AI
 */

import { AI_PROVIDERS, createAiProvider, resolveModel } from "../ai/index.js"
import { openFormPage, launchBrowser } from "../forms/page.js"
import { runOneForm } from "../forms/run.js"
import { lastFormAnswers, readEntries } from "../log.js"
import { ensureHome } from "../paths.js"
import { InputEndedError } from "../prompt.js"
import { UserError, plural, planFor, requireProfile } from "./common.js"

/**
 * Ask whether to use AI, and for the key when it is not in the environment.
 * @param {import("./common.js").CommandContext} ctx
 * @returns {Promise<import("../ai/index.js").AiProvider | null>}
 */
export async function chooseAi(ctx) {
  const { io, flags, env } = ctx
  if (flags["no-ai"]) return null
  const entry = AI_PROVIDERS.openai
  const model = resolveModel(flags.model)
  io.say("")
  io.say("Optional: for a form without a tested recipe, an AI model can say which field is which.")
  io.say("It gets the form's field list (labels, types, options) and the NAMES of your details, never the details themselves.")
  io.say("The tool fills the values in on your computer. You need your own OpenAI API key.")
  let key = env[entry.keyEnv] ?? ""
  if (key) {
    if (!(await io.confirm(`Use the OpenAI key from ${entry.keyEnv} with model ${model}?`, true))) return null
  } else {
    if (!(await io.confirm("Use an OpenAI API key?", false))) return null
    try {
      key = await io.askHidden("OpenAI API key (typing is hidden):")
    } catch (err) {
      if (err instanceof InputEndedError) return null
      throw err
    }
    if (!key) return null
  }
  return createAiProvider("openai", { apiKey: key, model, fetchImpl: ctx.seams?.fetch })
}

/**
 * @param {import("./common.js").CommandContext} ctx
 */
export async function formsCommand(ctx) {
  const { io, files, flags } = ctx
  const seams = ctx.seams ?? {}
  const profile = requireProfile(ctx)
  ensureHome(files.home)
  const plan = planFor(ctx, profile)
  const answers = lastFormAnswers(readEntries(files.formsLog))
  const wanted = plan.filter((i) => i.formOnly || (flags["include-both"] && i.formOptional))
  const done = wanted.filter((i) => answers.get(i.provider.slug)?.outcome === "submitted")
  const todo = flags.again ? wanted : wanted.filter((i) => answers.get(i.provider.slug)?.outcome !== "submitted")

  io.say(
    `${plural(todo.length, "form", "forms")} to do.${done.length && !flags.again ? ` ${plural(done.length, "form you already sent is", "forms you already sent are")} skipped (--again shows them too).` : ""}`,
  )
  if (!flags["include-both"]) {
    const optional = plan.filter((i) => i.formOptional).length
    if (optional > 0) io.say(`${plural(optional, "provider that takes mail also has", "providers that take mail also have")} a form; --include-both adds those.`)
  }
  if (todo.length === 0) return { submitted: 0 }

  const needsAi = todo.some((i) => !i.provider.formRecipe)
  const ai = needsAi ? await chooseAi(ctx) : null

  let browser = null
  let context = null
  const channels = flags.browser ? [String(flags.browser)] : undefined
  if (flags.browser && !["chrome", "msedge"].includes(String(flags.browser))) throw new UserError("--browser takes chrome or msedge")
  try {
    const launched = await (seams.launchBrowser ?? launchBrowser)({ channels, headless: seams.headless ?? false })
    browser = launched.browser
    context = launched.context
    io.say(`Opened ${launched.channel === "msedge" ? "Microsoft Edge" : "Google Chrome"} in a separate window with an empty profile.`)
  } catch (err) {
    io.say(String(err?.message ?? err))
    io.say("The tool prints each form's address and your values; open the address in your own browser.")
  }

  let submitted = 0
  try {
    for (const [index, item] of todo.entries()) {
      io.say("")
      const go = await io.choose(
        `Form ${index + 1} of ${todo.length}: ${item.provider.name}`,
        [
          { key: "o", label: "Open it" },
          { key: "s", label: "Skip it for now" },
          { key: "q", label: "Stop" },
        ],
        "o",
      )
      if (go === "q") break
      if (go === "s") continue
      const outcome = await runOneForm(item, {
        io,
        profile,
        logFile: files.formsLog,
        context,
        openPage: seams.openPage ?? openFormPage,
        ai,
        trustRule: seams.trustRule,
        timing: seams.timing,
        now: ctx.now,
      })
      if (outcome === "quit") break
      if (outcome === "submitted") submitted++
    }
  } finally {
    if (browser) await browser.close().catch(() => undefined)
  }
  io.say("")
  io.say(`${plural(submitted, "form", "forms")} sent in this run. "ai-data-removal status" shows the rest.`)
  return { submitted }
}
