/**
 * `send`: one mail per provider that takes mail, from your own mailbox over
 * SMTP, paced and resumable (see ../mail/sender.js).
 *
 * Nothing goes out unless you confirm: without a yes (or --yes) this is a dry
 * run. The app password comes from AI_DATA_REMOVAL_SMTP_PASSWORD or a hidden
 * prompt and is held in memory only.
 *
 *   --preset gmail|outlook|microsoft365|yahoo|icloud|fastmail|custom
 *   --host, --port, --secure, --user, --from   your mailbox settings
 *   --min-delay, --max-delay (seconds), --per-day   the pacing
 *   --test-mail     send a test mail to yourself first
 *   --dry-run       show what would go out, send nothing
 *   --yes           send without the final question
 *   --only a,b      only these providers (slugs)
 *   --retry-refused try again the addresses a provider's server refused
 */

import { InputEndedError, cleanPastedSecret } from "../prompt.js"
import { closedSlugs } from "../inbox/engine.js"
import { appendEntry, readEntries, sentInLastDay } from "../log.js"
import { buildRequestMail } from "../mail/build.js"
import { mailsToSend, parsePacing, sendPaced, sendTestMail } from "../mail/sender.js"
import { SMTP_PRESETS, createTransport, explainSmtpError, guessPreset } from "../mail/smtp.js"
import { ensureHome } from "../paths.js"
import { isEmail, parseProfile, saveProfile } from "../profile.js"
import { UserError, plural, planFor, requireProfile } from "./common.js"

function numberFlag(value, name) {
  if (value === undefined) return undefined
  const n = Number(value)
  if (!Number.isFinite(n) || n < 0) throw new UserError(`--${name} takes a number of 0 or more`)
  return n
}

function describeSettings(s) {
  const preset = SMTP_PRESETS[s.preset]
  return `${s.from} through ${s.host}:${s.port} (${preset ? preset.label : "custom"}, login ${s.user})`
}

/**
 * The mailbox settings: from the flags, the profile or questions. Saved in
 * the profile without the password.
 * @param {import("./common.js").CommandContext} ctx
 * @param {import("../profile.js").Profile} profile
 * @returns {Promise<import("../profile.js").MailSettings>}
 */
export async function resolveMailSettings(ctx, profile) {
  const { io, flags } = ctx
  const fromFlags = flags.preset || flags.host || flags.from || flags.user || flags.port
  if (profile.mail && !fromFlags) {
    io.say(`Mailbox: ${describeSettings(profile.mail)}`)
    if (await io.confirm("Use this mailbox?", true)) return profile.mail
  }

  let from = flags.from ? String(flags.from).trim().toLowerCase() : null
  if (!from) {
    for (;;) {
      from = (await io.ask("Which address do you send from? (a mailbox you can log in to)", { defaultValue: profile.mail?.from ?? profile.emails[0] })).toLowerCase()
      if (isEmail(from)) break
      io.say("  That is not an email address.")
    }
  }
  if (!isEmail(from)) throw new UserError(`--from ${from} is not an email address`)

  let presetKey = flags.preset ? String(flags.preset).toLowerCase() : flags.host ? "custom" : null
  if (presetKey && !SMTP_PRESETS[presetKey]) throw new UserError(`Unknown preset ${presetKey}. Use one of ${Object.keys(SMTP_PRESETS).join(", ")}.`)
  if (!presetKey) {
    presetKey = await io.choose(
      "Which mail provider is that mailbox with?",
      Object.entries(SMTP_PRESETS).map(([key, p]) => ({ key, label: p.label })),
      guessPreset(from) ?? "custom",
    )
  }
  const preset = SMTP_PRESETS[presetKey]
  let host = flags.host ? String(flags.host) : preset.host
  let port = flags.port !== undefined ? Number(flags.port) : preset.port
  let secure = flags.secure === true ? true : flags.port !== undefined ? port === 465 : preset.secure
  if (!host) {
    host = await io.ask("SMTP server (such as smtp.example.com):")
    port = Number(await io.ask("Port (465 or 587):", { defaultValue: "587" }))
    secure = port === 465
  }
  if (!Number.isInteger(port) || port <= 0 || port > 65535) throw new UserError("The port must be a number such as 465 or 587")
  const user = flags.user ? String(flags.user) : await io.ask("Login name:", { defaultValue: from })

  if (preset.note) io.say(`Note: ${preset.note}`)
  if (preset.help) io.say(`How to make an app password: ${preset.help}`)

  const settings = { preset: presetKey, host, port, secure, user, from }
  const parsed = parseProfile({ ...profile, mail: settings })
  if (parsed.ok) {
    saveProfile(ctx.files.profile, parsed.profile)
    io.say("Saved these mailbox settings in your profile (without the password).")
  }
  return settings
}

