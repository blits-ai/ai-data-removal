// The autopilot: whole passes against a local fake SMTP server, a fake
// mailbox (the answers are plain objects in the shape src/inbox/parse.js
// returns), a fake credential store, a fake scheduler and local fixture pages.
// No test sends a real mail, reads a real mailbox, opens a provider's page,
// touches the real keychain or plans a real background job.

import assert from "node:assert/strict"
import { existsSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { pathToFileURL } from "node:url"
import { after, before, test } from "node:test"
import { JOB_LABEL, autopilotCommand, backgroundCommand, passwordSecretName, shouldTryForm, summarize, takeLock } from "../src/commands/autopilot.js"
import { guidedCommand } from "../src/commands/guided.js"
import { statusCommand } from "../src/commands/status.js"
import { launchBrowser, openFormPage } from "../src/forms/page.js"
import { FORM_READER_VERSION } from "../src/forms/rules.js"
import { urlIsTrusted } from "../src/forms/trust.js"
import { readEntries } from "../src/log.js"
import { saveProfile } from "../src/profile.js"
import { cleanPastedSecret } from "../src/prompt.js"
import { REPLY_TEXTS } from "../src/texts.js"
import { decodeQp, plainTransportFactory, startFakeSmtp } from "./support/fake-smtp.js"
import { PERSON, ROOT, provider, scriptedIo, tempHome } from "./support/helpers.js"

const FIXTURES = join(ROOT, "test", "fixtures", "forms")
const fixture = (name) => pathToFileURL(join(FIXTURES, name)).href
const FAST = { formWaitMs: 2_000, stepWaitMs: 1_500, waitForMs: 3_000 }
const PASSWORD = "app-password"

let smtp
before(async () => {
  smtp = await startFakeSmtp()
})
after(async () => {
  await smtp.close()
})

function mailProvider(slug, extra = {}) {
  return provider({ slug, name: `Provider ${slug}`, privacyEmail: `privacy@${slug}.example.net`, privacyEmailSourceUrl: `https://${slug}.example.net/privacy`, trustedDomains: [`${slug}.example.net`], ...extra })
}

/** The tool's local folder with a profile and its own small provider list. */
function home(t, providers) {
  const files = tempHome(t)
  saveProfile(files.profile, { ...PERSON, mail: smtp.settings() })
  writeFileSync(files.providers, JSON.stringify({ schemaVersion: 1, updated: "2099-01-01", license: "CC BY 4.0", source: "https://github.com/blits-ai/ai-data-removal", providers }))
  return files
}

/** A clock that moves when the tool waits, so no test really waits. */
function fakeClock(startIso) {
  let now = Date.parse(startIso)
  return {
    now: () => new Date(now),
    deps: { now: () => new Date(now), sleep: async (ms) => void (now += ms), random: () => 0.5 },
    advance: (ms) => void (now += ms),
  }
}

function answer(overrides) {
  return { mailbox: "INBOX", uid: 1, messageId: null, inReplyTo: null, references: [], from: { name: "", address: "" }, to: [PERSON.emails[0]], subject: "Re: your request", date: null, text: "", links: [], isBounce: false, failedRecipients: [], bounceReason: null, bouncedMessageId: null, autoSubmitted: false, ...overrides }
}

/** The request mail the tool sent to a provider, from sent.jsonl. */
const sentTo = (files, slug) => readEntries(files.sentLog).find((e) => e.slug === slug && e.status === "sent")

async function pass(files, clock, { flags = {}, env = { AI_DATA_REMOVAL_SMTP_PASSWORD: PASSWORD }, answers = [], seams = {} } = {}) {
  const { io, text } = scriptedIo(["y"])
  const asked = []
  const result = await autopilotCommand({
    io,
    files,
    flags: { yes: true, ...flags },
    env,
    now: clock.now,
    seams: {
      createTransport: await plainTransportFactory(),
      sendDeps: clock.deps,
      fetchInbox: async (options) => {
        asked.push(options)
        const list = typeof answers === "function" ? answers() : answers
        return list.filter((m) => options.isCandidate({ ...m, hasFailedRecipientsHeader: m.isBounce, contentType: "" }))
      },
      secretStore: memoryStore(),
      scheduler: fakeScheduler(),
      ai: null,
      ...seams,
    },
  })
  return { result, text: text(), asked }
}

function memoryStore(initial = {}) {
  const kept = new Map(Object.entries(initial))
  return {
    kept,
    kind: "keychain",
    describe: () => "the test keychain",
    available: async () => true,
    get: async (name) => kept.get(name) ?? null,
    set: async (name, value) => void kept.set(name, value),
    delete: async (name) => kept.delete(name),
  }
}

function fakeScheduler() {
  const jobs = []
  const removed = []
  return {
    jobs,
    removed,
    install: async (job) => {
      jobs.push(job)
      return { where: "/fake/LaunchAgents/job.plist", how: "The test scheduler starts it every hour." }
    },
    remove: async (label) => {
      removed.push(label)
      return jobs.length > 0
    },
    status: async () => ({ installed: jobs.length > 0, where: null }),
  }
}

test("passes without a browser: mails go out, answers are read once, a question gets the fixed text, a dead address is marked", async (t) => {
  const files = home(t, ["alpha", "beta", "gamma", "delta"].map((slug) => mailProvider(slug)))
  const clock = fakeClock("2026-12-11T09:00:00Z")
  const before = smtp.messages.length

  // Pass 1: the four requests go out, nothing has answered yet.
  const first = await pass(files, clock, { flags: { "no-forms": true } })
  assert.deepEqual([first.result.ran, first.result.sent, first.result.answers, first.result.waiting, first.result.mailsLeft], [true, 4, 0, 4, 0])
  assert.deepEqual(smtp.messages.slice(before).map((m) => m.to[0]), ["alpha", "beta", "gamma", "delta"].map((s) => `privacy@${s}.example.net`))
  assert.equal(first.asked.length, 1, "the mailbox is read once the first request is out")
  assert.deepEqual([first.asked[0].settings.host, first.asked[0].settings.port, first.asked[0].password], ["127.0.0.1", 993, PASSWORD])
  assert.ok(first.asked[0].since.getTime() < Date.parse("2026-12-11T09:00:00Z"), "from a day before the first request")

  // Pass 2, a day later: four kinds of answers, and one mail that is nobody's business.
  clock.advance(24 * 60 * 60 * 1000)
  const date = clock.now().toISOString()
  const answers = [
    answer({ uid: 1, messageId: "a1@alpha.example.net", inReplyTo: sentTo(files, "alpha").messageId, from: { name: "Alpha", address: "privacy@alpha.example.net" }, date, text: "Hello, your data has been deleted from our database." }),
    answer({ uid: 2, messageId: "b1@beta.example.net", inReplyTo: sentTo(files, "beta").messageId, from: { name: "Beta", address: "dpo@beta.example.net" }, subject: "Re: Erasure request [ticket 77]", date, text: "Before we go on, please send a copy of your passport to verify your identity." }),
    answer({ uid: 3, messageId: "g1@mail.example.org", from: { name: "Mail Delivery Subsystem", address: "mailer-daemon@mail.example.org" }, subject: "Delivery Status Notification (Failure)", date, isBounce: true, failedRecipients: ["privacy@gamma.example.net"], bounceReason: "550 5.1.1 The email account that you tried to reach does not exist", bouncedMessageId: sentTo(files, "gamma").messageId }),
    answer({ uid: 4, messageId: "d1@delta.example.net", inReplyTo: sentTo(files, "delta").messageId, from: { name: "Delta", address: "legal@delta.example.net" }, date, text: "We are unable to process your request, because we are not required to under our terms." }),
    answer({ uid: 5, messageId: "x1@shop.example.org", from: { name: "A shop", address: "news@shop.example.org" }, subject: "Our winter sale", date, text: "Your order has been deleted. Verify your identity." }),
  ]
  const mailsBefore = smtp.messages.length
  const second = await pass(files, clock, { flags: { "no-forms": true }, answers })
  assert.deepEqual([second.result.sent, second.result.answers, second.result.replies], [0, 4, 1])
  const inbox = readEntries(files.inboxLog)
  assert.deepEqual(inbox.map((e) => [e.slug, e.category, e.action, e.result, e.forPerson]), [
    ["alpha", "done", "none", null, false],
    ["beta", "needs_identity", "reply", "sent", false],
    ["gamma", "bounce", "mark_bounced", "marked", true],
    ["delta", "refused", "none", null, true],
  ])
  for (const line of readFileSync(files.inboxLog, "utf8").split("\n")) assert.ok(!line.includes("passport") && !line.includes("deleted from our database"), "the log keeps no text of an answer")

  // The one follow up: in the provider's own thread, to who answered, with the fixed text.
  const followUps = smtp.messages.slice(mailsBefore)
  assert.equal(followUps.length, 1)
  assert.deepEqual(followUps[0].to, ["dpo@beta.example.net"])
  assert.match(followUps[0].raw, /^Subject: Re: Erasure request \[ticket 77\]\r?$/m)
  assert.match(followUps[0].raw, /^In-Reply-To: <b1@beta\.example\.net>\r?$/m)
  const body = decodeQp(followUps[0].raw)
  assert.ok(body.includes(REPLY_TEXTS.needs_identity.gdpr[2].slice(0, 60)), "the fixed text, word for word")
  assert.ok(body.includes(PERSON.emails.join(", ")))

  // The dead address is marked, so no mail goes there again.
  assert.deepEqual(readEntries(files.sentLog).filter((e) => e.slug === "gamma").map((e) => [e.status, e.to]), [["sent", "privacy@gamma.example.net"], ["bounced", "privacy@gamma.example.net"]])
  assert.match(second.text, /So far: 1 closed \(removed or no data\), 0 acknowledged, 1 waiting for an answer, 0 still to send\./)
  assert.match(second.text, /Left for you:\n {2}Provider gamma: the address does not exist and the provider has no form\n {2}Provider delta: /)

  // Pass 3: the same mailbox again. Every answer was handled, so nothing happens twice.
  clock.advance(60 * 60 * 1000)
  const third = await pass(files, clock, { flags: { "no-forms": true }, answers })
  assert.deepEqual([third.result.sent, third.result.answers, third.result.replies], [0, 0, 0])
  assert.equal(smtp.messages.length, mailsBefore + 1)
  assert.equal(readEntries(files.inboxLog).length, 4)

  // Pass 4: the provider asks for proof again. It gets no second copy of the same text; that one is for the person.
  const again = answer({ uid: 6, messageId: "b2@beta.example.net", inReplyTo: sentTo(files, "beta").messageId, from: { name: "Beta", address: "dpo@beta.example.net" }, date: clock.now().toISOString(), text: "We still need a copy of your passport to verify your identity." })
  const fourth = await pass(files, clock, { flags: { "no-forms": true }, answers: [...answers, again] })
  assert.deepEqual([fourth.result.answers, fourth.result.replies], [1, 0])
  assert.equal(smtp.messages.length, mailsBefore + 1)
  assert.equal(readEntries(files.inboxLog).at(-1).forPerson, true)

  const runs = readEntries(files.runLog)
  assert.deepEqual(runs.map((r) => [r.command, r.sent, r.answers, r.stopped]), [["autopilot", 4, 0, null], ["autopilot", 0, 4, null], ["autopilot", 0, 0, null], ["autopilot", 0, 1, null]])

  // "status" tells the same story from the logs, without reading a mailbox.
  const status = scriptedIo([])
  await statusCommand({ io: status.io, files, flags: {}, env: {}, now: clock.now, seams: { scheduler: fakeScheduler() } })
  const shown = status.text()
  assert.match(shown, /Mails: 4 of 4 sent, 0 still to send/)
  assert.match(shown, /Answers read by the autopilot: 1 closed \(removed or no data\), 0 acknowledged, 0 waiting\./)
  assert.match(shown, /Left for you:\n {2}Provider beta: .*again, after the tool's answer\n {2}Provider gamma: the address does not exist and the provider has no form\n {2}Provider delta: /)
  assert.match(shown, /Last run: autopilot on 12 December 2026, 0 mails sent\./)
  assert.match(shown, /The autopilot is on, but no background job is planned/)
})

test("a dry run reads the answers and says what the tool would do; nothing is sent or written down", async (t) => {
  const files = home(t, ["alpha", "beta"].map((slug) => mailProvider(slug)))
  const clock = fakeClock("2026-12-11T09:00:00Z")
  await pass(files, clock, { flags: { "no-forms": true } })
  clock.advance(24 * 60 * 60 * 1000)
  const date = clock.now().toISOString()
  const answers = [
    answer({ uid: 1, messageId: "a1@alpha.example.net", inReplyTo: sentTo(files, "alpha").messageId, from: { name: "Alpha", address: "privacy@alpha.example.net" }, date, text: "Hello, your data has been deleted from our database." }),
    answer({ uid: 2, messageId: "b1@beta.example.net", inReplyTo: sentTo(files, "beta").messageId, from: { name: "Beta", address: "dpo@beta.example.net" }, date, text: "Before we go on, please send a copy of your passport to verify your identity." }),
  ]
  const logs = () => [files.sentLog, files.inboxLog, files.runLog].map((f) => (existsSync(f) ? readFileSync(f, "utf8") : ""))
  const before = logs()
  const mailsBefore = smtp.messages.length
  const dry = await pass(files, clock, { flags: { "dry-run": true }, answers })
  assert.equal(dry.result.answers, 2)
  assert.match(dry.text, /Provider alpha: done, the tool would do nothing: confirmed: your data is removed/)
  assert.match(dry.text, /Provider beta: needs_identity, the tool would send a fixed follow up \(needs_identity\): /)
  assert.match(dry.text, /Dry run: 2 answers read\. Nothing was sent, pressed or written down\./)
  assert.equal(smtp.messages.length, mailsBefore)
  assert.deepEqual(logs(), before)
  // The real pass after it still handles both answers.
  const real = await pass(files, clock, { flags: { "no-forms": true }, answers })
  assert.deepEqual([real.result.answers, real.result.replies], [2, 1])
})

test("a pass where the mailbox cannot be read still sends, and says why in the run log", async (t) => {
  const files = home(t, [mailProvider("alpha")])
  const clock = fakeClock("2026-12-11T09:00:00Z")
  const failing = Object.assign(new Error("Command failed"), { authenticationFailed: true, responseText: "Invalid credentials (Failure)" })
  const out = await pass(files, clock, {
    flags: { "no-forms": true },
    seams: {
      fetchInbox: async () => {
        throw failing
      },
    },
  })
  assert.deepEqual([out.result.sent, out.result.stopped], [1, "imap_auth"])
  assert.match(out.text, /The answers could not be read: The mailbox refused the login/)
  assert.equal(readEntries(files.runLog)[0].stopped, "imap_auth")
})

test("the first run asks once, keeps the password in the credential store, and the background runs ask nothing", async (t) => {
  const files = home(t, [mailProvider("alpha"), mailProvider("beta")])
  const clock = fakeClock("2026-12-11T09:00:00Z")
  const store = memoryStore()
  const scheduler = fakeScheduler()
  const seams = { createTransport: await plainTransportFactory(), sendDeps: clock.deps, fetchInbox: async () => [], secretStore: store, scheduler, ai: null }

  // A background run before the person ever said yes does nothing at all.
  const early = scriptedIo([])
  const before = smtp.messages.length
  assert.deepEqual(await autopilotCommand({ io: early.io, files, flags: { once: true }, env: {}, now: clock.now, seams }), { ran: false })
  assert.match(early.text(), /not switched on/)
  assert.equal(smtp.messages.length, before)

  // The person's own first run: the mailbox, the password (hidden), one yes. With --install nothing more is asked.
  const mine = scriptedIo(["y", PASSWORD, "y"])
  const first = await autopilotCommand({ io: mine.io, files, flags: { install: true, every: "30", "no-forms": true, only: "alpha" }, env: { OPENAI_API_KEY: "sk-test-key-for-the-fake-store" }, now: clock.now, seams })
  assert.deepEqual([first.ran, first.sent], [true, 1])
  assert.match(mine.text(), /Switch the autopilot on\?/)
  assert.ok(!mine.text().includes(PASSWORD), "the typed password is not echoed")
  assert.deepEqual([...store.kept], [["smtp-password:alex.examplestone@example.com", PASSWORD], ["openai-api-key", "sk-test-key-for-the-fake-store"]])
  assert.equal(scheduler.jobs.length, 1)
  const job = scheduler.jobs[0]
  assert.deepEqual([job.label, job.everyMinutes, job.logFile], [JOB_LABEL, 30, files.autopilotLog])
  assert.deepEqual(job.programArguments.slice(-4), ["autopilot", "--once", "--home", files.home])
  assert.ok(!JSON.stringify(job).includes(PASSWORD) && !JSON.stringify(job).includes("sk-test"), "the job holds no secret")
  assert.match(mine.text(), /The tool now runs on its own every 30 minutes\. The test scheduler starts it every hour\./)
  assert.deepEqual(JSON.parse(readFileSync(join(files.home, "autopilot.json"), "utf8")).on, true)
  for (const file of [files.profile, join(files.home, "autopilot.json"), files.runLog, files.sentLog]) assert.ok(!readFileSync(file, "utf8").includes(PASSWORD), `${file} holds no password`)
  assert.equal(existsSync(join(files.home, "autopilot.lock")), false, "the lock is given back")

  // The background run: no terminal, no environment. It finds the password itself and goes on where the last run stopped.
  const quiet = scriptedIo([])
  const second = await autopilotCommand({ io: quiet.io, files, flags: { once: true, "no-forms": true }, env: {}, now: clock.now, seams })
  assert.deepEqual([second.ran, second.sent], [true, 1])
  assert.deepEqual(readEntries(files.sentLog).map((e) => e.slug), ["alpha", "beta"])

  // While one run is busy, a second one stops before it sends anything.
  writeFileSync(join(files.home, "autopilot.lock"), JSON.stringify({ pid: 999_999, at: clock.now().toISOString() }))
  const busy = scriptedIo([])
  assert.deepEqual(await autopilotCommand({ io: busy.io, files, flags: { once: true }, env: {}, now: clock.now, seams: { ...seams, pidAlive: () => true } }), { ran: false, busy: true })
  // A lock of a run that is gone is taken over.
  const stale = scriptedIo([])
  assert.equal((await autopilotCommand({ io: stale.io, files, flags: { once: true, "no-forms": true }, env: {}, now: clock.now, seams: { ...seams, pidAlive: () => false } })).ran, true)

  // Switching it off removes the job and both secrets, and a background run then does nothing.
  const off = scriptedIo([])
  assert.deepEqual(await autopilotCommand({ io: off.io, files, flags: { uninstall: true }, env: {}, now: clock.now, seams }), { uninstalled: true })
  assert.deepEqual(scheduler.removed, [JOB_LABEL])
  assert.equal(store.kept.size, 0)
  const later = scriptedIo([])
  assert.deepEqual(await autopilotCommand({ io: later.io, files, flags: { once: true }, env: {}, now: clock.now, seams }), { ran: false })
})

test("the guided run offers the autopilot after the preview, and one yes starts it and plans the background job", async (t) => {
  const files = home(t, [mailProvider("alpha"), mailProvider("beta")])
  const clock = fakeClock("2026-12-11T09:00:00Z")
  const store = memoryStore()
  const scheduler = fakeScheduler()
  // Change your details? no. Autopilot? yes. Use this mailbox? yes. The password, hidden. Switch it on? yes.
  const { io, text } = scriptedIo(["n", "y", "y", PASSWORD, "y"])
  const before = smtp.messages.length
  await guidedCommand({ io, files, flags: { "no-forms": true }, env: {}, now: clock.now, seams: { createTransport: await plainTransportFactory(), sendDeps: clock.deps, fetchInbox: async () => [], secretStore: store, scheduler, ai: null } })
  assert.match(text(), /Let the tool do it all \(autopilot\)\?/)
  assert.equal(smtp.messages.length, before + 2)
  assert.equal(store.kept.get("smtp-password:alex.examplestone@example.com"), PASSWORD)
  assert.equal(scheduler.jobs.length, 1)
  assert.match(text(), /The tool now runs on its own every 60 minutes/)
  assert.ok(!text().includes("Step 4 of 4"), "no step by step questions after the autopilot took over")
})

test("a background run without a kept password does nothing and writes down why", async (t) => {
  const files = home(t, [mailProvider("alpha")])
  const clock = fakeClock("2026-12-11T09:00:00Z")
  writeFileSync(join(files.home, "autopilot.json"), JSON.stringify({ on: true, at: clock.now().toISOString() }))
  const { io, text } = scriptedIo([])
  const before = smtp.messages.length
  const out = await autopilotCommand({ io, files, flags: { once: true }, env: {}, now: clock.now, seams: { createTransport: await plainTransportFactory(), secretStore: memoryStore(), scheduler: fakeScheduler() } })
  assert.deepEqual(out, { ran: false })
  assert.match(text(), /No app password is kept for this mailbox/)
  assert.equal(smtp.messages.length, before)
  assert.equal(readEntries(files.runLog)[0].stopped, "no_password")
})

test("a wrong password stops before anything is sent or kept", async (t) => {
  const files = home(t, [mailProvider("alpha")])
  const clock = fakeClock("2026-12-11T09:00:00Z")
  const store = memoryStore()
  const { io, text } = scriptedIo(["y", "not-the-password", "y"])
  const before = smtp.messages.length
  const out = await autopilotCommand({ io, files, flags: { install: true }, env: {}, now: clock.now, seams: { createTransport: await plainTransportFactory(), secretStore: store, scheduler: fakeScheduler(), sendDeps: clock.deps } })
  assert.equal(out.ran, false)
  assert.equal(out.stoppedBy.kind, "auth")
  assert.match(text(), /refused the login/)
  assert.equal(store.kept.size, 0)
  assert.equal(smtp.messages.length, before)
  assert.equal(existsSync(join(files.home, "autopilot.json")), false)
})

test("a refused password is asked again, and the one that works is the one kept", async (t) => {
  const files = home(t, [mailProvider("alpha")])
  const clock = fakeClock("2026-12-11T09:00:00Z")
  const store = memoryStore()
  // Use this mailbox? yes. A slip while pasting, then the real one.
  const { io, text } = scriptedIo(["y", "not-the-password", PASSWORD])
  const out = await autopilotCommand({ io, files, flags: { install: true, yes: true, "no-forms": true }, env: {}, now: clock.now, seams: { createTransport: await plainTransportFactory(), secretStore: store, scheduler: fakeScheduler(), sendDeps: clock.deps, fetchInbox: async () => [], ai: null } })
  assert.deepEqual([out.ran, out.sent], [true, 1])
  assert.match(text(), /refused the login/)
  assert.match(text(), /try 2 of 3/)
  assert.equal(store.kept.get("smtp-password:alex.examplestone@example.com"), PASSWORD)
  assert.ok(!text().includes("not-the-password") && !text().includes(PASSWORD), "no typed password is echoed")
  assert.equal(readEntries(files.runLog).some((e) => e.stopped === "auth"), false)
})

test("a kept password that is no longer accepted is asked again and replaced", async (t) => {
  const files = home(t, [mailProvider("alpha")])
  const clock = fakeClock("2026-12-11T09:00:00Z")
  const store = memoryStore({ "smtp-password:alex.examplestone@example.com": "deleted-at-the-provider" })
  const seams = { createTransport: await plainTransportFactory(), secretStore: store, scheduler: fakeScheduler(), sendDeps: clock.deps, fetchInbox: async () => [], ai: null }
  // Use this mailbox? yes. The new password. No question about keeping it: it replaces the old one.
  const mine = scriptedIo(["y", PASSWORD])
  const out = await autopilotCommand({ io: mine.io, files, flags: { yes: true, "no-forms": true }, env: {}, now: clock.now, seams })
  assert.deepEqual([out.ran, out.sent], [true, 1])
  assert.match(mine.text(), /no longer accepted/)
  assert.equal(store.kept.get("smtp-password:alex.examplestone@example.com"), PASSWORD)

  // A background pass never asks: with a refused kept password it stops and writes down why.
  store.kept.set("smtp-password:alex.examplestone@example.com", "deleted-again")
  const quiet = scriptedIo([PASSWORD])
  const second = await autopilotCommand({ io: quiet.io, files, flags: { once: true }, env: {}, now: clock.now, seams })
  assert.equal(second.stoppedBy.kind, "auth")
  assert.ok(!quiet.text().includes("App password for"))
  assert.equal(readEntries(files.runLog).at(-1).stopped, "auth")
})

test("an app password pasted with the spaces of the web page, visible or not, logs in", async (t) => {
  const own = await startFakeSmtp({ password: "abcdefghijklmnop" })
  t.after(() => own.close())
  const files = tempHome(t)
  saveProfile(files.profile, { ...PERSON, mail: own.settings() })
  writeFileSync(files.providers, JSON.stringify({ schemaVersion: 1, updated: "2099-01-01", license: "CC BY 4.0", source: "https://github.com/blits-ai/ai-data-removal", providers: [mailProvider("alpha")] }))
  const clock = fakeClock("2026-12-11T09:00:00Z")
  const store = memoryStore()
  const { io } = scriptedIo(["y", "\u200babcd\u00a0efgh\u00a0ijkl mnop\u00a0"])
  const out = await autopilotCommand({ io, files, flags: { install: true, yes: true, "no-forms": true }, env: {}, now: clock.now, seams: { createTransport: await plainTransportFactory(), secretStore: store, scheduler: fakeScheduler(), sendDeps: clock.deps, fetchInbox: async () => [], ai: null } })
  assert.deepEqual([out.ran, out.sent], [true, 1])
  assert.equal(store.kept.get("smtp-password:alex.examplestone@example.com"), "abcdefghijklmnop")
})

test("a pasted secret loses what nobody sees, and nothing else", () => {
  assert.equal(cleanPastedSecret("abcd efgh ijkl mnop"), "abcdefghijklmnop")
  assert.equal(cleanPastedSecret("abcd\u00a0efgh\u202fijkl  mnop\r"), "abcdefghijklmnop")
  assert.equal(cleanPastedSecret("\u001b[200~abcd-efgh-ijkl-mnop\u001b[201~"), "abcd-efgh-ijkl-mnop")
  assert.equal(cleanPastedSecret("  my own pass phrase  "), "my own pass phrase")
  assert.equal(cleanPastedSecret("sk-proj\u200b-Abc123\ufeff"), "sk-proj-Abc123")
  assert.equal(cleanPastedSecret(undefined), "")
})

test("with a browser: form only providers, a provider that asks for its form, a dead address with a form, and a confirmation link", async (t) => {
  let launched
  try {
    launched = await launchBrowser({ headless: true })
  } catch (err) {
    return t.skip(`no Chrome or Edge: ${err.message}`)
  }
  t.after(() => launched.browser.close())
  const form = (slug) => ({ formUrl: `https://privacy.${slug}.example.net/opt-out`, formSourceUrl: `https://${slug}.example.net/privacy` })
  const files = home(t, [
    mailProvider("alpha"),
    mailProvider("epsilon", { channel: "both", ...form("epsilon") }),
    mailProvider("eta"),
    mailProvider("theta", { channel: "both", ...form("theta") }),
    mailProvider("zeta", { channel: "form", privacyEmail: null, privacyEmailSourceUrl: null, ...form("zeta") }),
    mailProvider("kappa", { channel: "form", privacyEmail: null, privacyEmailSourceUrl: null, hasCaptcha: true, ...form("kappa") }),
  ])
  const clock = fakeClock("2026-12-11T09:00:00Z")

  // Every visit goes to a local fixture; what each page received is read before its tab closes.
  const visits = []
  const openPage = async (context, isTrusted, hooks) => {
    const fp = await openFormPage(context, isTrusted, hooks)
    const goto = fp.goto.bind(fp)
    let visit = null
    fp.goto = (url) => {
      const name = url.includes("/verify") ? "confirm-button.html" : url.includes("kappa") ? "opt-out-recaptcha.html" : "opt-out-email-only.html"
      visit = { url, name }
      visits.push(visit)
      return goto(fixture(name))
    }
    const close = fp.close.bind(fp)
    fp.close = async () => {
      if (visit) visit.seen = await fp.page.evaluate("({ sent: (window.__submissions || []).map((s) => s.email), confirmed: window.__confirmed || 0 })").catch(() => null)
      await close()
    }
    return fp
  }
  const ai = {
    name: "openai",
    model: "mock",
    async proposeFieldMapping({ form: described }) {
      return { fields: described.fields.map((f) => ({ field_id: f.id, action: /email/i.test(f.label) ? "fill" : "leave_empty", profile_field: /email/i.test(f.label) ? "email" : null, option_value: null })) }
    },
    // The answers: the same words the rules know, so the model agrees with them here.
    async classifyReply() {
      throw new Error("the rules decide in this test")
    },
  }
  const seams = { launchBrowser: async () => launched, openPage, ai, trustRule: (url, trusted) => url.startsWith("file:") || urlIsTrusted(url, trusted), timing: FAST }
  // The shared browser is closed by this test, not by each pass.
  const keepOpen = { ...launched, browser: { close: async () => undefined } }
  seams.launchBrowser = async () => keepOpen

  // Pass 1: four mails, and the two form only providers. One form is sent for each address; the captcha one is left.
  const first = await pass(files, clock, { seams })
  assert.deepEqual([first.result.sent, first.result.formsSent], [4, 1])
  assert.deepEqual(visits.map((v) => [new URL(v.url).hostname, v.seen.sent]), [
    ["privacy.zeta.example.net", [PERSON.emails[0]]],
    ["privacy.zeta.example.net", [PERSON.emails[1]]],
    ["privacy.kappa.example.net", []],
  ])
  assert.deepEqual(readEntries(files.formsLog).map((e) => [e.slug, e.outcome, e.reason, e.emails.length]), [["zeta", "submitted", "submitted", 2], ["kappa", "not_submitted", "captcha", 0]])
  assert.match(first.text, /Left for you:\n {2}Provider kappa: the web form is for you: the form has a bot check that asks for an answer; the tool never answers one/)

  // Pass 2: epsilon asks for its form, eta mails a confirmation link, theta's address is dead.
  clock.advance(24 * 60 * 60 * 1000)
  const date = clock.now().toISOString()
  visits.length = 0
  const answers = [
    answer({ uid: 1, messageId: "e1@epsilon.example.net", inReplyTo: sentTo(files, "epsilon").messageId, from: { name: "Epsilon", address: "privacy@epsilon.example.net" }, date, text: "Thanks. To remove your data, please submit our opt out form in the privacy center." }),
    answer({ uid: 2, messageId: "h1@eta.example.net", from: { name: "Eta", address: "no-reply@eta.example.net" }, subject: "Confirm your removal request", date, text: "Please confirm your request with the button below.", links: [{ url: "https://eta.example.net/unsubscribe-news", text: "Newsletter settings" }, { url: "https://eta.example.net/verify?token=abc123", text: "Confirm my request" }] }),
    answer({ uid: 3, messageId: "t1@mail.example.org", from: { name: "Mail Delivery Subsystem", address: "mailer-daemon@mail.example.org" }, subject: "Undeliverable", date, isBounce: true, failedRecipients: ["privacy@theta.example.net"], bounceReason: "550 5.1.1 user unknown", bouncedMessageId: sentTo(files, "theta").messageId }),
  ]
  const mailsBefore = smtp.messages.length
  const second = await pass(files, clock, { seams, answers })
  assert.deepEqual([second.result.answers, second.result.linksConfirmed, second.result.formsSent, second.result.replies], [3, 1, 2, 0])
  assert.equal(smtp.messages.length, mailsBefore, "no follow up mail was needed")
  assert.deepEqual(readEntries(files.inboxLog).map((e) => [e.slug, e.category, e.action, e.result, e.forPerson]), [
    ["epsilon", "use_form", "send_form", "queued", false],
    ["eta", "verify_link", "open_link", "confirmed", false],
    ["theta", "bounce", "mark_bounced", "marked", false],
  ])
  assert.deepEqual(visits.map((v) => [new URL(v.url).hostname, v.name, v.seen.sent, v.seen.confirmed]), [
    ["eta.example.net", "confirm-button.html", [], 1],
    ["privacy.epsilon.example.net", "opt-out-email-only.html", [PERSON.emails[0]], 0],
    ["privacy.epsilon.example.net", "opt-out-email-only.html", [PERSON.emails[1]], 0],
    ["privacy.theta.example.net", "opt-out-email-only.html", [PERSON.emails[0]], 0],
    ["privacy.theta.example.net", "opt-out-email-only.html", [PERSON.emails[1]], 0],
  ])
  assert.equal(visits[0].url, "https://eta.example.net/verify?token=abc123", "the confirm link, not the newsletter link")

  // Pass 3: nothing new. No form is sent twice, and the captcha form is not tried again the next hour.
  clock.advance(60 * 60 * 1000)
  visits.length = 0
  const third = await pass(files, clock, { seams, answers })
  assert.deepEqual([third.result.answers, third.result.formsSent], [0, 0])
  assert.deepEqual(visits, [])
})

test("when the form a provider asks for cannot be sent, the tool answers that the mail stands", async (t) => {
  let launched
  try {
    launched = await launchBrowser({ headless: true })
  } catch (err) {
    return t.skip(`no Chrome or Edge: ${err.message}`)
  }
  t.after(() => launched.browser.close())
  const files = home(t, [mailProvider("lambda", { channel: "both", hasCaptcha: true, formUrl: "https://privacy.lambda.example.net/opt-out", formSourceUrl: "https://lambda.example.net/privacy" })])
  const clock = fakeClock("2026-12-11T09:00:00Z")
  const openPage = async (context, isTrusted, hooks) => {
    const fp = await openFormPage(context, isTrusted, hooks)
    const goto = fp.goto.bind(fp)
    fp.goto = () => goto(fixture("opt-out-recaptcha.html"))
    return fp
  }
  const ai = { name: "openai", model: "mock", proposeFieldMapping: async ({ form }) => ({ fields: form.fields.map((f) => ({ field_id: f.id, action: "fill", profile_field: "email", option_value: null })) }), classifyReply: async () => Promise.reject(new Error("rules")) }
  const seams = { launchBrowser: async () => ({ ...launched, browser: { close: async () => undefined } }), openPage, ai, trustRule: (url, trusted) => url.startsWith("file:") || urlIsTrusted(url, trusted), timing: FAST }
  await pass(files, clock, { seams })
  clock.advance(24 * 60 * 60 * 1000)
  const mailsBefore = smtp.messages.length
  const answers = [answer({ uid: 1, messageId: "l1@lambda.example.net", inReplyTo: sentTo(files, "lambda").messageId, from: { name: "Lambda", address: "privacy@lambda.example.net" }, date: clock.now().toISOString(), text: "Please use our web form to submit this request." })]
  const out = await pass(files, clock, { seams, answers })
  assert.deepEqual([out.result.answers, out.result.formsSent, out.result.replies], [1, 0, 1])
  const sent = smtp.messages.slice(mailsBefore)
  assert.deepEqual(sent.map((m) => m.to[0]), ["privacy@lambda.example.net"])
  assert.ok(decodeQp(sent[0].raw).includes(REPLY_TEXTS.use_form.gdpr[2].slice(0, 60)))
  assert.deepEqual(readEntries(files.inboxLog).map((e) => [e.action, e.replyKind, e.result]), [["send_form", null, "queued"], ["reply", "use_form", "sent"]])
  // The same answer read again leads to no second mail.
  const again = await pass(files, clock, { seams, answers })
  assert.equal(again.result.replies, 0)
  assert.equal(smtp.messages.length, mailsBefore + 1)
})

test("a form only provider that took the request up by mail is not left for the person", (t) => {
  const files = home(t, ["kappa", "sigma"].map((slug) => mailProvider(slug, { channel: "form", hasCaptcha: true, formUrl: `https://${slug}.example.net/opt-out`, formSourceUrl: `https://${slug}.example.net/privacy` })))
  const at = "2026-12-15T10:00:00.000Z"
  const lines = (entries) => entries.map((e) => JSON.stringify(e)).join("\n") + "\n"
  writeFileSync(files.formsLog, lines(["kappa", "sigma"].map((slug) => ({ slug, outcome: "not_submitted", auto: true, reason: "captcha", detail: "the form has a bot check", at }))))
  writeFileSync(files.inboxLog, lines([{ key: "k1", slug: "kappa", category: "acknowledged", action: "none", forPerson: false, note: "received, their answer follows", at }]))
  const { io } = scriptedIo([])
  const out = summarize({ io, files, flags: {}, env: {}, now: () => new Date(at) }, { ...PERSON, mail: smtp.settings() })
  assert.deepEqual(out.needsYou.map((n) => n.slug), ["sigma"])
  assert.equal(out.acknowledged, 1)
})

test("a form is tried again only when that can help", () => {
  const now = new Date("2026-12-11T12:00:00Z")
  const ago = (hours) => new Date(now.getTime() - hours * 3_600_000).toISOString()
  assert.equal(shouldTryForm(undefined, now), true)
  assert.equal(shouldTryForm({ outcome: "submitted", auto: true, at: ago(1000) }, now), false)
  assert.equal(shouldTryForm({ outcome: "sent_unconfirmed", auto: true, at: ago(1000) }, now), false)
  assert.equal(shouldTryForm({ outcome: "submitted", method: "manual", at: ago(1) }, now), false, "a form the person sent")
  assert.equal(shouldTryForm({ outcome: "not_submitted", at: ago(1) }, now), true, "the person said no in the guided step; the autopilot may try")
  const reader = FORM_READER_VERSION
  assert.equal(shouldTryForm({ outcome: "not_submitted", auto: true, reader, reason: "error", at: ago(2) }, now), false)
  assert.equal(shouldTryForm({ outcome: "not_submitted", auto: true, reader, reason: "error", at: ago(25) }, now), true)
  assert.equal(shouldTryForm({ outcome: "not_submitted", auto: true, reader, reason: "captcha", at: ago(25) }, now), false)
  assert.equal(shouldTryForm({ outcome: "not_submitted", auto: true, reader, reason: "captcha", at: ago(15 * 24) }, now), true)
  assert.equal(shouldTryForm({ outcome: "not_submitted", auto: true, reason: "no_fields", at: ago(1) }, now), true, "a form an older reader could not read is tried again at once")
  const missing = { outcome: "not_submitted", auto: true, reader, reason: "missing", at: ago(5) }
  assert.equal(shouldTryForm(missing, now, new Date(ago(6))), false, "the profile is older than the try")
  assert.equal(shouldTryForm(missing, now, new Date(ago(1))), true, "the person added a detail since")
  assert.equal(shouldTryForm({ outcome: "submitted", auto: true, at: ago(1) }, now), false, "a form that went out is never sent again, whatever reader sent it")
})

test("the background command, the secret name and the lock", (t) => {
  const direct = backgroundCommand("/Users/someone/.ai-data-removal", "/opt/node/bin/node", "/Users/someone/tools/ai-data-removal/")
  assert.deepEqual(direct.programArguments, ["/opt/node/bin/node", "/Users/someone/tools/ai-data-removal/bin/ai-data-removal.js", "autopilot", "--once", "--home", "/Users/someone/.ai-data-removal"])
  assert.match(direct.env.PATH, /^\/opt\/node\/bin[:;]/)
  // Started through npx, the tool lives in a cache npm may clean: the job starts it through npx again.
  const viaNpx = backgroundCommand("/Users/someone/.ai-data-removal", "/opt/node/bin/node", "/Users/someone/.npm/_npx/abc123/node_modules/ai-data-removal/")
  assert.deepEqual(viaNpx.programArguments.slice(1), ["--yes", "github:blits-ai/ai-data-removal", "autopilot", "--once", "--home", "/Users/someone/.ai-data-removal"])
  assert.match(viaNpx.programArguments[0], /^\/opt\/node\/bin\/npx/)

  assert.equal(passwordSecretName({ user: "Alex.Examplestone@Example.com" }), "smtp-password:alex.examplestone@example.com")
  assert.match(passwordSecretName({ user: "odd user'name" }), /^smtp-password:[0-9a-f]{32}$/)

  const { home: dir } = tempHome(t)
  const lock = join(dir, "autopilot.lock")
  const now = new Date("2026-12-11T12:00:00Z")
  assert.equal(takeLock(lock, now), true)
  assert.equal(takeLock(lock, now), true, "the same process may take its own lock again")
  writeFileSync(lock, JSON.stringify({ pid: 999_999, at: now.toISOString() }))
  assert.equal(takeLock(lock, now, () => true), false)
  assert.equal(takeLock(lock, new Date(now.getTime() + 25 * 3_600_000), () => true), true, "a lock older than a day is taken over")
})

test("a provider the person closed before its mail went out gets no mail", async (t) => {
  const files = home(t, ["alpha", "beta"].map((slug) => mailProvider(slug)))
  const clock = fakeClock("2026-12-17T09:00:00Z")
  writeFileSync(files.inboxLog, JSON.stringify({ key: "person:beta:1", slug: "beta", provider: "Provider beta", category: "done", by: "person", forPerson: false, note: "closed by you", at: "2026-12-17T08:00:00.000Z" }) + "\n")
  const { result } = await pass(files, clock, { flags: { "no-forms": true } })
  assert.equal(result.sent, 1)
  assert.ok(sentTo(files, "alpha"))
  assert.equal(sentTo(files, "beta"), undefined)
  const { io, text } = scriptedIo([])
  await statusCommand({ io, files, flags: {}, env: {}, now: clock.now, seams: { scheduler: fakeScheduler() } })
  assert.match(text(), /Mails: 1 of 1 sent, 0 still to send/)
})
