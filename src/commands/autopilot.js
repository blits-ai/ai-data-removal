/**
 * `autopilot`: the tool does the whole job on its own, pass after pass, until
 * every provider has answered.
 *
 * One pass:
 *   1. send the request mails that are still to go (paced, with the daily
 *      maximum, trying again after a network hiccup);
 *   2. read the answers in the same mailbox (read only, and only the mails
 *      that belong to a request);
 *   3. act on each answer: mark a dead address, open a confirmation link,
 *      answer a standard question with a fixed text, queue a form;
 *   4. fill in and send the web forms the tool can send (never one with a
 *      captcha that asks for an answer);
 *   5. write down what happened and what, if anything, is left for you.
 *
 * `autopilot --install` also plans a background job that repeats the pass
 * (every hour by default), so the daily maximum, slow answers and late
 * confirmation links need no attention. For that the app password is kept in
 * the operating system's own credential store, never in a file of the tool.
 *
 *   --once          one pass and stop (what the background job runs)
 *   --install       plan the background job (asks to keep the password)
 *   --uninstall     remove the background job and the kept password
 *   --every 60      minutes between two background passes (at least 15)
 *   --yes           no question before the first mails go out
 *   --no-forms      leave the web forms alone
 *   --no-replies    read the answers but send no follow up mail
 *   --no-ai         rules only, no model
 *   --dry-run       read the answers and say what the tool would do; nothing
 *                   is sent, pressed or written down
 *   --headed        show the browser window (it is hidden by default here)
 */

