/**
 * `preview`: the dry run. Counts the mails and forms the profile leads to and
 * writes every mail as an .eml file, so you can read exactly what would go
 * out. Sends nothing and opens nothing.
 */

import { mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { buildRequestMail, toEml } from "../mail/build.js"
import { planCounts } from "../plan.js"
import { ensureHome } from "../paths.js"
import { plural, planFor, requireProfile } from "./common.js"

/**
 * Print the counts of a plan.
 * @param {import("../prompt.js").Prompter} io
 * @param {ReturnType<typeof planCounts>} c
 */
export function sayCounts(io, c) {
  io.say(`Your profile leads to ${plural(c.mails + c.formsOnly, "request", "requests")} out of ${c.providers} providers:`)
  io.say(`  ${plural(c.mails, "mail", "mails")} from your own mailbox (${c.mailsGdpr} with the GDPR text, ${c.mailsPlain} with the plain text)`)
  io.say(`  ${plural(c.formsOnly, "web form", "web forms")} you fill in and send yourself (the tool fills ${c.formsOnlyWithRecipe} of them by a tested recipe)`)
  if (c.formsOptional > 0) io.say(`  ${plural(c.formsOptional, "provider also has", "providers also have")} a web form; the mail is enough, the form is optional`)
  if (c.leftOutByRegion > 0) io.say(`  ${plural(c.leftOutByRegion, "provider is", "providers are")} left out: their data covers only countries you do not live or work in`)
  if (c.leftOutByScope > 0) {
    const why = c.scopeOpen > 0 ? 'run "ai-data-removal setup" to say whether that is you' : "you said that is not you"
    io.say(`  ${plural(c.leftOutByScope, "provider is", "providers are")} left out: ${c.leftOutByScope === 1 ? "it holds" : "they hold"} a narrow group of people only (${why})`)
  }
}

/**
 * @param {import("./common.js").CommandContext} ctx
 */
export async function previewCommand(ctx) {
  const { io, files, flags } = ctx
  const profile = requireProfile(ctx)
  const plan = planFor(ctx, profile)
  const counts = planCounts(plan)
  sayCounts(io, counts)

  ensureHome(files.home)
  const outDir = resolve(flags.out ?? files.previewDir)
  mkdirSync(outDir, { recursive: true, mode: 0o700 })
  for (const name of readdirSync(outDir)) {
    if (name.endsWith(".eml") || name === "forms.txt" || name === "mails.txt") rmSync(join(outDir, name))
  }

  const from = profile.mail?.from ?? profile.emails[0]
  let n = 0
  const readable = []
  for (const item of plan.filter((i) => i.mail)) {
    n++
    const mail = buildRequestMail(profile, item, from)
    writeFileSync(join(outDir, `${String(n).padStart(3, "0")}-${item.provider.slug}.eml`), await toEml(mail), { mode: 0o600 })
    readable.push(
      [`From: ${mail.from.name} <${mail.from.address}>`, `To: ${mail.to}`, `Subject: ${mail.subject}`, "", mail.text].join("\n"),
    )
  }
  writeFileSync(join(outDir, "mails.txt"), `${readable.join(`\n\n${"=".repeat(72)}\n\n`)}\n`, { mode: 0o600 })

  const formLines = []
  for (const item of plan.filter((i) => i.formOnly || i.formOptional)) {
    const p = item.provider
    formLines.push(`${p.name} (${item.formOnly ? "form only" : "optional, the mail is enough"}): ${p.formRecipe?.url ?? p.formUrl}`)
  }
  writeFileSync(join(outDir, "forms.txt"), `${formLines.join("\n")}\n`, { mode: 0o600 })

  io.say("")
  io.say(`Nothing was sent. The ${plural(n, "mail is", "mails are")} in ${outDir}`)
  io.say("mails.txt holds every mail as plain text; each .eml file is one mail as your mail program opens it. forms.txt lists the forms.")
  io.say(`The mails would be sent from ${from}. Next: "ai-data-removal send".`)
  return { counts, outDir, mails: n }
}
