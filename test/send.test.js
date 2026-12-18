// Sending: pacing, resume from the log, the dry run, and plain error
// messages. Every mail goes to a local fake SMTP server on 127.0.0.1; no test
// sends a real mail.

import assert from "node:assert/strict"
import { existsSync } from "node:fs"
import { after, before, test } from "node:test"
import { sendCommand } from "../src/commands/send.js"
import { readEntries } from "../src/log.js"
import { buildRequestMail } from "../src/mail/build.js"
import { DEFAULT_PACING, RETRY_WAITS_SECONDS, isTemporaryProblem, mailsToSend, parsePacing, sendPaced } from "../src/mail/sender.js"
import { createTransport, explainSmtpError } from "../src/mail/smtp.js"
import { buildPlan } from "../src/plan.js"
import { saveProfile } from "../src/profile.js"
import { decodeQp, plainTransportFactory, startFakeSmtp } from "./support/fake-smtp.js"
import { PERSON, provider, scriptedIo, tempHome } from "./support/helpers.js"

let smtp
before(async () => {
  smtp = await startFakeSmtp()
})
after(async () => {
  await smtp.close()
})

function mailsFor(slugs) {
  const providers = slugs.map((slug) => provider({ slug, name: `Provider ${slug}`, privacyEmail: `privacy@${slug}.example.net`, trustedDomains: [`${slug}.example.net`] }))
  return buildPlan(PERSON, providers).map((item) => buildRequestMail(PERSON, item, PERSON.emails[0]))
}

function fakeClock(startIso) {
  let now = Date.parse(startIso)
  const sleeps = []
  return {
    sleeps,
    deps: {
      now: () => new Date(now),
      sleep: async (ms) => {
        sleeps.push(ms)
        now += ms
      },
      random: () => 0.5,
    },
    advance: (ms) => {
      now += ms
    },
  }
}

test("mails go out one by one with a wait between them, and every one is logged", async (t) => {
  const files = tempHome(t)
  const transport = createTransport(smtp.settings(), "app-password", { ignoreTLS: true, requireTLS: false })
  t.after(() => transport.close())
  const clock = fakeClock("2026-12-10T09:00:00Z")
  const before = smtp.messages.length
  const mails = mailsFor(["alpha", "beta", "gamma"])
  const result = await sendPaced({ mails, transport, logFile: files.sentLog, entries: [], pacing: DEFAULT_PACING, deps: clock.deps })
  assert.deepEqual(result, { sent: 3, refused: 0, stoppedBy: null })
  const received = smtp.messages.slice(before)
  assert.deepEqual(received.map((m) => m.to[0]), ["privacy@alpha.example.net", "privacy@beta.example.net", "privacy@gamma.example.net"])
  assert.equal(received[0].from, "alex.examplestone@example.com")
  assert.match(received[0].raw, /^From: Alex Examplestone <alex\.examplestone@example\.com>$/m)
  assert.match(received[0].raw, /^Subject: Request to erase my personal data under Article 17 GDPR$/m)
  assert.ok(decodeQp(received[0].raw).includes("Dear Provider alpha privacy team,"))
  // No wait before the first mail; 45 seconds (random 0.5 between 30 and 60) before each next one.
  assert.deepEqual(clock.sleeps, [45_000, 45_000])
  const log = readEntries(files.sentLog)
  assert.equal(log.length, 3)
  for (const e of log) {
    assert.equal(e.status, "sent")
    assert.match(e.messageId, /^<.+@.+>$/)
    assert.ok(Date.parse(e.at))
  }
})

