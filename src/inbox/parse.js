/**
 * Reading one mail: the parts the next steps need from a raw RFC 822 message,
 * in one flat shape. Bounces from the common mail servers are recognised
 * here, so the rest of the tool only has to look at `isBounce`. Pure: no
 * network and no files.
 */

import { simpleParser } from "mailparser"

/** The longest `text` returned, in characters. */
export const MAX_TEXT_LENGTH = 20_000

/** The most links returned for one mail. */
export const MAX_LINKS = 200

/** The longest bounce reason returned, in characters. */
export const MAX_REASON_LENGTH = 300

const PARSER_OPTIONS = Object.freeze({
  // The delivery report and the returned original stay separate parts instead
  // of being mixed into the text, so each can be read on its own.
  keepDeliveryStatus: true,
  ignoreEmbedded: true,
  // htmlToText below turns HTML into text without image addresses such as
  // tracking pixels; the parser's own conversion keeps those.
  skipHtmlToText: true,
  skipTextToHtml: true,
  skipTextLinks: true,
  // Nothing here needs inline images or attachment checksums.
  skipImageLinks: true,
  keepCidLinks: true,
  checksumAlgo: false,
})

/**
 * @typedef {Object} ParsedMessage
 * @property {string | null} messageId        without angle brackets
 * @property {string | null} inReplyTo        without angle brackets
 * @property {string[]} references            without angle brackets, in header order
 * @property {{ name: string, address: string }} from  the address in lower case, "" when missing
 * @property {string[]} to                    lower case addresses
 * @property {string} subject
 * @property {string | null} date             ISO 8601, null when the mail has no Date header
 * @property {string} text                    the plain text, or the HTML as text when there is no plain text; at most MAX_TEXT_LENGTH characters
 * @property {Array<{ url: string, text: string }>} links  http and https links, each once, at most MAX_LINKS
 * @property {boolean} isBounce               a mail could not be delivered for good (a delay notice is not a bounce)
 * @property {string[]} failedRecipients      lower case addresses that could not be delivered
 * @property {string | null} bounceReason     what the receiving server said, at most MAX_REASON_LENGTH characters
 * @property {string | null} bouncedMessageId the Message-ID of the original mail in a delivery report; also set on a delay notice, so it can be matched too
 * @property {boolean} autoSubmitted          sent by a machine: an auto reply, a ticket receipt, a bounce, a bulk mail
 */

/**
 * Parse one raw message into the shape the inbox steps work with.
 * @param {Buffer | string} raw one RFC 822 message
 * @returns {Promise<ParsedMessage>}
 */
export async function parseRawMessage(raw) {
  if (typeof raw !== "string" && !Buffer.isBuffer(raw)) throw new TypeError("parseRawMessage needs the raw message as a Buffer or a string")
  const mail = await simpleParser(raw, PARSER_OPTIONS)
  const headers = mail.headers ?? new Map()
  const header = (name) => headerText(headers.get(name))

  const html = typeof mail.html === "string" ? mail.html : ""
  const plain = normaliseNewlines(mail.text ?? "").trim()
  // The links are read from the whole text, so a confirmation link at the end
  // of a long mail is not lost when the text is cut.
  const text = plain || (html ? htmlToText(html) : "")
  const from = firstAddress(mail.from)

  return {
    messageId: stripAngle(mail.messageId),
    inReplyTo: stripAngle(mail.inReplyTo),
    references: messageIds(mail.references),
    from,
    to: addressList(mail.to),
    subject: typeof mail.subject === "string" ? mail.subject : "",
    date: dateFromHeaderLines(mail.headerLines),
    text: text.slice(0, MAX_TEXT_LENGTH),
    links: uniqueLinks([...htmlLinks(html), ...textLinks(text)]),
    ...readDeliveryReport({ headers, attachments: mail.attachments ?? [], subject: mail.subject ?? "", from, text }),
    autoSubmitted: autoSubmittedFrom(header),
  }
}

/**
 * A Message-ID without its angle brackets: "<abc@example.com>" gives
 * "abc@example.com". The case is kept. Only the first id counts when there are
 * more. Null when there is none.
 * @param {unknown} value
 * @returns {string | null}
 */
