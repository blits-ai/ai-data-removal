/**
 * The profile: the details the requests are made from, kept in profile.json
 * in the local folder. It never holds a password or an API key: those are
 * asked for at the prompt or read from the environment, and kept in memory.
 */

import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs"
import { isCountryCode } from "./countries.js"

/**
 * @typedef {Object} MailSettings
 * @property {string} preset   a key of SMTP_PRESETS in ./mail/smtp.js
 * @property {string} host
 * @property {number} port
 * @property {boolean} secure  true for TLS from the start (port 465), false for STARTTLS
 * @property {string} user     the login name, usually the address
 * @property {string} from     the address the mails are sent from
 */

/**
 * @typedef {Object} Profile
 * @property {1} version
 * @property {string} firstName
 * @property {string} lastName
 * @property {string[]} emails            the addresses to remove, the first is used in forms
 * @property {string} countryCode         where the person lives
 * @property {string[]} workCountryCodes  where the person works, may be empty
 * @property {string | null} linkedinUrl
 * @property {string | null} company
 * @property {string | null} position     the person's position at that company; only sent to a provider that asks for it
 * @property {string | null} phone
 * @property {Record<string, boolean>} scopes  per provider slug: whether the narrow group it holds fits the person
 * @property {MailSettings | null} mail
 */

const EMAIL_RE = /^[^\s@<>(),;:"]+@[^\s@<>(),;:"]+\.[^\s@<>(),;:"]+$/

/** A light check of an email address: one @, a dot in the domain, no spaces. */
export function isEmail(value) {
  return EMAIL_RE.test(String(value ?? "").trim())
}

/** A LinkedIn profile link: https on linkedin.com. */
export function isLinkedinUrl(value) {
  try {
    const url = new URL(String(value ?? "").trim())
    const host = url.hostname.toLowerCase()
    return url.protocol === "https:" && (host === "linkedin.com" || host.endsWith(".linkedin.com"))
  } catch {
    return false
  }
}

/** A phone number as typed: digits with spaces, dots, brackets and one leading plus. */
export function isPhone(value) {
  const v = String(value ?? "").trim()
  return /^\+?[0-9 ().]{6,24}$/.test(v) && (v.match(/[0-9]/g) ?? []).length >= 6
}

function textOrNull(value) {
  const t = typeof value === "string" ? value.trim() : ""
  return t ? t : null
}

/**
 * Check and normalise a profile from anywhere (the setup questions, the file).
 * @returns {{ ok: true, profile: Profile } | { ok: false, errors: string[] }}
 */
export function parseProfile(raw) {
  const errors = []
  if (!raw || typeof raw !== "object") return { ok: false, errors: ["The profile is not an object"] }
  const firstName = textOrNull(raw.firstName)
  const lastName = textOrNull(raw.lastName)
  if (!firstName) errors.push("First name is missing")
  if (!lastName) errors.push("Last name is missing")

  const emails = []
  for (const e of Array.isArray(raw.emails) ? raw.emails : []) {
    const v = String(e ?? "").trim().toLowerCase()
    if (!v) continue
    if (!isEmail(v)) errors.push(`"${v}" is not an email address`)
    else if (!emails.includes(v)) emails.push(v)
  }
  if (emails.length === 0) errors.push("Give at least one email address to remove")

  const countryCode = String(raw.countryCode ?? "").trim().toUpperCase()
  if (!isCountryCode(countryCode)) errors.push("Country of residence is missing or unknown")

  const workCountryCodes = []
  for (const c of Array.isArray(raw.workCountryCodes) ? raw.workCountryCodes : []) {
    const code = String(c ?? "").trim().toUpperCase()
    if (!code) continue
    if (!isCountryCode(code)) errors.push(`"${code}" is not a country code`)
    else if (!workCountryCodes.includes(code)) workCountryCodes.push(code)
  }

  const linkedinUrl = textOrNull(raw.linkedinUrl)
  if (linkedinUrl && !isLinkedinUrl(linkedinUrl)) errors.push("The LinkedIn link must start with https:// and be on linkedin.com")
  const phone = textOrNull(raw.phone)
  if (phone && !isPhone(phone)) errors.push("The phone number holds characters a phone number does not have")
  const company = textOrNull(raw.company)
  const position = textOrNull(raw.position)
  if (position && position.length > 200) errors.push("The position is longer than 200 characters")

  const scopes = {}
  if (raw.scopes && typeof raw.scopes === "object" && !Array.isArray(raw.scopes)) {
    for (const [slug, answer] of Object.entries(raw.scopes)) {
      if (/^[a-z0-9]+(-[a-z0-9]+)*$/.test(slug) && typeof answer === "boolean") scopes[slug] = answer
    }
  }

  let mail = null
  if (raw.mail && typeof raw.mail === "object") {
    const m = raw.mail
    const port = Number(m.port)
    if (typeof m.host === "string" && m.host.trim() && Number.isInteger(port) && port > 0 && port < 65536 && isEmail(m.from)) {
      mail = {
        preset: String(m.preset ?? "custom"),
        host: m.host.trim(),
        port,
        secure: m.secure === true,
        user: String(m.user ?? m.from).trim(),
        from: String(m.from).trim().toLowerCase(),
      }
    }
  }

  if (errors.length > 0) return { ok: false, errors }
  return {
    ok: true,
    profile: { version: 1, firstName, lastName, emails, countryCode, workCountryCodes, linkedinUrl, company, position, phone, scopes, mail },
  }
}

/** "First Last". */
export function fullName(profile) {
  return `${profile.firstName} ${profile.lastName}`.trim()
}

/**
 * Read the profile, or null when there is none yet. A file that does not
 * parse is an error the person must see, not a silent fresh start.
 * @param {string} file
 * @returns {Profile | null}
 */
export function loadProfile(file) {
  if (!existsSync(file)) return null
  let raw
  try {
    raw = JSON.parse(readFileSync(file, "utf8"))
  } catch {
    throw new Error(`${file} is not valid JSON. Fix it, or delete it and run setup again.`)
  }
  const parsed = parseProfile(raw)
  if (!parsed.ok) throw new Error(`${file} has problems: ${parsed.errors.join("; ")}. Run setup again.`)
  return parsed.profile
}

/**
 * Write the profile, readable by this user only. Written to a temporary file
 * first, so a crash never leaves half a profile.
 * @param {string} file
 * @param {Profile} profile
 */
export function saveProfile(file, profile) {
  const tmp = `${file}.tmp`
  writeFileSync(tmp, `${JSON.stringify(profile, null, 2)}\n`, { encoding: "utf8", mode: 0o600 })
  renameSync(tmp, file)
}
