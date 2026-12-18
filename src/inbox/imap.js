/**
 * IMAP: reading the answers to the requests from the person's own mailbox,
 * with the same app password as for sending. Every folder is opened read only
 * (EXAMINE) and every fetch uses BODY.PEEK, so a mail the person has not read
 * stays unread. Nothing here sets or clears a flag, moves, deletes, appends or
 * sends anything. The password is passed in by the caller and kept in memory
 * only; nothing here writes or logs it.
 */

import { ImapFlow } from "imapflow"
import { SMTP_PRESETS } from "../mail/smtp.js"
import { autoSubmittedFrom, messageIds, parseHeaderBlock, parseRawMessage, stripAngle } from "./parse.js"

/**
 * @typedef {Object} ImapPreset
 * @property {string} host
 * @property {number} port
 * @property {boolean} secure  TLS from the start (993) instead of STARTTLS (143)
 * @property {string} [note]
 */

/** @type {Record<string, ImapPreset>} the same keys as SMTP_PRESETS */
export const IMAP_PRESETS = Object.freeze({
  gmail: {
    host: "imap.gmail.com",
    port: 993,
    secure: true,
    note: "Uses the same app password as sending.",
  },
  outlook: {
    host: "outlook.office365.com",
    port: 993,
    secure: true,
    note: "Microsoft has switched off password sign in for IMAP on many Outlook.com accounts, app passwords included. If reading fails, check the answers in Outlook itself.",
  },
  microsoft365: {
    host: "outlook.office365.com",
    port: 993,
    secure: true,
    note: "Microsoft 365 does not accept a password for IMAP, only Microsoft's own modern sign in, which this tool does not support. Check the answers in Outlook itself.",
  },
  yahoo: {
    host: "imap.mail.yahoo.com",
    port: 993,
    secure: true,
    note: "Uses the same app password as sending.",
  },
  icloud: {
    host: "imap.mail.me.com",
    port: 993,
    secure: true,
    note: "Uses the same app specific password as sending. The login is your iCloud Mail address.",
  },
  fastmail: {
    host: "imap.fastmail.com",
    port: 993,
    secure: true,
    note: "The app password must allow IMAP as well as SMTP.",
  },
  custom: {
    host: "",
    port: 993,
    secure: true,
  },
})

/**
 * @typedef {Object} ImapSettings
 * @property {string} host
 * @property {number} port
 * @property {boolean} secure  true for TLS from the start (port 993), false for STARTTLS
 * @property {string} user     the login name, the same as for sending
 */

/**
 * The IMAP server for the mailbox settings of a profile. A preset gives its
 * own server; for "custom" the SMTP host is reused with a leading "smtp."
 * turned into "imap.", on port 993. What the person gives explicitly wins. A
 * port given without `secure` means TLS from the start on 993 and STARTTLS on
 * any other port.
 * @param {import("../profile.js").MailSettings} mailSettings
 * @param {{ host?: string, port?: number | string, secure?: boolean }} [overrides]
 * @returns {ImapSettings}
 */
export function imapSettingsFor(mailSettings, overrides = {}) {
  const key = mailSettings?.preset
  const preset = key && key !== "custom" && Object.hasOwn(IMAP_PRESETS, key) ? IMAP_PRESETS[key] : null
  const base = preset
    ? { host: preset.host, port: preset.port, secure: preset.secure }
    : {
        host: String(mailSettings?.host ?? "")
          .trim()
          .replace(/^smtp\./i, "imap."),
        port: 993,
        secure: true,
      }
  const host = typeof overrides.host === "string" && overrides.host.trim() ? overrides.host.trim() : base.host
  const portGiven = overrides.port !== undefined && overrides.port !== null && String(overrides.port).trim() !== ""
  const port = portGiven ? Number(overrides.port) : base.port
  if (!Number.isInteger(port) || port < 1 || port > 65_535) throw new RangeError(`"${overrides.port}" is not a port number`)
  const secure = typeof overrides.secure === "boolean" ? overrides.secure : portGiven ? port === 993 : base.secure
  return { host, port, secure, user: String(mailSettings?.user ?? "").trim() }
}

