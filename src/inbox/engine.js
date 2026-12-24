/**
 * From the mails in the inbox to what the tool does next.
 *
 * `decide` is pure: it takes the answers read from the mailbox, the plan and
 * the logs, and returns one decision per new answer. The caller (the
 * autopilot command) carries the decisions out and writes the outcome to
 * inbox.jsonl, so an answer is handled once.
 *
 * What each kind of answer leads to:
 *   bounce          the address is marked as bounced, so no mail goes there
 *                   again; a provider with a form gets its form instead
 *   done, no_data   the request is closed
 *   acknowledged    nothing, the answer is awaited
 *   verify_link     the link is opened in the browser, when it belongs to the
 *                   provider
 *   use_form        the provider's form is filled in and sent; when that is
 *                   not possible, the fixed text that says the mail stands
 *   needs_identity  the fixed text with the person's details, once
 *   needs_details   the fixed text with the person's details, once; when they
 *                   only ask whether to go ahead with the erasure, the fixed
 *                   yes, once
 *   secure_message  left for the person: the answer waits on the provider's
 *                   own site, often behind a consent screen the tool does not
 *                   accept for anyone
 *   other_address   left for the person: the provider wants the request, or
 *                   its confirmation, from another address of the person, a
 *                   mailbox the tool does not read
 *   refused, other  left for the person, with the reason
 *
 * A provider never gets more than MAX_REPLIES_PER_PROVIDER follow ups, and
 * never the same one twice, so two robots cannot write to each other forever.
 */

import { CATEGORY_LABELS, RULES_VERSION, classifyByRules, classifyReply, looksLikeRequestMail } from "./classify.js"
import { MAX_REPLIES_PER_PROVIDER } from "./replies.js"

/** The key an answer is remembered by: its Message-ID, else folder and number. */
export function messageKey(message) {
  const id = String(message.messageId ?? "").trim()
  return id ? `id:${id}` : `uid:${message.mailbox ?? ""}:${message.uid ?? ""}`
}

/**
 * @typedef {Object} Decision
 * @property {string} key
 * @property {string | null} revises       the key of the earlier reading of the same answer that this one replaces, else null
 * @property {string} slug
 * @property {string} providerName
 * @property {string} category
 * @property {"bounce" | "rules" | "ai"} by
 * @property {"reply" | "bounce" | "sender"} via
 * @property {"none" | "mark_bounced" | "open_link" | "send_form" | "reply"} action
 * @property {"use_form" | "needs_identity" | "needs_details" | "confirm_erasure" | null} replyKind
 * @property {string | null} link          the address to open, for open_link; for send_form the form address the answer names, when it is the provider's own
 * @property {boolean} forPerson           true when the person has to look at it
 * @property {string} note                 a few plain words on what happens
 * @property {Record<string, any>} message the answer itself, for the caller (never logged)
 */

/**
 * @param {Object} options
 * @param {Array<Record<string, any>>} options.messages   parsed answers, oldest first
 * @param {ReturnType<typeof import("./match.js").buildMatcher>} options.matcher
 * @param {import("../plan.js").PlanItem[]} options.plan
 * @param {import("../profile.js").Profile} options.profile
 * @param {Array<Record<string, any>>} options.inboxEntries  inbox.jsonl so far
 * @param {{ classifyReply?: (input: unknown) => Promise<unknown> } | null} [options.ai]
 * @param {(url: string, trusted: string[]) => boolean} options.urlIsTrusted
 * @param {string | null} [options.mailbox]  the address of the one mailbox the tool reads
 * @returns {Promise<Decision[]>}
 */
