/**
 * `handled`: the person says what they did themselves.
 *
 * Some steps happen where the tool cannot look: an answer written by hand, a
 * request sent from another address, a form with a captcha filled in by the
 * person. Without a word about it, `status` would keep the provider under
 * "Left for you". This command writes that word to the same local logs. It
 * sends nothing and opens nothing.
 */

import { appendEntry, lastFormAnswers, readEntries } from "../log.js"
import { UserError, parseList, plural, planFor, requireProfile } from "./common.js"

/**
 * @param {import("./common.js").CommandContext} ctx
 */
export async function handledCommand(ctx) {
  const { io, files, flags } = ctx
  const profile = requireProfile(ctx)
  if (parseList(flags.only).length === 0) {
    throw new UserError('Say which providers, for example: ai-data-removal handled --only zoominfo,lusha. "ai-data-removal list" shows every slug.')
  }
  const plan = planFor(ctx, profile)
  const closed = flags.closed === true
  const at = ctx.now().toISOString()
  const forms = lastFormAnswers(readEntries(files.formsLog))
  for (const { provider, formOnly, textKind } of plan) {
    const formOut = ["submitted", "sent_unconfirmed"].includes(forms.get(provider.slug)?.outcome)
    // A provider that only takes a form: what the person did is that form.
    if (formOnly && !formOut) {
      appendEntry(files.formsLog, { slug: provider.slug, provider: provider.name, outcome: "submitted", method: "by_hand", formUrl: provider.formUrl, textKind, successTextSeen: false, at })
    }
    appendEntry(files.inboxLog, {
      key: `person:${provider.slug}:${at}`,
      slug: provider.slug,
      provider: provider.name,
      category: closed ? "done" : "handled",
      by: "person",
      via: "person",
      from: "",
      receivedAt: null,
      action: "none",
      replyKind: null,
      result: null,
      forPerson: false,
      note: closed ? "closed by you" : "handled by you, their answer follows",
      at,
    })
    io.say(`  ${provider.name}: ${closed ? "closed" : "handled by you, waiting for their answer"}`)
  }
  io.say(`${plural(plan.length, "provider", "providers")} noted. Nothing was sent.`)
  return { noted: plan.length, closed }
}