/**
 * ImapFlow options for the settings and the password: logging off, so the
 * login never reaches a log, and TLS required before the login.
 * @param {ImapSettings} settings
 * @param {string} password
 * @param {Record<string, unknown>} [extra]
 */
export function imapClientOptions(settings, password, extra = {}) {
  return {
    host: settings.host,
    port: settings.port,
    secure: settings.secure,
    // Without TLS from the start the connection has to switch to TLS before
    // the login, so the password never crosses the network in the clear.
    ...(settings.secure ? {} : { doSTARTTLS: true }),
    auth: { user: settings.user, pass: password },
    logger: false,
    disableAutoIdle: true,
    connectionTimeout: 30_000,
    greetingTimeout: 30_000,
    socketTimeout: 120_000,
    ...extra,
  }
}

/**
 * A new ImapFlow client, not connected yet. The default `connect` seam of
 * fetchInbox.
 * @param {ImapSettings} settings
 * @param {string} password
 */
export function createImapClient(settings, password) {
  return new ImapFlow(imapClientOptions(settings, password))
}

/**
 * The header data of one mail, read without its body. fetchInbox hands this
 * to `isCandidate`.
 * @typedef {Object} InboxHeader
 * @property {string} mailbox    the folder path
 * @property {number} uid
 * @property {string | null} messageId   without angle brackets
 * @property {string | null} inReplyTo   without angle brackets
 * @property {string[]} references       without angle brackets
 * @property {{ name: string, address: string }} from  the address in lower case
 * @property {string[]} to               lower case addresses
 * @property {string} subject
 * @property {string | null} date        ISO 8601
 * @property {boolean} hasFailedRecipientsHeader  an X-Failed-Recipients header is present (a bounce)
 * @property {string} contentType        the Content-Type header in lower case, "" when missing
 * @property {boolean} autoSubmitted     Auto-Submitted, X-Autoreply, X-Autorespond or Precedence say a machine sent it
 */

/** @typedef {import("./parse.js").ParsedMessage & { mailbox: string, uid: number }} InboxMessage */

// The headers the first pass reads. Only these, never a body.
const HEADER_FIELDS = Object.freeze([
  "Message-ID",
  "In-Reply-To",
  "References",
  "From",
  "To",
  "Subject",
  "Date",
  "Auto-Submitted",
  "X-Autoreply",
  "X-Autorespond",
  "Precedence",
  "X-Failed-Recipients",
  "Content-Type",
])

// One mail larger than this is read only up to here: the text of an answer
// comes first, an attachment such as a data export is not needed.
const MAX_SOURCE_BYTES = 5 * 1024 * 1024
const DEFAULT_MAX_MESSAGES = 2000
const PROGRESS_EVERY = 50
const DAY_MS = 24 * 60 * 60 * 1000

/**
 * Read the mails in the inbox and the junk folder that arrived since a date.
 * Two passes, so the tool reads as little of the person's mail as it can:
 * first only the envelope and a few headers of every mail, then the full mail
 * only for those `isCandidate` picks. At most `maxMessages` mails are looked
 * at per folder, the newest ones when there are more. The connection is
 * always logged out and closed, also after an error. An error thrown from
 * here never holds the password.
 * @param {Object} options
 * @param {ImapSettings} options.settings
 * @param {string} options.password
 * @param {Date} options.since
 * @param {(header: InboxHeader) => boolean | Promise<boolean>} options.isCandidate
 * @param {(settings: ImapSettings, password: string) => any} [options.connect] makes the (not yet connected) client; the tests pass a fake
 * @param {number} [options.maxMessages]
 * @param {(progress: { mailbox: string, scanned: number, candidates: number }) => void} [options.onProgress]
 * @returns {Promise<InboxMessage[]>} oldest first
 */
