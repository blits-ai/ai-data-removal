/**
 * Which provider a mail in the inbox belongs to.
 *
 * Four ways, strongest first:
 *   reply   the mail answers one of the requests: its In-Reply-To or
 *           References names a Message-ID from sent.jsonl;
 *   bounce  a delivery failure for an address a request went to;
 *   sender  the mail comes from a provider's own domain, after a request went
 *           to that provider (a ticket system often answers in a new thread);
 *   name    the mail comes from a privacy service that works for the provider,
 *           and its sender name holds the provider's own domain, as in
 *           "Privacy Team at example.com"; or from a shared helpdesk under the
 *           provider's own name, as in support@examplehelp.zendesk.com; or
 *           from a privacy center platform that puts the provider's domain in
 *           front of its own address, as in
 *           example-com+1234@mail.us.transcend.io.
 *
 * The same rules decide, on the headers alone, which mails the tool reads at
 * all (isCandidate): everything else in the mailbox is never opened.
 */

import { isSharedHost } from "../forms/trust.js"

/** Mail domains that many people share: a mail from one of them says nothing about a provider. */
const PUBLIC_MAIL_DOMAINS = new Set(["gmail.com", "googlemail.com", "outlook.com", "hotmail.com", "live.com", "yahoo.com", "icloud.com", "me.com", "proton.me", "protonmail.com", "aol.com", "gmx.com", "gmx.net", "mail.com"])

/** Helpdesks that give each customer a name of its own in front of their domain. */
const HELPDESK_HOST_RE = /^([a-z0-9-]+)\.(zendesk|freshdesk|freshservice|helpscout|gorgias|kayako)\.(com|net)$/i

/**
 * Privacy center platforms that send for a provider from an address that
 * starts with the provider's domain, its dots written as dashes.
 */
const RELAY_HOST_RE = /^mail\.([a-z]+\.)?transcend\.io$/i

/** A shorter name is too easily the start of somebody else's. */
const MIN_HELPDESK_NAME = 6

const BOUNCE_SENDER_RE = /^(mailer-daemon|postmaster|mail-daemon|bounces?)(@|$|\+)/i

/** "<a@b>" to "a@b". */
export function bareId(id) {
  return String(id ?? "").trim().replace(/^<|>$/g, "")
}

function domainOf(address) {
  const at = String(address ?? "").lastIndexOf("@")
  return at < 0 ? "" : String(address).slice(at + 1).trim().toLowerCase()
}

/**
 * The domains mail from a provider can come from: the domain of its privacy
 * address and its trusted domains (not the shared form hosts, and not a
 * public mail service a small provider happens to use).
 * @param {import("../registry.js").Provider} provider
 * @returns {string[]}
 */
export function providerMailDomains(provider) {
  const out = new Set()
  const add = (d) => {
    const domain = String(d ?? "").trim().toLowerCase().replace(/^\*\./, "").replace(/^www\./, "")
    if (!domain || domain.includes("/") || isSharedHost(domain) || PUBLIC_MAIL_DOMAINS.has(domain)) return
    out.add(domain)
  }
  add(domainOf(provider.privacyEmail))
  for (const d of provider.trustedDomains ?? []) add(d)
  return [...out]
}

function domainMatches(host, domain) {
  return host === domain || host.endsWith(`.${domain}`)
}

/**
 * @typedef {Object} Match
 * @property {string} slug
 * @property {"reply" | "bounce" | "sender" | "name"} via
 */

/**
 * @param {Object} options
 * @param {Array<Record<string, any>>} options.sentEntries      sent.jsonl
 * @param {Array<Record<string, any>>} [options.formEntries]    forms.jsonl
 * @param {Array<Record<string, any>>} [options.replyEntries]   the replies the tool sent itself (inbox.jsonl lines with a messageId)
 * @param {import("../registry.js").Provider[]} options.providers
 */
