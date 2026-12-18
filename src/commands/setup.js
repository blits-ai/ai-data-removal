/**
 * `setup`: ask the details the requests are made from and save the profile.
 */

import { countryName, parseCountry } from "../countries.js"
import { ensureHome } from "../paths.js"
import { fullName, isEmail, isLinkedinUrl, isPhone, loadProfile, parseProfile, saveProfile } from "../profile.js"
import { parseList } from "./common.js"

async function askUntil(io, question, defaultValue, parse) {
  for (;;) {
    const answer = await io.ask(question, { defaultValue })
    const result = parse(answer)
    if (result.ok) return result.value
    io.say(`  ${result.error}`)
  }
}

const optional = (check, error) => (answer) => {
  const v = answer.trim()
  if (v === "" || v.toLowerCase() === "none") return { ok: true, value: null }
  return check(v) ? { ok: true, value: v } : { ok: false, error }
}

/**
 * @param {import("./common.js").CommandContext} ctx
 */
export async function setupCommand(ctx) {
  const { io, files } = ctx
  ensureHome(files.home)
  let existing = null
  try {
    existing = loadProfile(files.profile)
  } catch (err) {
    io.say(`Your saved profile could not be read (${err.message}). You start afresh.`)
  }

  io.say("Your details stay on this computer, in a file only you can read:")
  io.say(`  ${files.profile}`)
  io.say("The tool uses them to write the requests. It never saves a password or an API key.")
  if (existing) io.say("Press Enter to keep what is shown in brackets; type none to clear an optional answer.")
  io.say("")

  const firstName = await askUntil(io, "First name:", existing?.firstName, (a) =>
    a.trim() ? { ok: true, value: a.trim() } : { ok: false, error: "Please give your first name." },
  )
  const lastName = await askUntil(io, "Last name:", existing?.lastName, (a) =>
    a.trim() ? { ok: true, value: a.trim() } : { ok: false, error: "Please give your last name." },
  )
  const emails = await askUntil(io, "Email addresses to remove (separate them with commas):", existing?.emails.join(", "), (a) => {
    const list = parseList(a).map((e) => e.toLowerCase())
    const bad = list.filter((e) => !isEmail(e))
    if (list.length === 0) return { ok: false, error: "Give at least one email address." }
    if (bad.length > 0) return { ok: false, error: `Not an email address: ${bad.join(", ")}` }
    return { ok: true, value: [...new Set(list)] }
  })
  const countryCode = await askUntil(io, "Country where you live (name or two letter code, such as NL or United Kingdom):", existing?.countryCode, (a) => {
    const code = parseCountry(a)
    return code ? { ok: true, value: code } : { ok: false, error: "That country is not known. Try the two letter code, such as DE, GB or US." }
  })
  const workCountryCodes = await askUntil(
    io,
    "Countries where you work, if any other (separate with commas, Enter for none):",
    existing?.workCountryCodes.join(", ") || "",
    (a) => {
      if (a.trim().toLowerCase() === "none") return { ok: true, value: [] }
      const codes = []
      for (const part of parseList(a)) {
        const code = parseCountry(part)
        if (!code) return { ok: false, error: `"${part}" is not a known country.` }
        if (code !== countryCode && !codes.includes(code)) codes.push(code)
      }
      return { ok: true, value: codes }
    },
  )
  io.say("")
  io.say("Some forms ask for the next three. They are optional.")
  const linkedinUrl = await askUntil(
    io,
    "LinkedIn profile link:",
    existing?.linkedinUrl ?? "",
    optional(isLinkedinUrl, "Give the full link, starting with https://www.linkedin.com/in/"),
  )
  const company = await askUntil(io, "Company:", existing?.company ?? "", optional((v) => v.length <= 200, "Keep it under 200 characters."))
  const phone = await askUntil(io, "Phone number:", existing?.phone ?? "", optional(isPhone, "Use digits, spaces and a leading + only."))

  const parsed = parseProfile({ firstName, lastName, emails, countryCode, workCountryCodes, linkedinUrl, company, phone, mail: existing?.mail ?? null })
  if (!parsed.ok) throw new Error(parsed.errors.join("; "))
  saveProfile(files.profile, parsed.profile)
  const p = parsed.profile
  io.say("")
  io.say(`Saved. ${fullName(p)}, living in ${countryName(p.countryCode)}${p.workCountryCodes.length ? `, working in ${p.workCountryCodes.map(countryName).join(", ")}` : ""}.`)
  io.say(`Addresses to remove: ${p.emails.join(", ")}`)
  if (p.emails.length > 1) {
    io.say("Every request names all of these, but goes out from one mailbox. A few companies want a confirmation or a request from each address itself; the tool tells you which.")
  }
  io.say('Next: "ai-data-removal preview" shows what would be sent, without sending anything.')
  return p
}