export async function fetchInbox({ settings, password, since, isCandidate, connect = createImapClient, maxMessages = DEFAULT_MAX_MESSAGES, onProgress } = {}) {
  if (!(since instanceof Date) || Number.isNaN(since.getTime())) throw new TypeError("fetchInbox needs `since` as a valid Date")
  if (typeof isCandidate !== "function") throw new TypeError("fetchInbox needs an isCandidate function")
  const limit = Number.isInteger(maxMessages) && maxMessages > 0 ? maxMessages : DEFAULT_MAX_MESSAGES
  let client
  try {
    client = connect(settings, password)
    await client.connect()
    const found = []
    const folders = await foldersToRead(client)
    for (const [order, path] of folders.entries()) {
      for (const entry of await readFolder(client, path, { since, isCandidate, limit, onProgress })) found.push({ ...entry, order })
    }
    return found.sort(oldestFirst).map((entry) => entry.message)
  } catch (err) {
    throw withoutPassword(err, password)
  } finally {
    await logoutQuietly(client)
  }
}

/**
 * @typedef {Object} ImapProblem
 * @property {"auth" | "imap_off" | "connection" | "other"} kind
 * @property {string} message  what happened, in plain words
 * @property {string} advice   what to do
 */

/**
 * Explain an IMAP error in plain words.
 * @param {any} err an ImapFlow error
 * @param {string} [presetKey]
 * @returns {ImapProblem}
 */
export function explainImapError(err, presetKey) {
  const code = String(err?.code ?? "")
  const serverCode = String(err?.serverResponseCode ?? "").toUpperCase()
  const text = [err?.responseText, err?.response, err?.message, err?.reason].filter((v) => typeof v === "string").join(" ")
  const preset = presetKey ? SMTP_PRESETS[presetKey] : undefined
  const help = preset?.help ? ` See ${preset.help}` : ""
  const microsoft = presetKey === "outlook" || presetKey === "microsoft365"
  const authFailed =
    err?.authenticationFailed === true ||
    serverCode === "AUTHENTICATIONFAILED" ||
    /AUTHENTICATIONFAILED|authentication failed|invalid credentials|LOGIN failed|AUTHENTICATE failed|invalid login|login rejected/i.test(text)

  if (
    /not enabled for IMAP|IMAP (access )?(is )?(disabled|not enabled|turned off|switched off)|enable IMAP|BasicAuthBlocked|basic auth(entication)? is (disabled|blocked)/i.test(text) ||
    (authFailed && presetKey === "microsoft365")
  ) {
    return {
      kind: "imap_off",
      message: "Your mail provider does not let this tool read the mailbox over IMAP with a password.",
      advice: microsoft
        ? "Microsoft accepts only its own modern sign in for IMAP on most mailboxes, which this tool does not support. Read the answers in Outlook itself. Nothing in your mailbox was changed."
        : `Switch on IMAP access in the settings of your mailbox, then try again. Nothing in your mailbox was changed.${help}`,
    }
  }
  if (/Application-specific password required/i.test(text)) {
    return {
      kind: "auth",
      message: "Your mail provider wants an app password, not your normal password.",
      advice: `Turn on two step verification, make an app password and use that.${help}`,
    }
  }
  if (authFailed) {
    return {
      kind: "auth",
      message: "The mailbox refused the login: the user name or the app password is wrong.",
      advice:
        "Use the same login name and app password as for sending. Some providers make you allow IMAP for an app password separately." +
        (microsoft ? " Microsoft has also switched off password sign in for IMAP on many Outlook.com accounts." : "") +
        help,
    }
  }
  if (
    err?.tlsFailed === true ||
    /^(ECONNREFUSED|ENOTFOUND|ETIMEDOUT|ECONNRESET|EHOSTUNREACH|ENETUNREACH|EAI_AGAIN|EPIPE|CONNECT_TIMEOUT|GREETING_TIMEOUT|UPGRADE_TIMEOUT|ETIMEOUT|NoConnection|EConnectionClosed|ClosedAfterConnectTLS|ClosedAfterConnectText|ERR_SSL_.*|ERR_TLS_.*|CERT_.*|DEPTH_ZERO_SELF_SIGNED_CERT|SELF_SIGNED_CERT_IN_CHAIN|UNABLE_TO_VERIFY_LEAF_SIGNATURE)$/.test(code)
  ) {
    return {
      kind: "connection",
      message: "The tool could not reach the mail server over a secure connection.",
      advice: "Check the internet connection and the IMAP server and port. Most providers use port 993 with TLS. Some networks block port 993; try another network.",
    }
  }
  const answer = [err?.responseText, err?.response, err?.message].find((v) => typeof v === "string" && v.trim()) ?? String(err)
  return {
    kind: "other",
    message: `The mail server answered: ${answer.slice(0, 300)}`,
    advice: "Try again later. Nothing in your mailbox was changed.",
  }
}