test("a second run skips what was sent and continues with the rest", async (t) => {
  const files = tempHome(t)
  const transport = createTransport(smtp.settings(), "app-password", { ignoreTLS: true, requireTLS: false })
  t.after(() => transport.close())
  const clock = fakeClock("2026-12-10T09:00:00Z")
  const all = mailsFor(["one", "two", "three", "four"])
  await sendPaced({ mails: all.slice(0, 2), transport, logFile: files.sentLog, entries: [], pacing: DEFAULT_PACING, deps: clock.deps })

  clock.advance(3_600_000)
  const entries = readEntries(files.sentLog)
  const { todo, alreadySent } = mailsToSend(all, entries)
  assert.equal(alreadySent, 2)
  assert.deepEqual(todo.map((m) => m.slug), ["three", "four"])
  const before = smtp.messages.length
  const result = await sendPaced({ mails: todo, transport, logFile: files.sentLog, entries, pacing: DEFAULT_PACING, deps: clock.deps })
  assert.equal(result.sent, 2)
  assert.deepEqual(smtp.messages.slice(before).map((m) => m.to[0]), ["privacy@three.example.net", "privacy@four.example.net"])
  assert.equal(mailsToSend(all, readEntries(files.sentLog)).todo.length, 0)
})

test("the daily maximum stops a run, counted over 24 hours from the log", async (t) => {
  const files = tempHome(t)
  const transport = createTransport(smtp.settings(), "app-password", { ignoreTLS: true, requireTLS: false })
  t.after(() => transport.close())
  const clock = fakeClock("2026-12-10T09:00:00Z")
  const pacing = parsePacing({ perDay: 2, minDelaySeconds: 1, maxDelaySeconds: 1 })
  const before = smtp.messages.length
  const r1 = await sendPaced({ mails: mailsFor(["a", "b", "c"]), transport, logFile: files.sentLog, entries: [], pacing, deps: clock.deps })
  assert.equal(r1.sent, 2)
  assert.equal(r1.stoppedBy, "daily_limit")
  assert.equal(smtp.messages.length - before, 2)

  // Within the same 24 hours: nothing more.
  clock.advance(60_000)
  const r2 = await sendPaced({ mails: mailsFor(["c"]), transport, logFile: files.sentLog, entries: readEntries(files.sentLog), pacing, deps: clock.deps })
  assert.deepEqual([r2.sent, r2.stoppedBy], [0, "daily_limit"])
  // A day later the next one goes.
  clock.advance(24 * 3_600_000)
  const r3 = await sendPaced({ mails: mailsFor(["c"]), transport, logFile: files.sentLog, entries: readEntries(files.sentLog), pacing, deps: clock.deps })
  assert.deepEqual([r3.sent, r3.stoppedBy], [1, null])
})

test("a refused provider address is logged, the run goes on, and the next run skips it", async (t) => {
  const strict = await startFakeSmtp({ rejectRecipients: ["privacy@gone.example.net"] })
  t.after(() => strict.close())
  const files = tempHome(t)
  const transport = createTransport(strict.settings(), "app-password", { ignoreTLS: true, requireTLS: false })
  t.after(() => transport.close())
  const clock = fakeClock("2026-12-10T09:00:00Z")
  const mails = mailsFor(["gone", "fine"])
  const result = await sendPaced({ mails, transport, logFile: files.sentLog, entries: [], pacing: DEFAULT_PACING, deps: clock.deps })
  assert.deepEqual([result.sent, result.refused, result.stoppedBy], [1, 1, null])
  assert.deepEqual(strict.messages.map((m) => m.to[0]), ["privacy@fine.example.net"])
  const entries = readEntries(files.sentLog)
  assert.deepEqual(entries.map((e) => e.status), ["refused", "sent"])
  assert.equal(mailsToSend(mails, entries).todo.length, 0)
  assert.equal(mailsToSend(mails, entries, { retryRefused: true }).todo.length, 1)
})