export function stripAngle(value) {
  const first = Array.isArray(value) ? value[0] : value
  if (typeof first !== "string") return null
  const t = first.trim()
  const inBrackets = t.match(/<([^<>]*)>/)
  const id = (inBrackets ? inBrackets[1] : t.split(/\s+/)[0]).replace(/\s+/g, "")
  return id || null
}

/**
 * Every Message-ID in a References or In-Reply-To value, without angle
 * brackets, each once, in order.
 * @param {unknown} value a header string, or a list of them
 * @returns {string[]}
 */
export function messageIds(value) {
  const joined = (Array.isArray(value) ? value : [value]).filter((v) => typeof v === "string").join(" ")
  const inBrackets = [...joined.matchAll(/<([^<>]+)>/g)].map((m) => m[1].replace(/\s+/g, ""))
  const ids = inBrackets.length ? inBrackets : joined.split(/[\s,]+/)
  return unique(ids.filter(Boolean))
}

/**
 * Header fields from a block of header lines, up to the first empty line.
 * Folded lines are joined. Names are lower case; a name that appears more
 * than once keeps every value in order.
 * @param {string | Buffer} text
 * @returns {Map<string, string[]>}
 */
export function parseHeaderBlock(text) {
  const fields = new Map()
  let last = null
  for (const line of String(text ?? "").split(/\r?\n/)) {
    if (!line.trim()) break
    if (/^[ \t]/.test(line)) {
      if (last) last.value = `${last.value} ${line.trim()}`.trim()
      continue
    }
    const colon = line.indexOf(":")
    const name = colon > 0 ? line.slice(0, colon).trim().toLowerCase() : ""
    // A line that is not a header field (no name, or a name with spaces) is
    // skipped, and so are lines folded under it.
    if (!name || !/^[\x21-\x39\x3b-\x7e]+$/.test(name)) {
      last = null
      continue
    }
    last = { value: line.slice(colon + 1).trim() }
    if (!fields.has(name)) fields.set(name, [])
    fields.get(name).push(last)
  }
  return new Map([...fields].map(([name, values]) => [name, values.map((v) => v.value)]))
}

/**
 * Whether the headers say a machine sent the mail: Auto-Submitted other than
 * "no", X-Autoreply, X-Autorespond, or Precedence auto_reply, bulk or junk.
 * @param {(name: string) => string | undefined} get the value of a header by its lower case name
 * @returns {boolean}
 */
export function autoSubmittedFrom(get) {
  const value = (name) => String(get(name) ?? "").trim().toLowerCase()
  const autoSubmitted = value("auto-submitted").split(";")[0].trim()
  if (autoSubmitted && autoSubmitted !== "no") return true
  for (const name of ["x-autoreply", "x-autorespond"]) {
    const v = value(name)
    if (v && !["no", "false", "0"].includes(v)) return true
  }
  return ["auto_reply", "bulk", "junk"].includes(value("precedence"))
}

/**
 * The fields of a message/delivery-status part (RFC 3464): one block for the
 * whole report, then one block per recipient.
 * @param {string} text
 * @returns {{ originalMessageId: string | null, recipients: Array<{ address: string, action: string, status: string, diagnostic: string, failed: boolean, delayed: boolean }> }}
 */
export function parseDeliveryStatus(text) {
  const blocks = normaliseNewlines(String(text ?? ""))
    .split(/\n[ \t]*\n/)
    .map((block) => parseHeaderBlock(block))
    .filter((fields) => fields.size)
  const first = (fields, name) => fields.get(name)?.[0] ?? ""
  let originalMessageId = null
  const recipients = []
  for (const fields of blocks) {
    originalMessageId ??= stripAngle(first(fields, "x-original-message-id"))
    if (!fields.has("final-recipient") && !fields.has("original-recipient") && !fields.has("action")) continue
    const action = first(fields, "action").toLowerCase().split(/\s/)[0] ?? ""
    const status = first(fields, "status").match(/\b[245]\.\d{1,3}\.\d{1,3}\b/)?.[0] ?? ""
    recipients.push({
      address: normaliseAddress(withoutType(first(fields, "final-recipient")) || withoutType(first(fields, "original-recipient"))),
      action,
      status,
      diagnostic: collapse(withoutType(first(fields, "diagnostic-code"))),
      failed: action === "failed" || (!action && status.startsWith("5.")),
      delayed: action === "delayed" || (!action && status.startsWith("4.")),
    })
  }
  return { originalMessageId, recipients }
}