// The inbox, and the junk folder when the server marks one with \Junk.
async function foldersToRead(client) {
  let list = []
  try {
    list = (await client.list()) ?? []
  } catch {
    // Without a folder list the inbox can still be read.
  }
  const usable = list.filter((folder) => !hasFlag(folder, "\\Noselect") && !hasFlag(folder, "\\NonExistent"))
  const inbox = usable.find((folder) => folder.specialUse === "\\Inbox" || String(folder.path).toUpperCase() === "INBOX")?.path ?? "INBOX"
  const junk = usable.find((folder) => folder.specialUse === "\\Junk")?.path
  return [...new Set([inbox, junk].filter(Boolean))]
}

function hasFlag(folder, flag) {
  return [...(folder?.flags ?? [])].some((f) => String(f).toLowerCase() === flag.toLowerCase())
}

// Both passes over one folder, under one read only lock. The mails are parsed
// after the lock is released.
async function readFolder(client, path, { since, isCandidate, limit, onProgress }) {
  let lock
  try {
    lock = await client.getMailboxLock(path, { readOnly: true, description: "ai-data-removal reads answers" })
  } catch (err) {
    if (err?.mailboxMissing) return []
    throw err
  }
  const candidates = []
  let scanned = 0
  try {
    const uids = (await searchSince(client, path, since)).slice(-limit)
    if (uids.length) {
      for await (const msg of client.fetch(uidRange(uids), headerQuery(), { uid: true })) {
        const receivedAt = timeOf(msg.internalDate)
        // The search works by day, so a mail from earlier that day is dropped here.
        if (receivedAt !== null && receivedAt < since.getTime()) continue
        scanned++
        const header = headerOf(path, msg)
        if (await isCandidate(header)) candidates.push({ header, receivedAt, source: null })
        if (scanned % PROGRESS_EVERY === 0) onProgress?.({ mailbox: path, scanned, candidates: candidates.length })
      }
    }
    onProgress?.({ mailbox: path, scanned, candidates: candidates.length })
    if (candidates.length) {
      const byUid = new Map(candidates.map((c) => [c.header.uid, c]))
      for await (const msg of client.fetch(uidRange([...byUid.keys()]), sourceQuery(), { uid: true })) {
        const candidate = byUid.get(msg.uid)
        if (candidate && msg.source) candidate.source = msg.source
      }
    }
  } finally {
    lock.release()
  }
  const out = []
  // A mail deleted between the two passes has no source and is left out.
  for (const c of candidates.filter((c) => c.source)) out.push({ message: await toMessage(c), receivedAt: c.receivedAt })
  return out
}

async function searchSince(client, path, since) {
  // IMAP compares by day, in the time zone of the server, so ask from a day
  // earlier and drop the mails that are too old once their arrival time is known.
  const uids = await client.search({ since: new Date(since.getTime() - DAY_MS) }, { uid: true })
  if (uids === false) throw new Error(`The mail server refused to search the folder ${path}.`)
  return Array.isArray(uids) ? [...uids].sort((a, b) => a - b) : []
}

function headerQuery() {
  return { uid: true, envelope: true, internalDate: true, headers: [...HEADER_FIELDS] }
}

function sourceQuery() {
  return { uid: true, source: { maxLength: MAX_SOURCE_BYTES } }
}