export function buildMatcher(options) {
  const byMessageId = new Map()
  const byRecipient = new Map()
  /** The time the first request went to a provider, by mail or by form. */
  const contactedAt = new Map()
  const note = (slug, at) => {
    const t = Date.parse(at)
    if (!Number.isFinite(t)) return
    if (!contactedAt.has(slug) || t < contactedAt.get(slug)) contactedAt.set(slug, t)
  }
  for (const e of options.sentEntries) {
    if (e.test || typeof e.slug !== "string") continue
    if (e.status === "sent") {
      if (e.messageId) byMessageId.set(bareId(e.messageId), e.slug)
      if (e.to) byRecipient.set(String(e.to).toLowerCase(), e.slug)
      note(e.slug, e.at)
    }
  }
  for (const e of options.replyEntries ?? []) {
    if (typeof e.slug === "string" && e.sentMessageId) byMessageId.set(bareId(e.sentMessageId), e.slug)
  }
  for (const e of options.formEntries ?? []) {
    if (typeof e.slug === "string" && (e.outcome === "submitted" || e.outcome === "sent_unconfirmed")) note(e.slug, e.at)
  }

  /** Domain to the providers that were contacted and use it. */
  const byDomain = new Map()
  for (const provider of options.providers) {
    if (!contactedAt.has(provider.slug)) continue
    for (const domain of providerMailDomains(provider)) {
      if (!byDomain.has(domain)) byDomain.set(domain, [])
      byDomain.get(domain).push(provider.slug)
    }
  }

  function slugForSender(address, dateIso) {
    const host = domainOf(address)
    if (!host) return null
    const when = Date.parse(dateIso ?? "")
    let best = null
    for (const [domain, slugs] of byDomain) {
      if (!domainMatches(host, domain)) continue
      for (const slug of slugs) {
        // A mail from before the request cannot be an answer to it.
        if (Number.isFinite(when) && when < contactedAt.get(slug) - 60_000) continue
        if (best === null || contactedAt.get(slug) < contactedAt.get(best)) best = slug
      }
    }
    return best
  }

  /** "Privacy Team at example.com" <noreply@a-privacy-service.com>: the provider whose domain the sender name holds. */
  function slugForSenderName(from, dateIso) {
    if (PUBLIC_MAIL_DOMAINS.has(domainOf(from?.address))) return null
    const hosts = String(from?.name ?? "").toLowerCase().match(/[a-z0-9-]+(\.[a-z0-9-]+)+/g) ?? []
    for (const host of hosts) {
      const slug = slugForSender(`x@${host}`, dateIso)
      if (slug) return slug
    }
    return null
  }

  /** support@examplehelp.zendesk.com: the provider whose own domain name the helpdesk name starts with. */
  function slugForHelpdesk(address, dateIso) {
    const name = HELPDESK_HOST_RE.exec(domainOf(address))?.[1]?.toLowerCase()
    if (!name) return null
    for (const domain of byDomain.keys()) {
      const own = domain.split(".").at(-2) ?? ""
      if (own.length < MIN_HELPDESK_NAME || !name.startsWith(own)) continue
      const slug = slugForSender(`x@${domain}`, dateIso)
      if (slug) return slug
    }
    return null
  }

  /** example-com+1234@mail.us.transcend.io: the provider whose domain the address starts with. */
  function slugForRelay(address, dateIso) {
    if (!RELAY_HOST_RE.test(domainOf(address))) return null
    const local = String(address).slice(0, String(address).lastIndexOf("@")).split("+")[0].toLowerCase()
    if (!local) return null
    for (const domain of byDomain.keys()) {
      if (domain.replace(/\./g, "-") !== local) continue
      const slug = slugForSender(`x@${domain}`, dateIso)
      if (slug) return slug
    }
    return null
  }

  /** A mail sent for the provider by a service: by sender name, shared helpdesk or privacy center platform. */
  function slugForService(from, dateIso) {
    return slugForSenderName(from, dateIso) ?? slugForHelpdesk(from?.address, dateIso) ?? slugForRelay(from?.address, dateIso)
  }

  function slugForThread(message) {
    for (const id of [message.inReplyTo, ...(message.references ?? [])]) {
      const slug = byMessageId.get(bareId(id))
      if (slug) return slug
    }
    return null
  }

  return {
    /** The earliest request time, to know how far back to read. Null when nothing went out yet. */
    earliestContact() {
      let min = null
      for (const t of contactedAt.values()) if (min === null || t < min) min = t
      return min === null ? null : new Date(min)
    },

    /**
     * On the headers alone: is this a mail the tool should read in full?
     * @param {{ inReplyTo?: string | null, references?: string[], from?: { address: string }, date?: string | null, hasFailedRecipientsHeader?: boolean, contentType?: string | null, subject?: string }} header
     */
    isCandidate(header) {
      if (slugForThread(header)) return true
      const from = header.from?.address ?? ""
      if (header.hasFailedRecipientsHeader || BOUNCE_SENDER_RE.test(from) || /multipart\/report/i.test(header.contentType ?? "")) return true
      return slugForSender(from, header.date) !== null || slugForService(header.from, header.date) !== null
    },

    /**
     * @param {Record<string, any>} message a parsed message of ./parse.js
     * @returns {Match | null}
     */
    match(message) {
      if (message.isBounce) {
        const byId = byMessageId.get(bareId(message.bouncedMessageId))
        if (byId) return { slug: byId, via: "bounce" }
        for (const r of message.failedRecipients ?? []) {
          const slug = byRecipient.get(String(r).toLowerCase())
          if (slug) return { slug, via: "bounce" }
        }
        const thread = slugForThread(message)
        return thread ? { slug: thread, via: "bounce" } : null
      }
      const thread = slugForThread(message)
      if (thread) return { slug: thread, via: "reply" }
      const sender = slugForSender(message.from?.address, message.date)
      if (sender) return { slug: sender, via: "sender" }
      const named = slugForService(message.from, message.date)
      return named ? { slug: named, via: "name" } : null
    },
  }
}