test("a wrong app password stops the run with a plain explanation and sends nothing", async (t) => {
  const files = tempHome(t)
  saveProfile(files.profile, { ...PERSON, mail: smtp.settings() })
  const before = smtp.messages.length
  const { io, text } = scriptedIo(["y"])
  const result = await sendCommand({
    io,
    files,
    flags: { only: "apollo-io,zoominfo,lusha", yes: true },
    env: { AI_DATA_REMOVAL_SMTP_PASSWORD: "wrong" },
    now: () => new Date("2026-12-10T09:00:00Z"),
    seams: { createTransport: await plainTransportFactory() },
  })
  assert.equal(result.sent, 0)
  assert.equal(result.stoppedBy.kind, "auth")
  assert.match(text(), /refused the login/)
  assert.equal(smtp.messages.length, before)
  assert.equal(existsSync(files.sentLog), false)
})

test("--dry-run sends nothing and does not even connect", async (t) => {
  const files = tempHome(t)
  saveProfile(files.profile, { ...PERSON, mail: smtp.settings() })
  const connections = smtp.connections()
  const { io, text } = scriptedIo(["y"])
  const result = await sendCommand({
    io,
    files,
    flags: { "dry-run": true },
    env: { AI_DATA_REMOVAL_SMTP_PASSWORD: "app-password" },
    now: () => new Date(),
    seams: { createTransport: await plainTransportFactory() },
  })
  assert.equal(result.dryRun, true)
  assert.match(text(), /Dry run: nothing was sent/)
  assert.equal(smtp.connections(), connections)
  assert.equal(existsSync(files.sentLog), false)
})

test("without a yes nothing goes out: the default of send is a dry run", async (t) => {
  const files = tempHome(t)
  saveProfile(files.profile, { ...PERSON, mail: smtp.settings() })
  const before = smtp.messages.length
  // Keep the mailbox, no test mail, and no to the final question.
  const { io, text } = scriptedIo(["y", "n", "n"])
  const result = await sendCommand({
    io,
    files,
    flags: { only: "apollo-io,lusha" },
    env: { AI_DATA_REMOVAL_SMTP_PASSWORD: "app-password" },
    now: () => new Date(),
    seams: { createTransport: await plainTransportFactory() },
  })
  assert.equal(result.dryRun, true)
  assert.match(text(), /Nothing was sent \(dry run\)/)
  assert.equal(smtp.messages.length, before)

  // And when the input simply ends (no terminal, no answers), also nothing.
  const quiet = scriptedIo([])
  const r2 = await sendCommand({
    io: quiet.io,
    files,
    flags: {},
    env: { AI_DATA_REMOVAL_SMTP_PASSWORD: "app-password" },
    now: () => new Date(),
    seams: { createTransport: await plainTransportFactory() },
  })
  assert.equal(r2.sent, 0)
  assert.equal(smtp.messages.length, before)
})

test("send: test mail to yourself, then the confirmed mails, paced and logged", async (t) => {
  const files = tempHome(t)
  saveProfile(files.profile, PERSON)
  const before = smtp.messages.length
  const sleeps = []
  // Answers: the login name (Enter for the default), the test mail arrived (y), send now (y).
  const { io, text } = scriptedIo(["", "y", "y"])
  const result = await sendCommand({
    io,
    files,
    flags: { host: "127.0.0.1", port: String(smtp.port), from: "alex.examplestone@example.com", only: "apollo-io,lusha", "test-mail": true },
    env: { AI_DATA_REMOVAL_SMTP_PASSWORD: "app-password" },
    now: () => new Date(),
    seams: {
      createTransport: await plainTransportFactory(),
      sendDeps: { sleep: async (ms) => void sleeps.push(ms), random: () => 0 },
    },
  })
  assert.equal(result.sent, 2, text())
  const received = smtp.messages.slice(before)
  assert.deepEqual(received.map((m) => m.to[0]), ["alex.examplestone@example.com", "privacy@apollo.io", "privacy@lusha.com"])
  const unfolded = received[0].raw.replace(/\r?\n[ \t]+/g, " ")
  assert.match(unfolded, /^Subject: Test of AI Data Removal: Request to erase my personal data under Article 17 GDPR\r?$/m)
  assert.equal(sleeps.length, 1)
  assert.ok(sleeps[0] > 25_000 && sleeps[0] <= 30_000, `waited ${sleeps[0]} ms`)
  const log = readEntries(files.sentLog)
  assert.deepEqual(log.map((e) => [e.slug, e.test === true]), [["test", true], ["apollo-io", false], ["lusha", false]])
  assert.match(text(), /Answers arrive in your own inbox/)
  // The mailbox settings were saved without the password.
  const saved = JSON.parse(await (await import("node:fs/promises")).readFile(files.profile, "utf8"))
  assert.equal(saved.mail.host, "127.0.0.1")
  assert.ok(!JSON.stringify(saved).includes("app-password"))
})