// "1:3,7,9:10": UIDs as a short IMAP sequence set.
function uidRange(uids) {
  const sorted = [...new Set(uids)].sort((a, b) => a - b)
  const parts = []
  for (let i = 0; i < sorted.length; i++) {
    const start = sorted[i]
    let end = start
    while (i + 1 < sorted.length && sorted[i + 1] === end + 1) end = sorted[++i]
    parts.push(start === end ? `${start}` : `${start}:${end}`)
  }
  return parts.join(",")
}

/**
 * @param {string} mailbox
 * @param {any} msg an ImapFlow fetch result with envelope and headers
 * @returns {InboxHeader}
 */
function headerOf(mailbox, msg) {
  const fields = parseHeaderBlock(msg.headers ? msg.headers.toString("utf8") : "")
  const field = (name) => fields.get(name)?.[0]
  const envelope = msg.envelope ?? {}
  const sender = envelope.from?.find((a) => a?.address) ?? envelope.from?.[0]
  return {
    mailbox,
    uid: msg.uid,
    messageId: stripAngle(envelope.messageId ?? field("message-id")),
    inReplyTo: stripAngle(envelope.inReplyTo ?? field("in-reply-to")),
    references: messageIds(fields.get("references") ?? []),
    from: { name: String(sender?.name ?? "").trim(), address: String(sender?.address ?? "").trim().toLowerCase() },
    to: [...new Set((envelope.to ?? []).map((a) => String(a?.address ?? "").trim().toLowerCase()).filter(Boolean))],
    subject: typeof envelope.subject === "string" ? envelope.subject : (field("subject") ?? ""),
    date: isoOrNull(envelope.date) ?? isoOrNull(field("date")),
    hasFailedRecipientsHeader: Boolean(field("x-failed-recipients")?.trim()),
    contentType: String(field("content-type") ?? "").toLowerCase(),
    autoSubmitted: autoSubmittedFrom(field),
  }
}

async function toMessage({ header, source }) {
  try {
    return { ...(await parseRawMessage(source)), mailbox: header.mailbox, uid: header.uid }
  } catch {
    // A mail the parser cannot read still counts: what the headers said is kept,
    // so it can be matched and shown.
    return {
      messageId: header.messageId,
      inReplyTo: header.inReplyTo,
      references: header.references,
      from: header.from,
      to: header.to,
      subject: header.subject,
      date: header.date,
      text: "",
      links: [],
      isBounce: false,
      failedRecipients: [],
      bounceReason: null,
      bouncedMessageId: null,
      autoSubmitted: header.autoSubmitted,
      mailbox: header.mailbox,
      uid: header.uid,
    }
  }
}

function oldestFirst(a, b) {
  const at = (entry) => entry.receivedAt ?? (entry.message.date ? Date.parse(entry.message.date) : 0)
  return at(a) - at(b) || a.order - b.order || a.message.uid - b.message.uid
}

function timeOf(value) {
  const time = value instanceof Date ? value.getTime() : typeof value === "string" ? Date.parse(value) : Number.NaN
  return Number.isNaN(time) ? null : time
}

function isoOrNull(value) {
  const time = timeOf(value)
  return time === null ? null : new Date(time).toISOString()
}

// Logging out closes the connection; when that fails (it never came up, or
// it broke) the socket is closed directly.
async function logoutQuietly(client) {
  if (!client) return
  try {
    await client.logout()
  } catch {
    try {
      client.close?.()
    } catch {
      // Nothing left to close.
    }
  }
}

// The same error with every copy of the password replaced, should a server
// ever echo it back.
function withoutPassword(err, password) {
  if (typeof password !== "string" || !password) return err
  const hide = (value) => value.split(password).join("[hidden]")
  if (!err || typeof err !== "object") return new Error(hide(String(err)))
  for (const key of ["message", "stack", "response", "responseText", "executedCommand", "reason"]) {
    try {
      const value = err[key]
      if (typeof value === "string" && value.includes(password)) err[key] = hide(value)
    } catch {
      // A property that cannot be read or written is left as it is.
    }
  }
  return err
}