export async function decide(options) {
  const handled = new Set(options.inboxEntries.map((e) => e.key))
  const items = new Map(options.plan.map((i) => [i.provider.slug, i]))
  /** Follow ups already sent, per provider. */
  const repliesSent = new Map()
  for (const e of options.inboxEntries) {
    if (e.action !== "reply" || e.result !== "sent") continue
    if (!repliesSent.has(e.slug)) repliesSent.set(e.slug, [])
    repliesSent.get(e.slug).push(e.replyKind)
  }

  /** The last word the tool logged about each answer: the first reading, or a later one that replaced it. */
  const lastReading = new Map()
  for (const e of options.inboxEntries) {
    if (typeof e.key !== "string" || e.key.endsWith("#reply")) continue
    lastReading.set(e.revises ?? e.key, e)
  }

  /** @type {Decision[]} */
  const decisions = []
  for (const message of options.messages) {
    const baseKey = messageKey(message)
    let key = baseKey
    let revises = null
    if (handled.has(baseKey)) {
      // Read before. When the rules have learned since, an answer the rules read is read again; a changed meaning replaces the old one.
      const before = lastReading.get(baseKey)
      if (!before || before.by !== "rules" || (before.rules ?? 1) >= RULES_VERSION || !items.has(before.slug)) continue
      const again = classifyByRules(message, { emails: options.profile?.emails, mailbox: options.mailbox ?? null })
      if (again.category === before.category && (!again.optionalForm || before.action === "send_form")) continue
      key = `${baseKey}#r${RULES_VERSION}`
      if (handled.has(key)) continue
      revises = before.key
    }
    const match = revises ? { slug: lastReading.get(baseKey).slug, via: lastReading.get(baseKey).via ?? "reply" } : options.matcher.match(message)
    if (!match) continue
    const item = items.get(match.slug)
    if (!item) continue
    // A mail that only shares the provider's domain must be about the request, else it is the person's own business.
    if (!revises && (match.via === "sender" || match.via === "name") && !message.isBounce && !looksLikeRequestMail(message)) continue
    handled.add(key)

    const provider = item.provider
    const person = { emails: options.profile?.emails, mailbox: options.mailbox ?? null }
    const c = revises ? classifyByRules(message, person) : await classifyReply(message, { ai: options.ai ?? null, profile: options.profile, providerName: provider.name, mailbox: options.mailbox ?? null })
    /** @type {Decision} */
    const d = {
      key,
      revises,
      slug: provider.slug,
      providerName: provider.name,
      category: c.category,
      by: c.by,
      via: match.via,
      action: "none",
      replyKind: null,
      link: null,
      forPerson: false,
      note: CATEGORY_LABELS[c.category] ?? c.category,
      message,
    }
    const sent = repliesSent.get(provider.slug) ?? []
    const mayReply = (kind) => sent.length < MAX_REPLIES_PER_PROVIDER && !sent.includes(kind)
    const planReply = (kind) => {
      d.action = "reply"
      d.replyKind = kind
      if (!repliesSent.has(provider.slug)) repliesSent.set(provider.slug, sent)
      sent.push(kind)
    }

    switch (c.category) {
      case "bounce": {
        // Only a failure for the address the request went to makes that address dead; a follow up that could not be delivered does not.
        const failed = (message.failedRecipients ?? []).map((r) => String(r).toLowerCase())
        const requestAddress = String(provider.privacyEmail ?? "").toLowerCase()
        if (failed.length > 0 && requestAddress && !failed.includes(requestAddress)) {
          d.note = `a follow up to ${failed[0]} could not be delivered; the request itself stands`
          break
        }
        d.action = "mark_bounced"
        d.note = provider.formUrl ? "the address does not exist; the tool uses the provider's form instead" : "the address does not exist and the provider has no form"
        d.forPerson = !provider.formUrl
        break
      }
      case "acknowledged":
        if (c.partial) d.note = "answered part of the request and says so; the request stays open"
        if (c.optionalForm && provider.formUrl) {
          d.action = "send_form"
          d.link = trustedFormLink(message, c.linkIndex, provider, options.urlIsTrusted)
          d.note = "received, their answer follows; they also offer a web form, and the tool sends that too"
        }
        break
      case "other_address":
        d.forPerson = true
        d.note =
          c.variant === "confirm_there"
            ? `they send a confirmation mail to ${(c.addresses ?? []).join(" and ")}, a mailbox the tool does not read; open that mail there and confirm`
            : `they only act on a request that comes from the address itself; send it once from ${(c.addresses ?? []).join(" and ")} too`
        break
      case "verify_link": {
        const link = c.linkIndex !== null ? message.links?.[c.linkIndex]?.url : null
        // A mail known only by the name of its sender proves little: its link is opened only on the provider's own ground.
        if (link && /^https:\/\//i.test(link) && (match.via !== "name" || options.urlIsTrusted(link, provider.trustedDomains ?? []))) {
          d.action = "open_link"
          d.link = link
          d.note = "asked to confirm through a link; the tool opens it"
        } else {
          d.forPerson = true
          d.note = "asked to confirm through a link the tool could not find in the mail"
        }
        break
      }
      case "use_form":
        if (provider.formUrl || trustedFormLink(message, c.linkIndex, provider, options.urlIsTrusted)) {
          d.action = "send_form"
          d.link = trustedFormLink(message, c.linkIndex, provider, options.urlIsTrusted)
          d.note = "asked for their web form; the tool fills it in and sends it"
        } else if (mayReply("use_form")) {
          planReply("use_form")
          d.note = "asked for a web form; the tool answers that the request by mail stands"
        } else {
          d.forPerson = true
          d.note = "asked again for a web form after the tool's answer"
        }
        break
      case "needs_identity":
      case "needs_details":
        if (c.variant === "page_url") {
          d.forPerson = true
          d.note = "they ask for the address of the page about you on their own site; look it up there and answer their mail with it"
        } else if (c.variant === "postal_address") {
          d.forPerson = true
          d.note = "they ask for your home address, which the tool never gives; answer their mail yourself if you want to, or leave it"
        } else if (c.variant === "confirm_erasure") {
          if (mayReply("confirm_erasure")) {
            planReply("confirm_erasure")
            d.note = "they ask whether to go ahead with the erasure; the tool answers yes"
          } else {
            d.forPerson = true
            d.note = "they ask again whether to go ahead with the erasure, after the tool's yes"
          }
        } else if (c.nothingFound && sent.includes("needs_details")) {
          // They had every detail, searched again and still found nothing: that is their answer.
          d.category = "no_data"
          d.note = "they searched with your details and found nothing about you"
        } else if (mayReply(c.category)) {
          planReply(c.category)
          d.note = c.category === "needs_identity" ? "asked for proof of who you are; the tool answers with your details" : "asked for more details; the tool answers with your details"
        } else {
          d.forPerson = true
          d.note = `${CATEGORY_LABELS[c.category]}, again, after the tool's answer`
        }
        break
      case "secure_message":
        d.forPerson = true
        d.note = `sent a secure message; open the mail from ${message.from?.address || provider.name} in your inbox and read it on their site`
        break
      case "refused":
        d.forPerson = true
        break
      case "other":
        // An answer in the request's own thread that the tool cannot place is for the person; anything else is not shown.
        d.forPerson = match.via === "reply" && !message.autoSubmitted && !c.survey
        if (c.survey) d.note = "a question how good their helpdesk was; the tool leaves it alone"
        break
      default:
        break
    }
    decisions.push(d)
  }
  return decisions
}