test("SMTP errors are explained in plain words", () => {
  const gmail = explainSmtpError({ code: "EAUTH", responseCode: 535, response: "535-5.7.8 Username and Password not accepted" }, "gmail")
  assert.equal(gmail.kind, "auth")
  assert.match(gmail.advice, /support\.google\.com/)
  assert.equal(explainSmtpError({ code: "EAUTH", responseCode: 534, response: "534-5.7.9 Application-specific password required" }).kind, "auth")
  const ms = explainSmtpError({ code: "EAUTH", responseCode: 535, response: "535 5.7.139 Authentication unsuccessful, SmtpClientAuthentication is disabled for the Tenant." }, "microsoft365")
  assert.equal(ms.kind, "smtp_off")
  assert.match(ms.advice, /administrator/)
  assert.equal(explainSmtpError({ responseCode: 550, response: "550 5.4.5 Daily user sending limit exceeded" }).kind, "rate_limit")
  assert.equal(explainSmtpError({ responseCode: 421, response: "421 4.7.0 Try again later" }).kind, "rate_limit")
  assert.equal(explainSmtpError({ responseCode: 554, response: "554 5.2.0 STOREDRV.Submission.Exception:SubmissionQuotaExceededException" }).kind, "rate_limit")
  assert.equal(explainSmtpError({ code: "EENVELOPE", command: "RCPT TO", responseCode: 550, response: "550 5.1.1 user unknown" }).kind, "recipient_refused")
  assert.equal(explainSmtpError({ code: "ECONNECTION", message: "connect ECONNREFUSED" }).kind, "connection")
  for (const p of [gmail, ms]) assert.doesNotMatch(`${p.message} ${p.advice}`, /[–—]| - /)
})

test("a network hiccup is tried again after a wait, and the run goes on", async (t) => {
  const files = tempHome(t)
  const clock = fakeClock("2026-12-10T09:00:00Z")
  let calls = 0
  const transport = {
    sendMail: async (message) => {
      calls++
      // The second mail fails twice with a timeout, then goes through.
      if (message.to === "privacy@beta.example.net" && calls < 4) throw Object.assign(new Error("Connection timeout"), { code: "ETIMEDOUT" })
      return { messageId: `<${calls}@test>` }
    },
  }
  const events = []
  const result = await sendPaced({
    mails: mailsFor(["alpha", "beta", "gamma"]),
    transport,
    logFile: files.sentLog,
    entries: [],
    pacing: DEFAULT_PACING,
    deps: clock.deps,
    onEvent: (e) => events.push(e),
  })
  assert.deepEqual(result, { sent: 3, refused: 0, stoppedBy: null })
  assert.deepEqual(events.filter((e) => e.type === "retry").map((e) => [e.attempt, e.ms]), [[1, RETRY_WAITS_SECONDS[0] * 1000], [2, RETRY_WAITS_SECONDS[1] * 1000]])
  assert.deepEqual(readEntries(files.sentLog).map((e) => e.slug), ["alpha", "beta", "gamma"])
})