/**
 * HTML as readable plain text: no scripts, styles or images, a line break for
 * every block, entities decoded, white space tidied.
 * @param {string} html
 * @returns {string}
 */
export function htmlToText(html) {
  const text = withoutHiddenParts(html)
    // In HTML a line break in the source is just a space.
    .replace(/\s+/g, " ")
    .replace(/<br\b[^>]*>/gi, "\n")
    .replace(BLOCK_TAG, "\n")
    .replace(/<\/t[dh]\s*>/gi, " ")
    .replace(/<[^>]*>/g, "")
  return decodeEntities(text)
    .replace(/\u00a0/g, " ")
    .split("\n")
    .map((line) => line.replace(/[ \t\f\v\r]+/g, " ").trim())
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim()
}

/**
 * Decode HTML character references: named ones (the common set) and numeric
 * ones. A reference without its closing semicolon is left alone, so a bare
 * "&copy=1" in a link stays as it is.
 * @param {string} text
 * @returns {string}
 */
export function decodeEntities(text) {
  return String(text ?? "").replace(/&(#[xX][0-9a-fA-F]+|#[0-9]+|[a-zA-Z][a-zA-Z0-9]*);/g, (whole, ref) => {
    if (ref[0] !== "#") return ENTITIES.get(ref) ?? whole
    const code = ref[1] === "x" || ref[1] === "X" ? Number.parseInt(ref.slice(2), 16) : Number.parseInt(ref.slice(1), 10)
    return Number.isInteger(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole
  })
}

/**
 * Every http and https link in an HTML text, with the text it shows (or the
 * alt text of an image link), in document order.
 * @param {string} html
 * @returns {Array<{ url: string, text: string }>}
 */
export function htmlLinks(html) {
  const out = []
  for (const m of withoutHiddenParts(html).matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a\s*>/gi)) {
    const url = cleanUrl(decodeEntities(attribute(m[1], "href") ?? ""))
    if (!url) continue
    const shown = htmlToText(m[2]).replace(/\s+/g, " ").trim()
    const alt = decodeEntities(attribute(m[2].match(/<img\b[^>]*>/i)?.[0] ?? "", "alt") ?? "").trim()
    out.push({ url, text: shown || alt })
  }
  return out
}

/**
 * Every bare http and https address in a plain text. A full stop, comma or
 * closing bracket right after an address is not part of it.
 * @param {string} text
 * @returns {Array<{ url: string, text: string }>}
 */