/**
 * The form address the answer itself names, when it is on the provider's own
 * ground: the provider knows best where its form lives today.
 */
function trustedFormLink(message, linkIndex, provider, urlIsTrusted) {
  const link = linkIndex !== null && linkIndex !== undefined ? message.links?.[linkIndex]?.url : null
  if (!link || !/^https:\/\//i.test(link)) return null
  return urlIsTrusted(link, provider.trustedDomains ?? []) ? link : null
}

/**
 * The providers whose request is closed: the data is gone, or they hold none.
 * Nothing is sent to them any more, also not when the list later names a new
 * address or the provider was closed before its request mail went out.
 * @param {Array<Record<string, any>>} inboxEntries
 * @returns {Set<string>}
 */
export function closedSlugs(inboxEntries) {
  return new Set([...providerStates(inboxEntries)].filter(([, v]) => v.state === "done" || v.state === "no_data").map(([slug]) => slug))
}

/** How far along a provider is, from best to worst known state. */
const STATE_RANK = ["done", "no_data", "refused", "needs_you", "bounced", "in_progress", "acknowledged"]

/**
 * The state of each provider that answered, from inbox.jsonl.
 * @param {Array<Record<string, any>>} inboxEntries
 * @returns {Map<string, { state: string, category: string, by: string, note: string, at: string }>}
 */
export function providerStates(inboxEntries) {
  const out = new Map()
  /** Readings that a later, better reading of the same answer replaced. */
  const replaced = new Set(inboxEntries.map((e) => e.revises).filter(Boolean))
  for (const e of inboxEntries) {
    if (typeof e.slug !== "string" || !e.category || replaced.has(e.key)) continue
    let state = "in_progress"
    if (e.category === "done" || e.category === "no_data" || e.category === "refused" || e.category === "acknowledged") state = e.category
    else if (e.category === "bounce") state = "bounced"
    if (e.forPerson || e.result === "failed") state = e.category === "refused" ? "refused" : "needs_you"
    if (e.category === "verify_link" && e.result === "confirmed") state = "in_progress"
    const previous = out.get(e.slug)
    // A final word (done, no data) is not undone by a later ticket robot.
    if (previous && ["done", "no_data"].includes(previous.state) && !["done", "no_data"].includes(state)) continue
    if (previous && state === "acknowledged" && STATE_RANK.indexOf(previous.state) < STATE_RANK.indexOf("acknowledged")) continue
    // A later mail the tool cannot place does not take an open point off the person's list.
    if (previous?.state === "needs_you" && e.category === "other") continue
    out.set(e.slug, { state, category: String(e.category), by: String(e.by ?? ""), note: String(e.note ?? ""), at: String(e.at ?? "") })
  }
  return out
}
