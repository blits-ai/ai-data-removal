/**
 * Sending the request mails, paced and resumable.
 *
 * PACING. One mail at a time, with a random wait between two mails (30 to 60
 * seconds by default) and a maximum per 24 hours (100 by default), counted
 * from the log, so a mailbox provider does not see a burst.
 *
 * RESUME. Every mail that goes out is appended to sent.jsonl right away, with
 * the time and the Message-ID. A second run skips every provider that already
 * has a "sent" line, so a run that stops (Ctrl+C, a rate limit, the daily
 * maximum) simply continues the next time.
 */

import { appendEntry, refusedSlugs, sentInLastDay, sentSlugs } from "../log.js"
import { toMessage } from "./build.js"
import { explainSmtpError } from "./smtp.js"

export const DEFAULT_PACING = Object.freeze({ minDelaySeconds: 30, maxDelaySeconds: 60, perDay: 100 })

/**
 * @typedef {Object} Pacing
 * @property {number} minDelaySeconds
 * @property {number} maxDelaySeconds
 * @property {number} perDay
 */

/**
 * @typedef {Object} SendDeps
 * @property {(ms: number) => Promise<void>} sleep
 * @property {() => Date} now
 * @property {() => number} random   0 to 1
 */

export const REAL_DEPS = Object.freeze({
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  now: () => new Date(),
  random: () => Math.random(),
})

/**
 * Check pacing values from flags. Throws with a plain message.
 * @param {Partial<Pacing>} raw
 * @returns {Pacing}
 */
export function parsePacing(raw) {
  const p = { ...DEFAULT_PACING, ...Object.fromEntries(Object.entries(raw).filter(([, v]) => v !== undefined)) }
  for (const key of ["minDelaySeconds", "maxDelaySeconds", "perDay"]) {
    const v = Number(p[key])
    if (!Number.isFinite(v) || v < 0) throw new Error(`${key} must be a number of 0 or more`)
    p[key] = v
  }
  if (p.maxDelaySeconds < p.minDelaySeconds) p.maxDelaySeconds = p.minDelaySeconds
  if (p.perDay < 1) throw new Error("The daily maximum must be at least 1")
  return p
}

/** The wait before the next mail, in milliseconds. */
export function nextDelayMs(pacing, random) {
  const seconds = pacing.minDelaySeconds + random() * (pacing.maxDelaySeconds - pacing.minDelaySeconds)
  return Math.round(seconds * 1000)
}

/**
 * Which mails still have to go out.
 * @param {import("./build.js").RequestMail[]} mails
 * @param {Array<Record<string, any>>} entries the log so far
 * @param {{ retryRefused?: boolean }} [options]
 */
export function mailsToSend(mails, entries, options = {}) {
  const sent = sentSlugs(entries)
  const refused = options.retryRefused ? new Set() : refusedSlugs(entries)
  return {
    todo: mails.filter((m) => !sent.has(m.slug) && !refused.has(m.slug)),
    alreadySent: mails.filter((m) => sent.has(m.slug)).length,
    refused: mails.filter((m) => !sent.has(m.slug) && refused.has(m.slug)).length,
  }
}

/**
 * Send the mails one by one.
 * @param {Object} options
 * @param {import("./build.js").RequestMail[]} options.mails   only the mails still to send
 * @param {{ sendMail: (message: any) => Promise<any> }} options.transport
 * @param {string} options.logFile
 * @param {Array<Record<string, any>>} options.entries        the log so far, for the daily count
 * @param {Pacing} options.pacing
 * @param {string} [options.presetKey]
 * @param {Partial<SendDeps>} [options.deps]
 * @param {(event: Record<string, any>) => void} [options.onEvent]
 * @returns {Promise<{ sent: number, refused: number, stoppedBy: null | "daily_limit" | import("./smtp.js").SmtpProblem }>}
 */
export async function sendPaced(options) {
  const deps = { ...REAL_DEPS, ...(options.deps ?? {}) }
  const onEvent = options.onEvent ?? (() => {})
  const { pacing } = options
  let dayCount = sentInLastDay(options.entries, deps.now())
  let lastSentAt = lastSentTime(options.entries)
  let sent = 0
  let refused = 0

  for (const [index, mail] of options.mails.entries()) {
    if (dayCount >= pacing.perDay) {
      onEvent({ type: "daily_limit", left: options.mails.length - index })
      return { sent, refused, stoppedBy: "daily_limit" }
    }
    if (lastSentAt !== null) {
      const sinceLast = deps.now().getTime() - lastSentAt
      const wait = Math.max(0, nextDelayMs(pacing, deps.random) - Math.max(0, sinceLast))
      if (wait > 0) {
        onEvent({ type: "wait", ms: wait, next: mail.providerName })
        await deps.sleep(wait)
      }
    }
    try {
      const info = await options.transport.sendMail(toMessage(mail))
      const at = deps.now()
      appendEntry(options.logFile, {
        status: "sent",
        slug: mail.slug,
        provider: mail.providerName,
        to: mail.to,
        from: mail.from.address,
        subject: mail.subject,
        textKind: mail.textKind,
        textVersion: mail.textVersion,
        messageId: info?.messageId ?? null,
        at: at.toISOString(),
      })
      lastSentAt = at.getTime()
      dayCount++
      sent++
      onEvent({ type: "sent", mail, index, total: options.mails.length, messageId: info?.messageId ?? null })
    } catch (err) {
      const problem = explainSmtpError(err, options.presetKey)
      if (problem.kind === "recipient_refused") {
        appendEntry(options.logFile, {
          status: "refused",
          slug: mail.slug,
          provider: mail.providerName,
          to: mail.to,
          error: String(err?.response ?? err?.message ?? err).slice(0, 300),
          at: deps.now().toISOString(),
        })
        refused++
        onEvent({ type: "refused", mail, problem })
        continue
      }
      onEvent({ type: "stopped", mail, problem })
      return { sent, refused, stoppedBy: problem }
    }
  }
  return { sent, refused, stoppedBy: null }
}

function lastSentTime(entries) {
  let last = null
  for (const e of entries) {
    if (e.status !== "sent") continue
    const t = Date.parse(e.at)
    if (Number.isFinite(t) && (last === null || t > last)) last = t
  }
  return last
}

/**
 * Send one mail to the person's own address, to check the mailbox settings
 * and see what a provider receives. Logged as a test, never counted as a
 * request.
 * @param {Object} options
 * @param {import("./build.js").RequestMail} options.sample
 * @param {string} options.ownAddress
 * @param {{ sendMail: (message: any) => Promise<any> }} options.transport
 * @param {string} options.logFile
 * @param {() => Date} [options.now]
 */
export async function sendTestMail(options) {
  const mail = {
    ...options.sample,
    to: options.ownAddress,
    subject: `Test of AI Data Removal: ${options.sample.subject}`,
    text: `This is a test. ${options.sample.providerName} would receive the text below at ${options.sample.to}.\n\n${options.sample.text}`,
  }
  const info = await options.transport.sendMail(toMessage(mail))
  appendEntry(options.logFile, {
    status: "sent",
    test: true,
    slug: "test",
    to: options.ownAddress,
    from: mail.from.address,
    subject: mail.subject,
    messageId: info?.messageId ?? null,
    at: (options.now ?? (() => new Date()))().toISOString(),
  })
  return info
}