/**
 * One line in runs.jsonl per send run, so "status" can say why the last run
 * stopped even when nobody was watching the terminal.
 * @param {import("./common.js").CommandContext} ctx
 * @param {{ sent: number, refused: number, stoppedBy: null | "daily_limit" | import("../mail/smtp.js").SmtpProblem }} result
 */
export function recordRun(ctx, result) {
  const stop = result.stoppedBy
  appendEntry(ctx.files.runLog, {
    command: "send",
    sent: result.sent,
    refused: result.refused,
    stopped: stop === null ? null : stop === "daily_limit" ? "daily_limit" : stop.kind,
    message: stop && stop !== "daily_limit" ? stop.message : null,
    at: ctx.now().toISOString(),
  })
}

/**
 * @param {import("./common.js").CommandContext} ctx
 */
export async function sendCommand(ctx) {
  const { io, files, flags, env } = ctx
  const seams = ctx.seams ?? {}
  const profile = requireProfile(ctx)
  ensureHome(files.home)
  const pacing = parsePacing({
    minDelaySeconds: numberFlag(flags["min-delay"], "min-delay"),
    maxDelaySeconds: numberFlag(flags["max-delay"], "max-delay"),
    perDay: numberFlag(flags["per-day"], "per-day"),
  })
  const plan = planFor(ctx, profile)
  const entries = readEntries(files.sentLog)

  const settings = await resolveMailSettings(ctx, profile)
  const closedBefore = closedSlugs(readEntries(files.inboxLog))
  const mails = plan.filter((i) => i.mail && !closedBefore.has(i.provider.slug)).map((i) => buildRequestMail(profile, i, settings.from))
  const { todo, alreadySent, refused } = mailsToSend(mails, entries, { retryRefused: flags["retry-refused"] === true })

  io.say("")
  io.say(`${plural(todo.length, "mail", "mails")} to send.${alreadySent ? ` ${alreadySent} already went out and are skipped.` : ""}`)
  if (refused > 0) io.say(`${plural(refused, "address was", "addresses were")} refused before and ${refused === 1 ? "is" : "are"} skipped (--retry-refused tries again). Please report them, see the README.`)
  if (todo.length === 0) {
    io.say('Nothing left to send. "ai-data-removal status" shows what went out.')
    return { sent: 0, dryRun: false }
  }
  const today = sentInLastDay(entries, ctx.now())
  const canToday = Math.max(0, pacing.perDay - today)
  io.say(`Pacing: one mail every ${pacing.minDelaySeconds} to ${pacing.maxDelaySeconds} seconds, at most ${pacing.perDay} per 24 hours (${canToday} more in the next 24 hours).`)

  if (flags["dry-run"]) {
    io.say("Dry run: nothing was sent. These would go out first:")
    for (const m of todo.slice(0, Math.min(todo.length, canToday, 10))) io.say(`  ${m.providerName} <${m.to}>: ${m.subject}`)
    return { sent: 0, dryRun: true }
  }
  if (canToday === 0) {
    io.say("The daily maximum is reached. Run send again tomorrow; the tool continues where it stopped.")
    return { sent: 0, dryRun: false }
  }

  let password = cleanPastedSecret(env.AI_DATA_REMOVAL_SMTP_PASSWORD)
  if (password) io.say("Using the password from AI_DATA_REMOVAL_SMTP_PASSWORD.")
  else {
    try {
      password = await io.askHidden(`App password for ${settings.user} (typing is hidden):`)
    } catch (err) {
      if (err instanceof InputEndedError) {
        io.say("No password was given, so this is a dry run: nothing was sent.")
        return { sent: 0, dryRun: true }
      }
      throw err
    }
  }
  if (!password) {
    io.say("No password was given, so this is a dry run: nothing was sent.")
    return { sent: 0, dryRun: true }
  }

  const transport = (seams.createTransport ?? createTransport)(settings, password)
  try {
    io.say("Checking the connection and the login...")
    await transport.verify()
    io.say("The mailbox accepted the login.")

    const wantTest = flags["test-mail"] === true || (await io.confirm(`Send a test mail to ${settings.from} first, to see what a provider receives?`, false))
    if (wantTest) {
      await sendTestMail({ sample: todo[0], ownAddress: settings.from, transport, logFile: files.sentLog, now: ctx.now })
      io.say(`Test mail sent to ${settings.from}.`)
      if (!(await io.confirm("Did it arrive, and does it look right?", false))) {
        io.say("Nothing else was sent. Fix the settings and run send again.")
        return { sent: 0, dryRun: true }
      }
    }

    const confirmed =
      flags.yes === true ||
      (await io.confirm(`Send ${plural(Math.min(todo.length, canToday), "mail", "mails")} now from ${settings.from}, in your own name?`, false))
    if (!confirmed) {
      io.say("Nothing was sent (dry run). Run send again when you are ready.")
      return { sent: 0, dryRun: true }
    }

    io.say("Sending. You can stop with Ctrl+C at any time; the next run continues where this one stopped.")
    const result = await sendPaced({
      mails: todo,
      transport,
      logFile: files.sentLog,
      entries,
      pacing,
      presetKey: settings.preset,
      deps: seams.sendDeps,
      onEvent: (e) => {
        if (e.type === "sent") io.say(`  ${e.index + 1}/${e.total} sent to ${e.mail.providerName} <${e.mail.to}>`)
        if (e.type === "wait") io.say(`  waiting ${Math.round(e.ms / 1000)} seconds before ${e.next}`)
        if (e.type === "refused") io.say(`  ${e.mail.providerName} <${e.mail.to}>: ${e.problem.message} ${e.problem.advice}`)
        if (e.type === "retry") io.say(`  ${e.problem.message} Trying ${e.mail.providerName} again in ${Math.round(e.ms / 1000)} seconds (try ${e.attempt} of ${e.of}).`)
        if (e.type === "daily_limit") io.say(`  The daily maximum is reached. ${plural(e.left, "mail is", "mails are")} left for tomorrow.`)
      },
    })
    recordRun(ctx, { sent: result.sent, refused: result.refused, stoppedBy: result.stoppedBy })
    io.say("")
    io.say(`${plural(result.sent, "mail", "mails")} sent in this run.`)
    if (result.stoppedBy && result.stoppedBy !== "daily_limit") {
      io.say(`Stopped: ${result.stoppedBy.message}`)
      io.say(result.stoppedBy.advice)
    }
    io.say("Answers arrive in your own inbox. Under the GDPR a provider has one month to act. \"ai-data-removal status\" shows what went out.")
    return { sent: result.sent, dryRun: false, stoppedBy: result.stoppedBy }
  } catch (err) {
    if (err instanceof InputEndedError || err instanceof UserError) throw err
    const problem = explainSmtpError(err, settings.preset)
    recordRun(ctx, { sent: 0, refused: 0, stoppedBy: problem })
    io.say(`The mail could not be sent. ${problem.message}`)
    io.say(problem.advice)
    return { sent: 0, dryRun: false, stoppedBy: problem }
  } finally {
    transport.close?.()
  }
}