import { createHash } from "node:crypto"
import { existsSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { AI_PROVIDERS, createAiProvider, resolveModel } from "../ai/index.js"
import { followLink, sendFormAuto } from "../forms/auto.js"
import { launchBrowser, openFormPage } from "../forms/page.js"
import { FORM_READER_VERSION } from "../forms/rules.js"
import { urlIsTrusted } from "../forms/trust.js"
import { RULES_VERSION } from "../inbox/classify.js"
import { closedSlugs, decide, providerStates } from "../inbox/engine.js"
import { explainImapError, fetchInbox, imapSettingsFor } from "../inbox/imap.js"
import { buildMatcher } from "../inbox/match.js"
import { MAX_REPLIES_PER_PROVIDER, buildReplyMail } from "../inbox/replies.js"
import { appendEntry, lastFormAnswers, readEntries, sentInLastDay } from "../log.js"
import { buildRequestMail, toMessage } from "../mail/build.js"
import { mailsToSend, movedSlugs, nextDelayMs, parsePacing, sendPaced, REAL_DEPS } from "../mail/sender.js"
import { createTransport, explainSmtpError } from "../mail/smtp.js"
import { PACKAGE_ROOT, ensureHome } from "../paths.js"
import { InputEndedError, cleanPastedSecret } from "../prompt.js"
import { createScheduler } from "../schedule.js"
import { createSecretStore } from "../secrets.js"
import { UserError, plural, planFor, requireProfile } from "./common.js"
import { resolveMailSettings } from "./send.js"

export const JOB_LABEL = "ai.blits.ai-data-removal"
/** What each action is called in a dry run. */
const DRY_ACTIONS = Object.freeze({ none: "do nothing", mark_bounced: "mark the address as dead", open_link: "open the confirmation link", send_form: "send their web form", reply: "send a fixed follow up" })
const OPENAI_SECRET = "openai-api-key"
const DAY_MS = 24 * 60 * 60 * 1000

/** The name the mailbox password is kept under. A login with characters a credential store may not take is named by its hash. */
export function passwordSecretName(settings) {
  const user = String(settings.user).toLowerCase()
  if (/^[a-z0-9@._+-]{1,150}$/.test(user)) return `smtp-password:${user}`
  return `smtp-password:${createHash("sha256").update(user).digest("hex").slice(0, 32)}`
}

/** The small file that says the person switched the autopilot on. */
function readSwitch(file) {
  if (!existsSync(file)) return null
  try {
    const v = JSON.parse(readFileSync(file, "utf8"))
    return v && typeof v === "object" ? v : null
  } catch {
    return null
  }
}

function pidAlive(pid) {
  try {
    process.kill(pid, 0)
    return true
  } catch (err) {
    return err?.code === "EPERM"
  }
}

/**
 * One autopilot at a time for a local folder: two at once would send the
 * same mails twice. A lock of a run that no longer exists, or older than a
 * day, is taken over.
 * @returns {boolean} false when another run holds the lock
 */
export function takeLock(file, now, isAlive = pidAlive) {
  const held = readSwitch(file)
  const age = held ? now.getTime() - Date.parse(held.at) : Number.NaN
  if (held && Number.isInteger(held.pid) && held.pid !== process.pid && age >= 0 && age < DAY_MS && isAlive(held.pid)) return false
  writeFileSync(file, `${JSON.stringify({ pid: process.pid, at: now.toISOString() })}\n`, { mode: 0o600 })
  return true
}

/**
 * A form is tried again only when that can help: never after it went out,
 * the next day after a page error, and after two weeks when a captcha or a
 * missing detail stopped it (the form may have changed). A form that missed a
 * detail is tried again at once when the profile was changed after the try.
 * @param {Record<string, any> | undefined} last the last forms.jsonl line of the provider
 * @param {Date} now
 * @param {Date | null} [profileChangedAt] when the profile was last saved
 */
export function shouldTryForm(last, now, profileChangedAt = null) {
  if (!last) return true
  if (last.outcome === "submitted" || last.outcome === "sent_unconfirmed") return false
  if (!last.auto) return true
  // The form reader has learned since the last try.
  if ((last.reader ?? 1) < FORM_READER_VERSION) return true
  const age = now.getTime() - Date.parse(last.at)
  if (!Number.isFinite(age)) return true
  if (last.reason === "missing" && profileChangedAt && profileChangedAt.getTime() > Date.parse(last.at)) return true
  return age > (last.reason === "error" ? DAY_MS : 14 * DAY_MS)
}

/** When a file was last saved, or null when it is not there. */
function savedAt(file) {
  return statSync(file, { throwIfNoEntry: false })?.mtime ?? null
}

/**
 * The command the background job runs. A tool started through npx lives in a
 * cache that npm may clean, so the job then starts it through npx again.
 * @param {string} home the tool's local folder
 */
export function backgroundCommand(home, execPath = process.execPath, packageRoot = PACKAGE_ROOT) {
  const binDir = dirname(execPath)
  const tail = ["autopilot", "--once", "--home", home]
  const viaNpx = /[\\/]_npx[\\/]/.test(packageRoot)
  const programArguments = viaNpx
    ? [join(binDir, process.platform === "win32" ? "npx.cmd" : "npx"), "--yes", "github:blits-ai/ai-data-removal", ...tail]
    : [execPath, join(packageRoot, "bin", "ai-data-removal.js"), ...tail]
  const path = process.platform === "win32" ? `${binDir};${process.env.PATH ?? ""}` : `${binDir}:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin`
  return { programArguments, env: { PATH: path } }
}

/** How often the tool asks for the app password at the terminal before it stops. */
const MAX_PASSWORD_TRIES = 3

/**
 * The password: the environment, else the credential store, else a hidden
 * question (never in a background pass).
 */
async function findPassword(ctx, settings, store, background) {
  const { io, env } = ctx
  const given = cleanPastedSecret(env.AI_DATA_REMOVAL_SMTP_PASSWORD)
  if (given) return { password: given, from: "env" }
  const kept = await store.get(passwordSecretName(settings)).catch(() => null)
  if (kept) return { password: kept, from: "store" }
  if (background) return { password: "", from: "none" }
  try {
    const typed = await io.askHidden(`App password for ${settings.user} (typing is hidden):`)
    return { password: typed, from: "prompt" }
  } catch (err) {
    if (err instanceof InputEndedError) return { password: "", from: "none" }
    throw err
  }
}

/** The model, when the person has a key: the environment, else the credential store. */
async function findAi(ctx, store) {
  const { flags, env } = ctx
  if (flags["no-ai"]) return null
  if (ctx.seams?.ai !== undefined) return ctx.seams.ai
  const entry = AI_PROVIDERS.openai
  const key = env[entry.keyEnv] || (await store.get(OPENAI_SECRET).catch(() => null))
  if (!key) return null
  return createAiProvider("openai", { apiKey: key, model: resolveModel(flags.model), fetchImpl: ctx.seams?.fetch })
}

/**
 * @param {import("./common.js").CommandContext} ctx
 */
export async function autopilotCommand(ctx) {
  const { io, files, flags } = ctx
  const seams = ctx.seams ?? {}
  ensureHome(files.home)
  const store = seams.secretStore ?? createSecretStore({ home: files.home })
  const scheduler = seams.scheduler ?? createScheduler()
  const background = flags.once === true
  const switchFile = join(files.home, "autopilot.json")

  if (flags.uninstall) {
    const removed = await scheduler.remove(JOB_LABEL)
    const profile = requireProfile(ctx)
    if (profile.mail) await store.delete(passwordSecretName(profile.mail)).catch(() => false)
    await store.delete(OPENAI_SECRET).catch(() => false)
    writeFileSync(switchFile, `${JSON.stringify({ on: false, at: ctx.now().toISOString() })}\n`, { mode: 0o600 })
    io.say(removed ? "The background job is removed, and the kept password and key are deleted." : "There was no background job. The kept password and key are deleted.")
    return { uninstalled: true }
  }

  const profile = requireProfile(ctx)
  // A dry run changes nothing, so it needs no switch.
  if (background && flags["dry-run"] !== true && readSwitch(switchFile)?.on !== true) {
    io.say('The autopilot is not switched on. Run "ai-data-removal autopilot" once yourself first.')
    return { ran: false }
  }
  if (background && !profile.mail) throw new UserError('No mailbox is set up yet. Run "ai-data-removal autopilot" once yourself first.')
  const settings = background ? profile.mail : await resolveMailSettings(ctx, profile)

  let found = await findPassword(ctx, settings, store, background)
  if (!found.password) {
    appendEntry(files.runLog, { command: "autopilot", sent: 0, stopped: "no_password", message: "No app password was available.", at: ctx.now().toISOString() })
    io.say(background ? "No app password is kept for this mailbox, so nothing was done. Run \"ai-data-removal autopilot --install\" once yourself." : "No password was given, so nothing was done.")
    return { ran: false }
  }

  const lockFile = join(files.home, "autopilot.lock")
  if (!takeLock(lockFile, ctx.now(), seams.pidAlive)) {
    io.say("Another run of the tool is busy in this folder, so this one stops. Nothing was sent twice.")
    return { ran: false, busy: true }
  }
  const makeTransport = seams.createTransport ?? createTransport
  let transport = makeTransport(settings, found.password)
  let browser = null
  let replaceKept = false
  try {
    io.say("Checking the mailbox...")
    // A refused password is asked again at the terminal (a slip while pasting is common); a background pass never asks.
    for (let attempt = 1; ; attempt += 1) {
      try {
        await transport.verify?.()
        break
      } catch (err) {
        const problem = explainSmtpError(err, settings.preset)
        const stop = () => {
          appendEntry(files.runLog, { command: "autopilot", sent: 0, stopped: problem.kind, message: problem.message, at: ctx.now().toISOString() })
          io.say(`${problem.message} ${problem.advice}`)
          return { ran: false, stoppedBy: problem }
        }
        if (problem.kind !== "auth" || background || found.from === "env" || attempt >= MAX_PASSWORD_TRIES) return stop()
        io.say(
          found.from === "store"
            ? `The app password kept for ${settings.user} is no longer accepted (it may have been deleted at your mail provider).`
            : `${problem.message} ${problem.advice}`,
        )
        io.say(`Make sure the app password belongs to ${settings.user} and not to another account, then paste it again.`)
        let typed = ""
        try {
          typed = await io.askHidden(`App password for ${settings.user} (typing is hidden, try ${attempt + 1} of ${MAX_PASSWORD_TRIES}):`)
        } catch (askErr) {
          if (!(askErr instanceof InputEndedError)) throw askErr
        }
        if (!typed) return stop()
        transport.close?.()
        if (found.from === "store") replaceKept = true
        found = { password: typed, from: "prompt" }
        transport = makeTransport(settings, found.password)
      }
    }

    // The first time: one clear question, and the password kept where the system keeps passwords.
    if (!background) {
      const already = readSwitch(switchFile)?.on === true
      if (!already && flags.yes !== true) {
        io.say("")
        io.say("From here the tool works on its own: it sends the requests in your name, reads the answers in this mailbox,")
        io.say("answers standard questions with the fixed texts in src/texts.js, opens confirmation links and sends the web forms it can.")
        if (!(await io.confirm("Switch the autopilot on?", false))) {
          io.say("Nothing was sent. The step by step commands (send, forms, status) still work.")
          return { ran: false }
        }
      }
      writeFileSync(switchFile, `${JSON.stringify({ on: true, at: ctx.now().toISOString() })}\n`, { mode: 0o600 })
      const canKeep = await store.available().catch(() => false)
      if (found.from === "prompt" && canKeep) {
        if (flags.install === true || replaceKept || (await io.confirm(`Keep the app password in ${store.describe()}, so the tool can go on without asking?`, true))) {
          await store.set(passwordSecretName(settings), found.password)
          io.say("Kept. The tool's own files still hold no password.")
        }
      }
      // A background run does not see the terminal's environment, so a key given there is kept the same way.
      const envKey = flags["no-ai"] ? null : ctx.env[AI_PROVIDERS.openai.keyEnv]
      if (envKey && canKeep && flags.install === true && (await store.get(OPENAI_SECRET).catch(() => null)) !== envKey) {
        await store.set(OPENAI_SECRET, envKey)
        io.say(`Your OpenAI key is kept in ${store.describe()} too, for the background runs.`)
      }
    }

    // The background job first: the work then goes on even when this window is closed halfway through the first pass.
    // A background pass that starts meanwhile sees the lock and stops, so nothing is sent twice.
    let planned = false
    if (flags.install === true) {
      const every = Math.max(15, Number(flags.every ?? 60) || 60)
      const kept = await store.get(passwordSecretName(settings)).catch(() => null)
      if (!kept && !ctx.env.AI_DATA_REMOVAL_SMTP_PASSWORD) {
        io.say("")
        io.say(`The background job was not planned: the app password could not be kept (${store.describe()}).`)
      } else {
        const job = { label: JOB_LABEL, everyMinutes: every, logFile: files.autopilotLog, ...backgroundCommand(files.home) }
        const where = await scheduler.install(job)
        planned = true
        io.say("")
        io.say(`The tool now runs on its own every ${every} minutes. ${where.how}`)
        io.say('"ai-data-removal status" shows where things stand; "ai-data-removal autopilot --uninstall" stops it.')
      }
    }

    const ai = await findAi(ctx, store)
    const getBrowser = async () => {
      if (browser) return browser
      browser = await (seams.launchBrowser ?? launchBrowser)({ headless: seams.headless ?? flags.headed !== true })
      return browser
    }
    const result = await runPass(ctx, { profile, settings, password: found.password, transport, ai, getBrowser })

    if (!planned && !background && (result.mailsLeft > 0 || result.waiting > 0)) {
      io.say("")
      io.say('More is still to come (mails for tomorrow, answers on their way). "ai-data-removal autopilot --install" lets the tool go on by itself.')
    }
    return { ran: true, ...result }
  } finally {
    transport.close?.()
    if (browser) await browser.browser.close().catch(() => undefined)
    rmSync(lockFile, { force: true })
  }
}

/**
 * One pass. Split from the command so the tests can run it with fakes.
 * @param {import("./common.js").CommandContext} ctx
 * @param {Object} deps
 */
export async function runPass(ctx, { profile, settings, password, transport, ai, getBrowser }) {
  const { io, files, flags } = ctx
  const seams = ctx.seams ?? {}
  const sendDeps = { ...REAL_DEPS, ...(seams.sendDeps ?? {}) }
  const plan = planFor(ctx, profile)
  const items = new Map(plan.map((i) => [i.provider.slug, i]))
  const pacing = parsePacing({
    minDelaySeconds: flags["min-delay"] === undefined ? undefined : Number(flags["min-delay"]),
    maxDelaySeconds: flags["max-delay"] === undefined ? undefined : Number(flags["max-delay"]),
    perDay: flags["per-day"] === undefined ? undefined : Number(flags["per-day"]),
  })
  const summary = { sent: 0, refused: 0, answers: 0, replies: 0, linksConfirmed: 0, formsSent: 0, mailsLeft: 0, waiting: 0, stopped: null, message: null }
  const dry = flags["dry-run"] === true

  // 1. The request mails.
  const entries = readEntries(files.sentLog)
  const closedBefore = closedSlugs(readEntries(files.inboxLog))
  const mails = plan.filter((i) => i.mail && !closedBefore.has(i.provider.slug)).map((i) => buildRequestMail(profile, i, settings.from))
  const { todo } = mailsToSend(mails, entries)
  if (todo.length > 0 && dry) io.say(`${plural(todo.length, "request mail", "request mails")} still to send. Dry run: none is sent.`)
  if (todo.length > 0 && !dry) {
    const canToday = Math.max(0, pacing.perDay - sentInLastDay(entries, ctx.now()))
    io.say(`${plural(todo.length, "request mail", "request mails")} still to send, ${canToday} possible in the next 24 hours.`)
    const sendResult = await sendPaced({
      mails: todo,
      transport,
      logFile: files.sentLog,
      entries,
      pacing,
      presetKey: settings.preset,
      deps: seams.sendDeps,
      onEvent: (e) => {
        if (e.type === "sent") io.say(`  ${e.index + 1}/${e.total} sent to ${e.mail.providerName}`)
        if (e.type === "retry") io.say(`  ${e.problem.message} Trying again in ${Math.round(e.ms / 1000)} seconds (try ${e.attempt} of ${e.of}).`)
        if (e.type === "refused") io.say(`  ${e.mail.providerName} <${e.mail.to}>: the address was refused.`)
      },
    })
    summary.sent = sendResult.sent
    summary.refused = sendResult.refused
    if (sendResult.stoppedBy && sendResult.stoppedBy !== "daily_limit") {
      summary.stopped = sendResult.stoppedBy.kind
      summary.message = sendResult.stoppedBy.message
      io.say(`Sending stopped: ${sendResult.stoppedBy.message} The next pass goes on where this one stopped.`)
    }
  }

  // 2. The answers.
  const sentEntries = readEntries(files.sentLog)
  const formEntries = readEntries(files.formsLog)
  let inboxEntries = readEntries(files.inboxLog)
  const matcher = buildMatcher({ sentEntries, formEntries, replyEntries: inboxEntries, providers: plan.map((i) => i.provider) })
  const earliest = matcher.earliestContact()
  /** Providers whose form the tool should send because of an answer. */
  const formWanted = new Map()
  let decisions = []
  if (earliest) {
    try {
      io.say("Reading the answers in your mailbox (read only)...")
      const messages = await (seams.fetchInbox ?? fetchInbox)({
        settings: imapSettingsFor(settings),
        password,
        since: new Date(earliest.getTime() - DAY_MS),
        isCandidate: (header) => matcher.isCandidate(header),
      })
      decisions = await decide({ messages, matcher, plan, profile, inboxEntries, ai, urlIsTrusted, mailbox: settings.user ?? settings.from ?? null })
    } catch (err) {
      const problem = explainImapError(err, settings.preset)
      summary.stopped = summary.stopped ?? `imap_${problem.kind}`
      summary.message = summary.message ?? problem.message
      io.say(`The answers could not be read: ${problem.message} ${problem.advice}`)
    }
  }
  summary.answers = decisions.length

  // 3. Act on each answer.
  let lastReplyAt = null
  if (dry) {
    for (const d of decisions) io.say(`  ${d.providerName}: ${d.category}${d.revises ? " (read again with the newer rules)" : ""}, the tool would ${DRY_ACTIONS[d.action]}${d.replyKind ? ` (${d.replyKind})` : ""}${d.forPerson ? ", left for you" : ""}: ${d.note}`)
    const closed = providerStates(inboxEntries)
    const asked = new Set([...inboxEntries, ...decisions].filter((e) => e.action === "send_form" || e.action === "mark_bounced").map((e) => e.slug))
    const lastForms = lastFormAnswers(formEntries)
    const forms = plan.filter((i) => i.provider.formUrl && (i.formOnly || asked.has(i.provider.slug)) && !["done", "no_data"].includes(closed.get(i.provider.slug)?.state) && !decisions.some((d) => d.slug === i.provider.slug && ["done", "no_data"].includes(d.category)) && shouldTryForm(lastForms.get(i.provider.slug), ctx.now(), savedAt(files.profile)))
    if (forms.length > 0 && !flags["no-forms"]) io.say(`The tool would try ${plural(forms.length, "web form", "web forms")}: ${forms.map((i) => i.provider.name).join(", ")}.`)
    io.say("")
    io.say(`Dry run: ${plural(decisions.length, "answer", "answers")} read. Nothing was sent, pressed or written down.`)
    return summary
  }
  for (const d of decisions) {
    const item = items.get(d.slug)
    const entry = { key: d.key, slug: d.slug, provider: d.providerName, category: d.category, by: d.by, rules: RULES_VERSION, via: d.via, from: d.message.from?.address ?? "", receivedAt: d.message.date ?? null, action: d.action, replyKind: d.replyKind, result: null, forPerson: d.forPerson, note: d.note }
    if (d.revises) entry.revises = d.revises
    if (d.action === "send_form" && d.link) entry.formLink = d.link
    if (d.action === "mark_bounced") {
      appendEntry(files.sentLog, { status: "bounced", slug: d.slug, provider: d.providerName, to: d.message.failedRecipients?.[0] ?? item.provider.privacyEmail, error: String(d.message.bounceReason ?? "").slice(0, 300), at: ctx.now().toISOString() })
      if (item.provider.formUrl) formWanted.set(d.slug, d)
      entry.result = "marked"
    } else if (d.action === "send_form") {
      formWanted.set(d.slug, d)
      entry.result = "queued"
    } else if (d.action === "open_link") {
      if (flags["no-forms"]) {
        entry.result = "skipped"
        entry.forPerson = true
        entry.note = "asked to confirm through a link; open the mail and use it"
      } else {
        try {
          const b = await getBrowser()
          const r = await followLink(d.link, item, { profile, context: b.context, openPage: seams.openPage ?? openFormPage, ai, trustRule: seams.trustRule, timing: seams.timing, logFile: files.formsLog, now: ctx.now })
          entry.result = r.result
          entry.note = r.detail
          entry.forPerson = r.result !== "confirmed"
          if (r.result === "confirmed") summary.linksConfirmed++
        } catch (err) {
          entry.result = "failed"
          entry.forPerson = true
          entry.note = `the confirmation link could not be opened (${String(err?.message ?? err).split("\n")[0].slice(0, 120)})`
        }
      }
    } else if (d.action === "reply") {
      await sendReply(d.replyKind, d, entry)
    }
    io.say(`  ${d.providerName}: ${entry.note}`)
    appendEntry(files.inboxLog, { ...entry, at: ctx.now().toISOString() })
  }

  /** Send one of the fixed follow up texts and note it in `entry`. */
  async function sendReply(kind, d, entry) {
    if (flags["no-replies"]) {
      entry.result = "skipped"
      entry.forPerson = true
      return
    }
    const mail = buildReplyMail({ profile, item: items.get(d.slug), kind, message: d.message, fromAddress: settings.from })
    if (!mail) {
      entry.result = "failed"
      entry.forPerson = true
      entry.note = `${entry.note}, but there is no address to answer`
      return
    }
    if (lastReplyAt !== null) await sendDeps.sleep(nextDelayMs(pacing, sendDeps.random))
    try {
      const info = await transport.sendMail(toMessage(mail, mail.headers))
      lastReplyAt = sendDeps.now().getTime()
      entry.action = "reply"
      entry.replyKind = kind
      entry.result = "sent"
      entry.to = mail.to
      entry.sentMessageId = info?.messageId ?? null
      summary.replies++
    } catch (err) {
      entry.action = "reply"
      entry.replyKind = kind
      entry.result = "failed"
      entry.forPerson = true
      entry.note = `${entry.note}, but the answer could not be sent (${explainSmtpError(err, settings.preset).message})`
    }
  }

  // 4. The web forms: the form only providers, and the ones an answer or a dead address points to (in this pass or an earlier one).
  if (!flags["no-forms"]) {
    inboxEntries = readEntries(files.inboxLog)
    const states = providerStates(inboxEntries)
    const replaced = new Set(inboxEntries.map((e) => e.revises).filter(Boolean))
    /** Per provider: the form address the provider itself named in its answer, or null for the one of the list. */
    const askedFor = new Map()
    for (const e of inboxEntries) {
      if (typeof e.slug !== "string" || replaced.has(e.key)) continue
      if (e.action === "send_form") askedFor.set(e.slug, e.formLink ?? null)
      else if (e.action === "mark_bounced" && !askedFor.has(e.slug)) askedFor.set(e.slug, null)
    }
    const isClosed = (slug) => ["done", "no_data"].includes(states.get(slug)?.state)
    const lastForms = lastFormAnswers(readEntries(files.formsLog))
    const wanted = plan.filter((i) => {
      const slug = i.provider.slug
      if (isClosed(slug) || !(i.formOnly || askedFor.has(slug))) return false
      return (i.provider.formUrl || askedFor.get(slug)) && shouldTryForm(lastForms.get(slug), ctx.now(), savedAt(files.profile))
    })
    if (wanted.length > 0) {
      io.say(`${plural(wanted.length, "web form", "web forms")} to fill in and send...`)
      let b = null
      try {
        b = await getBrowser()
      } catch (err) {
        io.say(`  The browser could not be started (${String(err?.message ?? err).slice(0, 160)}). The forms wait for the next pass.`)
      }
      for (const item of b ? wanted : []) {
        const base = { profile, context: b.context, openPage: seams.openPage ?? openFormPage, ai, trustRule: seams.trustRule, timing: seams.timing, logFile: files.formsLog, now: ctx.now }
        // First the form the provider named in its answer, then the one of the list.
        const named = askedFor.get(item.provider.slug) ?? null
        const sameAsList = named && item.provider.formUrl && named.replace(/\/+$/, "") === item.provider.formUrl.replace(/\/+$/, "")
        let r = named && !sameAsList ? await sendFormAuto(item, { ...base, startUrl: named }) : null
        if (item.provider.formUrl && (!r || ["no_fields", "no_button", "untrusted", "error"].includes(r.outcome))) r = await sendFormAuto(item, base)
        if (r.outcome === "submitted" || r.outcome === "unconfirmed") summary.formsSent++
        io.say(`  ${item.provider.name}: ${r.detail}`)
        // The form could not go, and the provider asked for it by mail: say that the mail stands.
        const d = formWanted.get(item.provider.slug)
        if (d && d.category === "use_form" && r.outcome !== "submitted" && r.outcome !== "unconfirmed") {
          inboxEntries = readEntries(files.inboxLog)
          const sentKinds = inboxEntries.filter((e) => e.slug === d.slug && e.action === "reply" && e.result === "sent").map((e) => e.replyKind)
          if (sentKinds.length < MAX_REPLIES_PER_PROVIDER && !sentKinds.includes("use_form")) {
            const entry = { key: `${d.key}#reply`, slug: d.slug, provider: d.providerName, category: d.category, by: d.by, rules: RULES_VERSION, via: d.via, from: d.message.from?.address ?? "", receivedAt: d.message.date ?? null, action: "reply", replyKind: "use_form", result: null, forPerson: false, note: `their form could not be sent (${r.detail}); the tool answered that the request by mail stands` }
            await sendReply("use_form", d, entry)
            io.say(`  ${d.providerName}: ${entry.note}`)
            appendEntry(files.inboxLog, { ...entry, at: ctx.now().toISOString() })
          }
        }
      }
    }
  }

  // 5. Where things stand.
  const after = summarize(ctx, profile)
  summary.mailsLeft = after.mailsLeft
  summary.waiting = after.waiting
  appendEntry(files.runLog, { command: "autopilot", ...summary, needsYou: after.needsYou.length, at: ctx.now().toISOString() })
  io.say("")
  io.say(`This pass: ${plural(summary.sent, "mail", "mails")} sent, ${plural(summary.answers, "new answer", "new answers")} read, ${plural(summary.replies, "follow up", "follow ups")} sent, ${plural(summary.linksConfirmed, "link", "links")} confirmed, ${plural(summary.formsSent, "form", "forms")} sent.`)
  io.say(`So far: ${after.closed} closed (removed or no data), ${after.acknowledged} acknowledged, ${after.waiting} waiting for an answer, ${after.mailsLeft} still to send.`)
  if (after.needsYou.length > 0) {
    io.say("")
    io.say("Left for you:")
    for (const n of after.needsYou) io.say(`  ${n.provider}: ${n.note}`)
  }
  return summary
}

/**
 * Where every provider stands, from the logs.
 * @param {import("./common.js").CommandContext} ctx
 * @param {import("../profile.js").Profile} profile
 */
export function summarize(ctx, profile) {
  const { files } = ctx
  const plan = planFor(ctx, profile)
  const sentEntries = readEntries(files.sentLog)
  const states = providerStates(readEntries(files.inboxLog))
  const forms = lastFormAnswers(readEntries(files.formsLog))
  const sent = new Set(sentEntries.filter((e) => e.status === "sent" && !e.test).map((e) => e.slug))
  const lastMail = new Map()
  for (const e of sentEntries) if (typeof e.slug === "string" && !e.test) lastMail.set(e.slug, e)
  const moved = movedSlugs(plan.filter((i) => i.mail).map((i) => ({ slug: i.provider.slug, to: i.provider.privacyEmail })), sentEntries)
  const out = { closed: 0, acknowledged: 0, waiting: 0, mailsLeft: 0, needsYou: /** @type {Array<{ slug: string, provider: string, note: string }>} */ ([]) }
  for (const item of plan) {
    const slug = item.provider.slug
    let state = states.get(slug)
    // A dead address is old news once the request went out again, to the address the list names now.
    if (state?.category === "bounce" && lastMail.get(slug)?.status === "sent" && String(lastMail.get(slug).at) > state.at) state = undefined
    const form = forms.get(slug)
    const formOut = form?.outcome === "submitted" || form?.outcome === "sent_unconfirmed"
    if (state?.state === "done" || state?.state === "no_data") {
      out.closed++
      continue
    }
    // Its old address is dead and the list names another one: the request goes out again by itself.
    if (moved.has(slug)) {
      out.mailsLeft++
      continue
    }
    if (state?.state === "needs_you" || state?.state === "refused") {
      out.needsYou.push({ slug, provider: item.provider.name, note: state.note })
      continue
    }
    if (item.mail && !sent.has(slug) && lastMail.get(slug)?.status !== "refused") {
      out.mailsLeft++
      continue
    }
    const mailDead = ["refused", "bounced"].includes(lastMail.get(slug)?.status)
    // A provider that took the request up by mail does not need its form any more.
    if ((item.formOnly || mailDead) && !formOut && state?.state !== "acknowledged") {
      if (form?.auto) out.needsYou.push({ slug, provider: item.provider.name, note: `the web form is for you: ${form.detail}` })
      else if (mailDead && !item.provider.formUrl) out.needsYou.push({ slug, provider: item.provider.name, note: "the address does not exist and the provider has no form" })
      else out.waiting++
      continue
    }
    if (state?.state === "acknowledged") out.acknowledged++
    else if (item.mail || item.formOnly) out.waiting++
  }
  return out
}
