/**
 * `status`: what went out, when, and what is still to do, from the local
 * logs. Version 1 reads no replies: answers arrive in your own inbox.
 */

import { lastFormAnswers, readEntries, refusedSlugs, sentSlugs } from "../log.js"
import { planCounts } from "../plan.js"
import { longDate, plural, planFor, requireProfile } from "./common.js"

/** One month after a day, the deadline of Article 12(3) GDPR (shorter months end on their last day). */
export function oneMonthAfter(date) {
  const d = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 1))
  const lastDay = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate()
  d.setUTCDate(Math.min(date.getUTCDate(), lastDay))
  return d
}

/**
 * @param {import("./common.js").CommandContext} ctx
 */
export async function statusCommand(ctx) {
  const { io, files } = ctx
  const profile = requireProfile(ctx)
  const plan = planFor(ctx, profile)
  const entries = readEntries(files.sentLog)
  const sent = sentSlugs(entries)
  const refused = refusedSlugs(entries)
  const lastSent = new Map()
  for (const e of entries) if (e.status === "sent" && !e.test) lastSent.set(e.slug, e)
  const forms = lastFormAnswers(readEntries(files.formsLog))
  const now = ctx.now()

  const mailItems = plan.filter((i) => i.mail)
  const formItems = plan.filter((i) => i.formOnly || i.formOptional)
  const mailsSent = mailItems.filter((i) => sent.has(i.provider.slug))
  const mailsRefused = mailItems.filter((i) => !sent.has(i.provider.slug) && refused.has(i.provider.slug))
  const mailsOpen = mailItems.filter((i) => !sent.has(i.provider.slug) && !refused.has(i.provider.slug))
  const formsDone = formItems.filter((i) => forms.get(i.provider.slug)?.outcome === "submitted")
  const formsOpen = formItems.filter((i) => i.formOnly && forms.get(i.provider.slug)?.outcome !== "submitted")
  const counts = planCounts(plan)

  io.say(`Mails: ${mailsSent.length} of ${counts.mails} sent, ${mailsOpen.length} still to send${mailsRefused.length ? `, ${mailsRefused.length} refused by the provider's mail server` : ""}.`)
  io.say(`Forms: ${formsDone.length} sent by you, ${formsOpen.length} form only ${formsOpen.length === 1 ? "provider" : "providers"} still to do.`)
  if (counts.leftOut) io.say(`${plural(counts.leftOut, "provider is", "providers are")} left out by the region rule.`)

  if (mailsSent.length > 0) {
    io.say("")
    io.say("Sent:")
    for (const i of mailsSent) {
      const e = lastSent.get(i.provider.slug)
      const at = new Date(e.at)
      const due = i.textKind === "gdpr" ? `, answer due by ${longDate(oneMonthAfter(at))}${oneMonthAfter(at) < now ? " (passed)" : ""}` : ""
      io.say(`  ${i.provider.name} <${e.to}> on ${longDate(at)}${due}`)
    }
  }
  if (formsDone.length > 0) {
    io.say("")
    io.say("Forms you sent:")
    for (const i of formsDone) io.say(`  ${i.provider.name} on ${longDate(new Date(forms.get(i.provider.slug).at))}`)
  }
  if (mailsRefused.length > 0) {
    io.say("")
    io.say("Refused addresses (please report them, see the README):")
    for (const i of mailsRefused) io.say(`  ${i.provider.name} <${i.provider.privacyEmail}>`)
  }
  if (mailsOpen.length > 0 || formsOpen.length > 0) {
    io.say("")
    io.say("Still to do:")
    if (mailsOpen.length > 0) io.say(`  ${plural(mailsOpen.length, "mail", "mails")}: run "ai-data-removal send"`)
    for (const i of formsOpen) {
      const last = forms.get(i.provider.slug)
      io.say(`  form of ${i.provider.name}${last ? ` (last time: ${last.outcome === "skipped" ? "skipped" : "not sent"})` : ""}: run "ai-data-removal forms"`)
    }
  }
  io.say("")
  io.say("Answers arrive in your own inbox; this tool does not read them. Under the GDPR a provider has one month to act.")
  return { mailsSent: mailsSent.length, mailsOpen: mailsOpen.length, formsDone: formsDone.length, formsOpen: formsOpen.length }
}