export function textLinks(text) {
  const out = []
  for (const m of String(text ?? "").matchAll(/\bhttps?:\/\/[^\s<>"'`{}|\\^[\]]+/gi)) {
    const url = cleanUrl(trimUrlEnd(m[0]))
    if (url) out.push({ url, text: "" })
  }
  return out
}

// What a delivery report needs from the parsed mail.
function readDeliveryReport({ headers, attachments, subject, from, text }) {
  const statusPart = attachments.find((a) => /^message\/(global-)?delivery-status$/i.test(a.contentType ?? ""))
  const dsn = statusPart ? parseDeliveryStatus(statusPart.content.toString("utf8")) : { originalMessageId: null, recipients: [] }
  const failedHeader = addressesIn(allHeaderText(headers.get("x-failed-recipients")))
  const contentType = headers.get("content-type")
  const isReportType =
    String(contentType?.value ?? "").toLowerCase() === "multipart/report" && /delivery-status/i.test(String(contentType?.params?.["report-type"] ?? ""))
  const fromDaemon = isDaemonSender(from)
  if (!dsn.recipients.length && !failedHeader.length && !fromDaemon && !isReportType) {
    return { isBounce: false, failedRecipients: [], bounceReason: null, bouncedMessageId: null }
  }

  // The report itself decides when it lists recipients: a delay or a
  // successful delivery is not a bounce, whatever the subject says.
  let isBounce
  if (dsn.recipients.length) isBounce = dsn.recipients.some((r) => r.failed)
  else if (failedHeader.length) isBounce = true
  else isBounce = (fromDaemon || isReportType) && FAILURE_SUBJECT.test(subject) && !DELAY_SUBJECT.test(subject)

  const original = originalHeaders(attachments, text)
  const bouncedMessageId = stripAngle(original?.get("message-id")?.[0]) ?? dsn.originalMessageId
  if (!isBounce) return { isBounce: false, failedRecipients: [], bounceReason: null, bouncedMessageId }

  const failedInReport = dsn.recipients.filter((r) => r.failed)
  let failedRecipients = unique([...failedInReport.map((r) => r.address), ...failedHeader].filter(isAddressLike))
  if (!failedRecipients.length) failedRecipients = recipientsFromText(text)
  // Last resort: the tool sends one recipient per mail, so the To of the
  // returned original is the address that failed.
  if (!failedRecipients.length && original) failedRecipients = addressesIn((original.get("to") ?? []).join(","))
  const reason = failedInReport.map((r) => r.diagnostic || r.status).find(Boolean) || reasonFromText(text)
  return {
    isBounce: true,
    failedRecipients,
    bounceReason: reason ? collapse(reason).slice(0, MAX_REASON_LENGTH) : null,
    bouncedMessageId,
  }
}

const FAILURE_SUBJECT =
  /undeliver|delivery status notification \(failure\)|mail delivery failed|returned mail|failure notice|delivery fail|could not be delivered|not delivered|non.?delivery|address not found|returned to sender/i

const DELAY_SUBJECT = /delay|warning:|still being retried|not yet delivered|will retry/i

// Mail servers send bounces from these mailboxes. Exchange uses a fixed
// system mailbox named MicrosoftExchange followed by 32 hex digits.
function isDaemonSender(from) {
  const local = from.address.split("@")[0] ?? ""
  return /^(mailer-?daemon|mail-?daemon|postmaster|microsoftexchange[0-9a-f]{32})$/i.test(local) || /^mail delivery (system|subsystem)$/i.test(from.name)
}

// Where the returned original starts in the text of servers that do not
// attach it as a separate part.
const INLINE_ORIGINAL =
  /^(?:-+ ?This is a copy of the message, including all the headers\.? ?-+|-+ ?Below this line is a copy of the message\.?|Original message headers:|-+ ?(?:Original|Returned|Undelivered) message ?-+)[ \t]*$/im

// The headers of the returned original: an attached message/rfc822 or
// text/rfc822-headers part, or the copy in the text after a marker line.
function originalHeaders(attachments, text) {
  const part = attachments.find((a) => /^(message\/(rfc822|global|global-headers)|text\/rfc822-headers)$/i.test(a.contentType ?? ""))
  if (part) return parseHeaderBlock(part.content.toString("utf8"))
  const marker = text.match(INLINE_ORIGINAL)
  if (!marker) return null
  const rest = text.slice(marker.index + marker[0].length).replace(/^(?:[ \t]*\r?\n)+/, "")
  const fields = parseHeaderBlock(rest)
  return fields.size ? fields : null
}

// Failed addresses written in the text, for a bounce without a report part.
function recipientsFromText(text) {
  const found = []
  // Postfix and qmail: "<address>:" at the start of a line.
  for (const m of text.matchAll(/^<([^<>\s@]+@[^<>\s]+)>:/gm)) found.push(m[1])
  // Gmail and Microsoft: "wasn't delivered to address", "Your message to address couldn't be delivered".
  for (const m of text.matchAll(/\b(?:wasn't|was not|couldn't be|could not be) delivered to:?\s+<?([^\s<>@]+@[^\s<>]+?)>?(?=[\s.,;:]|$)/gi)) found.push(m[1])
  for (const m of text.matchAll(/\byour message to:?\s+<?([^\s<>@]+@[^\s<>]+?)>?\s+(?:couldn't|could not|can't|cannot|wasn't|was not)\b/gi)) found.push(m[1])
  return unique(found.map(normaliseAddress).filter(isAddressLike))
}

// What the receiving server said, from the text of a bounce.
function reasonFromText(text) {
  const patterns = [
    // Microsoft: Remote server returned '550 5.1.10 ...'
    /Remote server returned '([^']+)'/i,
    // Postfix and qmail: the lines after "<address>:".
    /^<[^<>\s]+@[^<>\s]+>:[ \t]*\r?\n?((?:[ \t]*\S.*(?:\r?\n|$))+)/m,
    // Exim: the indented lines under the failed address.
    /following address(?:\(es\)|es)? failed:[ \t]*(?:\r?\n[ \t]*)+\S+@\S+[ \t]*\r?\n((?:[ \t]+\S.*(?:\r?\n|$))+)/i,
    // Gmail: The response was: ...
    /The response (?:was|from the remote server was):[ \t]*(?:\r?\n[ \t]*)*(\S.*)/i,
  ]
  for (const re of patterns) {
    const found = text.match(re)?.[1]
    if (found?.trim()) return collapse(found)
  }
  // Any line with an extended status code such as 5.1.1.
  const line = text.split(/\r?\n/).find((l) => /\b[45]\.\d{1,3}\.\d{1,3}\b/.test(l))
  return line ? collapse(line) : null
}

const BLOCK_TAG = new RegExp(
  "<\\/?(?:address|article|aside|blockquote|dd|div|dl|dt|fieldset|figcaption|figure|footer|form|h[1-6]|header|hr|li|main|nav|ol|p|pre|section|table|tbody|tfoot|thead|tr|ul)\\b[^>]*>",
  "gi",
)

// Comments and the parts of a page that are never shown.
function withoutHiddenParts(html) {
  return String(html ?? "")
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<(head|script|style|noscript|template|title)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, " ")
}

function attribute(attributes, name) {
  const m = String(attributes).match(new RegExp(`(?:^|[\\s"'/])${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'>]+))`, "i"))
  return m ? (m[1] ?? m[2] ?? m[3]) : null
}

// An http or https address as written, or null. Tabs and line breaks inside
// it are dropped, as browsers do.
function cleanUrl(raw) {
  const url = String(raw ?? "").replace(/[\t\r\n]/g, "").trim()
  if (!/^https?:\/\/[^/\s]/i.test(url)) return null
  try {
    const parsed = new URL(url)
    return parsed.protocol === "http:" || parsed.protocol === "https:" ? url : null
  } catch {
    return null
  }
}

function trimUrlEnd(url) {
  let u = url
  for (;;) {
    if (/[.,;:!?'"*]$/.test(u)) u = u.slice(0, -1)
    else if (u.endsWith(")") && count(u, "(") < count(u, ")")) u = u.slice(0, -1)
    else return u
  }
}

function count(text, char) {
  return text.split(char).length - 1
}

function uniqueLinks(links) {
  const byUrl = new Map()
  for (const link of links) {
    const known = byUrl.get(link.url)
    if (!known) {
      if (byUrl.size < MAX_LINKS) byUrl.set(link.url, { url: link.url, text: link.text })
    } else if (!known.text && link.text) known.text = link.text
  }
  return [...byUrl.values()]
}

// The entries of an address header, group members included.
function addressEntries(value) {
  const entries = []
  for (const header of Array.isArray(value) ? value : [value]) {
    for (const entry of header?.value ?? []) {
      if (Array.isArray(entry.group)) entries.push(...entry.group)
      else entries.push(entry)
    }
  }
  return entries
}

function firstAddress(value) {
  const entries = addressEntries(value)
  const entry = entries.find((e) => e.address) ?? entries[0]
  return { name: String(entry?.name ?? "").trim(), address: normaliseAddress(entry?.address) }
}

function addressList(value) {
  return unique(addressEntries(value).map((e) => normaliseAddress(e.address)).filter(Boolean))
}

// Addresses in a free text header value such as X-Failed-Recipients.
function addressesIn(text) {
  return unique((String(text ?? "").match(/[^\s<>,;:"'()[\]]+@[^\s<>,;:"'()[\]]+/g) ?? []).map(normaliseAddress).filter(isAddressLike))
}

function normaliseAddress(value) {
  return String(value ?? "")
    .trim()
    .replace(/^<|>$/g, "")
    .trim()
    .toLowerCase()
}

function isAddressLike(value) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)
}

// "rfc822; someone@example.com" gives "someone@example.com", "smtp; 550 ..." gives "550 ...".
function withoutType(value) {
  return String(value ?? "")
    .replace(/^[a-z0-9-]+\s*;\s*/i, "")
    .trim()
}

function headerText(value) {
  const first = Array.isArray(value) ? value[0] : value
  if (typeof first === "string") return first
  if (first instanceof Date) return first.toISOString()
  if (first && typeof first === "object" && typeof first.value === "string") return first.value
  return undefined
}

function allHeaderText(value) {
  return (Array.isArray(value) ? value : [value]).map((v) => headerText(v) ?? "").join(",")
}

// The Date header as ISO 8601. Read from the raw line because the parser puts
// in the current time when it cannot read a date, and a made up date would
// put the mail in the wrong place when mails are sorted.
function dateFromHeaderLines(lines) {
  const line = (lines ?? []).find((l) => l.key === "date")?.line
  if (!line) return null
  const date = new Date(
    line
      .replace(/^[^:]*:/, "")
      .replace(/\r?\n[ \t]+/g, " ")
      .trim(),
  )
  return Number.isNaN(date.getTime()) ? null : date.toISOString()
}

function collapse(text) {
  return String(text ?? "")
    .replace(/\s+/g, " ")
    .trim()
}

function normaliseNewlines(text) {
  return String(text).replace(/\r\n?/g, "\n")
}

function unique(values) {
  return [...new Set(values)]
}

// The HTML 4 Latin-1 entities, in code point order from 160 (nbsp) to 255 (yuml).
const LATIN1_NAMES = (
  "nbsp iexcl cent pound curren yen brvbar sect uml copy ordf laquo not shy reg macr deg plusmn sup2 sup3 acute micro para middot " +
  "cedil sup1 ordm raquo frac14 frac12 frac34 iquest Agrave Aacute Acirc Atilde Auml Aring AElig Ccedil Egrave Eacute Ecirc Euml " +
  "Igrave Iacute Icirc Iuml ETH Ntilde Ograve Oacute Ocirc Otilde Ouml times Oslash Ugrave Uacute Ucirc Uuml Yacute THORN szlig " +
  "agrave aacute acirc atilde auml aring aelig ccedil egrave eacute ecirc euml igrave iacute icirc iuml eth ntilde ograve oacute " +
  "ocirc otilde ouml divide oslash ugrave uacute ucirc uuml yacute thorn yuml"
).split(" ")

const ENTITIES = new Map([
  ["amp", "&"],
  ["lt", "<"],
  ["gt", ">"],
  ["quot", '"'],
  ["apos", "'"],
  ["hellip", "\u2026"],
  ["ndash", "\u2013"],
  ["mdash", "\u2014"],
  ["lsquo", "\u2018"],
  ["rsquo", "\u2019"],
  ["sbquo", "\u201a"],
  ["ldquo", "\u201c"],
  ["rdquo", "\u201d"],
  ["bdquo", "\u201e"],
  ["bull", "\u2022"],
  ["euro", "\u20ac"],
  ["trade", "\u2122"],
  ["ensp", "\u2002"],
  ["emsp", "\u2003"],
  ["thinsp", "\u2009"],
  ["zwnj", "\u200c"],
  ["zwj", "\u200d"],
  ["lrm", "\u200e"],
  ["rlm", "\u200f"],
  ...LATIN1_NAMES.map((name, i) => [name, String.fromCharCode(160 + i)]),
])
