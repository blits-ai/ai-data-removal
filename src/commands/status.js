/**
 * `status`: what went out, when, what the providers answered (as far as the
 * autopilot read it) and what is still to do, from the local logs. It reads
 * no mailbox itself.
 */

import { CATEGORY_LABELS } from "../inbox/classify.js"
import { closedSlugs, providerStates } from "../inbox/engine.js"
import { lastFormAnswers, readEntries, refusedSlugs, sentSlugs } from "../log.js"
import { movedSlugs } from "../mail/sender.js"
import { planCounts } from "../plan.js"
import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { createScheduler } from "../schedule.js"
import { JOB_LABEL, summarize } from "./autopilot.js"
import { longDate, plural, planFor, requireProfile } from "./common.js"

/** One month after a day, the deadline of Article 12(3) GDPR (shorter months end on their last day). */
export function oneMonthAfter(date) {
  const d = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 1))
  const lastDay = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate()
  d.setUTCDate(Math.min(date.getUTCDate(), lastDay))
  return d
}

function autopilotIsOn(home) {
  const file = join(home, "autopilot.json")
  if (!existsSync(file)) return false
  try {
    return JSON.parse(readFileSync(file, "utf8"))?.on === true
  } catch {
    return false
  }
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
  // A dead address the list has since replaced: that request still has to go out.
  for (const slug of movedSlugs(plan.filter((i) => i.mail).map((i) => ({ slug: i.provider.slug, to: i.provider.privacyEmail })), entries)) {
    sent.delete(slug)
    refused.delete(slug)
  }
  const lastSent = new Map()
  for (const e of entries) if (e.status === "sent" && !e.test) lastSent.set(e.slug, e)
  const forms = lastFormAnswers(readEntries(files.formsLog))
  const now = ctx.now()

  // Closed before a mail or form went out: nothing is left to send there.
  const closed = closedSlugs(readEntries(files.inboxLog))
  const mailItems = plan.filter((i) => i.mail && (sent.has(i.provider.slug) || !closed.has(i.provider.slug)))
  const formItems = plan.filter((i) => i.formOnly || i.formOptional)
  const mailsSent = mailItems.filter((i) => sent.has(i.provider.slug))
  const mailsRefused = mailItems.filter((i) => !sent.has(i.provider.slug) && refused.has(i.provider.slug))
  const mailsOpen = mailItems.filter((i) => !sent.has(i.provider.slug) && !refused.has(i.provider.slug))
  const formOut = (i) => ["submitted", "sent_unconfirmed"].includes(forms.get(i.provider.slug)?.outcome)
  const formsDone = formItems.filter(formOut)
  const formsOpen = formItems.filter((i) => i.formOnly && !formOut(i) && !closed.has(i.provider.slug))
  const counts = planCounts(plan)

  io.say(`Mails: ${mailsSent.length} of ${mailItems.length} sent, ${mailsOpen.length} still to send${mailsRefused.length ? `, ${mailsRefused.length} refused by the provider's mail server` : ""}.`)
  io.say(`Forms: ${formsDone.length} sent, ${formsOpen.length} form only ${formsOpen.length === 1 ? "provider" : "providers"} still to do.`)
  if (counts.leftOutByRegion) io.say(`${plural(counts.leftOutByRegion, "provider is", "providers are")} left out by the region rule.`)
  if (counts.leftOutByScope) {
    io.say(
      `${plural(counts.leftOutByScope, "provider is", "providers are")} left out: a narrow group of people only${counts.scopeOpen ? ' (run "ai-data-removal setup" to say whether that is you)' : ""}.`,
    )
  }

  if (mailsSent.length > 0) {
    io.say("")
    io.say("Sent:")
    for (const i of mailsSent) {
      const e = lastSent.get(i.provider.slug)
      const at = new Date(e.at)
      const due = i.textKind === "gdpr" ? `, answer due by ${longDate(oneMonthAfter(at), "UTC")}${oneMonthAfter(at) < now ? " (passed)" : ""}` : ""
      io.say(`  ${i.provider.name} <${e.to}> on ${longDate(at)}${due}`)
    }
  }
  if (formsDone.length > 0) {
    io.say("")
    io.say("Forms sent:")
    for (const i of formsDone) {
      const f = forms.get(i.provider.slug)
      io.say(`  ${i.provider.name} on ${longDate(new Date(f.at))}${f.auto ? (f.outcome === "submitted" ? " (by the tool, the page confirmed it)" : " (by the tool, the page did not clearly confirm it)") : ""}`)
    }
  }
  if (mailsRefused.length > 0) {
    io.say("")
    io.say("Refused addresses (please report them, see the README):")
    for (const i of mailsRefused) io.say(`  ${i.provider.name} <${i.provider.privacyEmail}>`)
  }
  if (mailsOpen.length > 0 || formsOpen.length > 0) {
    io.say("")
    io.say("Still to do:")
    if (mailsOpen.length > 0) io.say(`  ${plural(mailsOpen.length, "mail", "mails")}: run "ai-data-removal send", or "ai-data-removal autopilot" to let the tool do all of it`)
    for (const i of formsOpen) {
      const last = forms.get(i.provider.slug)
      io.say(`  form of ${i.provider.name}${last ? ` (last time: ${last.outcome === "skipped" ? "skipped" : "not sent"})` : ""}: run "ai-data-removal forms"`)
    }
  }
  const inbox = readEntries(files.inboxLog)
  if (inbox.length > 0) {
    const states = providerStates(inbox)
    const names = new Map(plan.map((i) => [i.provider.slug, i.provider.name]))
    const overall = summarize(ctx, profile)
    io.say("")
    io.say(`Answers read by the autopilot: ${overall.closed} closed (removed or no data), ${overall.acknowledged} acknowledged, ${overall.waiting} waiting.`)
    for (const [slug, s] of states) {
      if (!names.has(slug) || s.state === "needs_you" || s.state === "refused") continue
      io.say(`  ${names.get(slug)}: ${s.state === "in_progress" || s.by === "person" ? s.note : (CATEGORY_LABELS[s.state === "bounced" ? "bounce" : s.state] ?? s.note)}`)
    }
    if (overall.needsYou.length > 0) {
      io.say("")
      io.say("Left for you:")
      for (const n of overall.needsYou) io.say(`  ${n.provider}: ${n.note}`)
    }
  }
  const runs = readEntries(files.runLog)
  const lastRun = runs[runs.length - 1]
  if (lastRun) {
    io.say("")
    io.say(`Last run: ${lastRun.command} on ${longDate(new Date(lastRun.at))}, ${plural(lastRun.sent ?? 0, "mail", "mails")} sent${lastRun.stopped ? `, stopped: ${lastRun.stopped === "daily_limit" ? "the daily maximum was reached" : String(lastRun.message ?? lastRun.stopped).replace(/\.+$/, "")}` : ""}.`)
  }
  if (autopilotIsOn(files.home)) {
    const job = await (ctx.seams?.scheduler ?? createScheduler()).status(JOB_LABEL).catch(() => ({ installed: false }))
    io.say(job.installed ? "The autopilot runs in the background and goes on by itself." : 'The autopilot is on, but no background job is planned: run "ai-data-removal autopilot --install" to let it go on by itself.')
  }
  io.say("")
  io.say(inbox.length > 0 ? "Under the GDPR a provider has one month to act." : "Answers arrive in your own inbox. \"ai-data-removal autopilot\" reads them for you. Under the GDPR a provider has one month to act.")
  return { mailsSent: mailsSent.length, mailsOpen: mailsOpen.length, formsDone: formsDone.length, formsOpen: formsOpen.length }
}