test("when the mail server stays unreachable the run stops and says why, after every retry", async (t) => {
  const files = tempHome(t)
  const clock = fakeClock("2026-12-10T09:00:00Z")
  let calls = 0
  const transport = {
    sendMail: async () => {
      calls++
      throw Object.assign(new Error("connect ECONNRESET"), { code: "ECONNRESET" })
    },
  }
  const result = await sendPaced({ mails: mailsFor(["alpha", "beta"]), transport, logFile: files.sentLog, entries: [], pacing: DEFAULT_PACING, deps: clock.deps })
  assert.equal(calls, RETRY_WAITS_SECONDS.length + 1)
  assert.equal(result.sent, 0)
  assert.equal(result.stoppedBy.kind, "connection")
  assert.deepEqual(readEntries(files.sentLog), [])
})

test("a wrong password and a sending limit are not tried again", async (t) => {
  const files = tempHome(t)
  const clock = fakeClock("2026-12-10T09:00:00Z")
  for (const err of [{ code: "EAUTH", responseCode: 535, message: "Invalid login" }, { responseCode: 421, message: "4.7.0 Try again later" }]) {
    let calls = 0
    const transport = {
      sendMail: async () => {
        calls++
        throw Object.assign(new Error(err.message), err)
      },
    }
    const result = await sendPaced({ mails: mailsFor(["alpha"]), transport, logFile: files.sentLog, entries: [], pacing: DEFAULT_PACING, deps: clock.deps })
    assert.equal(calls, 1)
    assert.equal(result.stoppedBy.stopsRun, true)
  }
  assert.equal(isTemporaryProblem(explainSmtpError({ responseCode: 451, message: "4.3.0 Temporary system problem" }), { responseCode: 451 }), true)
})

test("a send run leaves one line in runs.jsonl with why it stopped", async (t) => {
  const files = tempHome(t)
  saveProfile(files.profile, { ...PERSON, mail: smtp.settings() })
  const { io } = scriptedIo(["y"])
  await sendCommand({
    io,
    files,
    flags: { only: "apollo-io", yes: true },
    env: { AI_DATA_REMOVAL_SMTP_PASSWORD: "wrong" },
    now: () => new Date("2026-12-10T09:00:00Z"),
    seams: { createTransport: await plainTransportFactory() },
  })
  const runs = readEntries(files.runLog)
  assert.equal(runs.length, 1)
  assert.deepEqual([runs[0].command, runs[0].sent, runs[0].stopped], ["send", 0, "auth"])
})

test("a request goes out again when its address was dead and the list now names another one", () => {
  const mail = (slug, to) => ({ slug, to })
  const log = [
    { status: "sent", slug: "moved", to: "info@moved.example.net", at: "2026-12-11T10:00:00.000Z" },
    { status: "bounced", slug: "moved", to: "info@moved.example.net", at: "2026-12-11T10:05:00.000Z" },
    { status: "sent", slug: "same", to: "privacy@same.example.net", at: "2026-12-11T10:00:00.000Z" },
    { status: "bounced", slug: "same", to: "privacy@same.example.net", at: "2026-12-11T10:05:00.000Z" },
    { status: "sent", slug: "fine", to: "privacy@fine.example.net", at: "2026-12-11T10:00:00.000Z" },
    { status: "refused", slug: "never", to: "old@never.example.net", at: "2026-12-11T10:00:00.000Z" },
  ]
  const mails = [mail("moved", "privacy@moved.example.net"), mail("same", "privacy@same.example.net"), mail("fine", "dpo@fine.example.net"), mail("never", "Privacy@Never.example.net")]
  assert.deepEqual(mailsToSend(mails, log).todo.map((m) => m.slug), ["moved", "never"], "a dead address that is still the list's address, and a live one, are left alone")
  const after = [...log, { status: "sent", slug: "moved", to: "privacy@moved.example.net", at: "2026-12-15T10:00:00.000Z" }, { status: "sent", slug: "never", to: "privacy@never.example.net", at: "2026-12-15T10:00:00.000Z" }]
  assert.deepEqual(mailsToSend(mails, after).todo, [], "once, not on every pass")
})
