// The commands as a person runs them: setup, list, preview, status and
// update-data, in a temporary local folder. No network: update-data gets a
// mocked fetch.

import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"
import { main } from "../src/cli.js"
import { oneMonthAfter } from "../src/commands/status.js"
import { DATA_URL } from "../src/commands/update-data.js"
import { appendEntry } from "../src/log.js"
import { loadProfile, saveProfile } from "../src/profile.js"
import { PERSON, ROOT, US_PERSON, scriptedIo, tempHome } from "./support/helpers.js"

const BIN = join(ROOT, "bin", "ai-data-removal.js")
const run = (args) => spawnSync(process.execPath, [BIN, ...args], { encoding: "utf8", env: { ...process.env, AI_DATA_REMOVAL_HOME: join(ROOT, ".tmp", "tests", "unused-home") } })

test("help, version and usage errors", () => {
  const help = run(["--help"])
  assert.equal(help.status, 0)
  assert.match(help.stdout, /Usage: ai-data-removal \[command\]/)
  assert.doesNotMatch(help.stdout, /[–—]/)
  assert.equal(run(["--version"]).stdout.trim(), JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")).version)
  assert.equal(run(["frobnicate"]).status, 2)
  assert.equal(run(["list", "--no-such-flag"]).status, 2)
})

test("list filters by channel, country and text", () => {
  const forms = run(["list", "--channel", "form"])
  assert.equal(forms.status, 0)
  assert.match(forms.stdout, /19 of 264 providers/)
  const search = run(["list", "--search", "zoominfo"])
  assert.match(search.stdout, /ZoomInfo/)
  const de = run(["list", "--country", "Germany", "--json"])
  const parsed = JSON.parse(de.stdout)
  assert.ok(parsed.length > 5 && parsed.every((p) => p.countryCode === "DE"))
})

test("setup asks the details and saves a profile only this user can read", async (t) => {
  const files = tempHome(t)
  const { io, text } = scriptedIo([
    "Alex",
    "Examplestone",
    "alex.examplestone@example.com, not an address",
    "ALEX.examplestone@example.com, alex@example.org",
    "Atlantis",
    "the netherlands",
    "Germany",
    "linkedin.com/in/x",
    "https://www.linkedin.com/in/alex-examplestone-synthetic",
    "",
    "none",
  ])
  const code = await main(["setup", "--home", files.home], { io })
  assert.equal(code, 0, text())
  const profile = loadProfile(files.profile)
  assert.deepEqual(profile, {
    version: 1,
    firstName: "Alex",
    lastName: "Examplestone",
    emails: ["alex.examplestone@example.com", "alex@example.org"],
    countryCode: "NL",
    workCountryCodes: ["DE"],
    linkedinUrl: "https://www.linkedin.com/in/alex-examplestone-synthetic",
    company: null,
    phone: null,
    mail: null,
  })
  assert.match(text(), /Not an email address: not an address/)
  assert.match(text(), /That country is not known/)
  assert.match(text(), /It never saves a password or an API key/)
  if (process.platform !== "win32") assert.equal(statSync(files.profile).mode & 0o777, 0o600)
})

test("preview writes every mail as .eml and a readable copy, and sends nothing", async (t) => {
  const files = tempHome(t)
  saveProfile(files.profile, US_PERSON)
  const { io, text } = scriptedIo([])
  assert.equal(await main(["preview", "--home", files.home], { io }), 0)
  const names = readdirSync(files.previewDir)
  const emls = names.filter((n) => n.endsWith(".eml"))
  const count = Number(text().match(/(\d+) mails from your own mailbox/)[1])
  assert.equal(emls.length, count)
  assert.ok(names.includes("mails.txt") && names.includes("forms.txt"))
  assert.match(text(), /Nothing was sent/)
  const readable = readFileSync(join(files.previewDir, "mails.txt"), "utf8")
  assert.match(readable, /^From: Alex Examplestone <alex\.examplestone@example\.com>$/m)
  assert.doesNotMatch(readable, /\{[a-z_]+\}/)
  assert.ok(!existsSync(files.sentLog), "no log: nothing was sent")
  // A second preview replaces the first.
  assert.equal(await main(["preview", "--home", files.home], { io: scriptedIo([]).io }), 0)
  assert.equal(readdirSync(files.previewDir).filter((n) => n.endsWith(".eml")).length, count)
})

test("status reads the logs: sent, due dates, refused, forms, still to do", async (t) => {
  const files = tempHome(t)
  saveProfile(files.profile, PERSON)
  appendEntry(files.sentLog, { status: "sent", test: true, slug: "test", to: "alex@example.org", at: "2026-12-01T09:00:00.000Z" })
  appendEntry(files.sentLog, { status: "sent", slug: "apollo-io", provider: "Apollo.io", to: "privacy@apollo.io", messageId: "<a@example.com>", at: "2026-11-02T09:00:00.000Z" })
  appendEntry(files.sentLog, { status: "sent", slug: "lusha", provider: "Lusha", to: "privacy@lusha.com", messageId: "<b@example.com>", at: "2026-12-09T09:00:00.000Z" })
  appendEntry(files.sentLog, { status: "refused", slug: "6sense", to: "datasubjectrequests@6sense.com", at: "2026-12-09T09:01:00.000Z" })
  appendEntry(files.formsLog, { slug: "zoominfo", provider: "ZoomInfo", outcome: "submitted", method: "manual", at: "2026-12-09T10:00:00.000Z" })
  appendEntry(files.formsLog, { slug: "surfe", provider: "Surfe", outcome: "skipped", method: "recipe", at: "2026-12-09T10:05:00.000Z" })
  const { io, text } = scriptedIo([])
  assert.equal(await main(["status", "--home", files.home], { io, now: () => new Date("2026-12-10T12:00:00Z") }), 0)
  const out = text()
  assert.match(out, /Mails: 2 of \d+ sent, \d+ still to send, 1 refused/)
  assert.match(out, /Apollo\.io <privacy@apollo\.io> on 2 November 2026, answer due by 2 December 2026 \(passed\)/)
  assert.match(out, /Lusha <privacy@lusha\.com> on 9 December 2026, answer due by 9 January 2027\n/)
  assert.match(out, /6sense <datasubjectrequests@6sense\.com>/)
  assert.match(out, /ZoomInfo on 9 December 2026/)
  assert.match(out, /form of Surfe \(last time: skipped\)/)
  assert.match(out, /Answers arrive in your own inbox\. "ai-data-removal autopilot" reads them for you\./)
  assert.equal(oneMonthAfter(new Date("2026-01-31T10:00:00Z")).toISOString().slice(0, 10), "2026-02-28")
})

test("update-data saves a valid newer list and refuses a broken one", async (t) => {
  const files = tempHome(t)
  const current = JSON.parse(readFileSync(join(ROOT, "data", "providers.json"), "utf8"))
  const newer = { ...current, updated: "2027-01-15" }
  const calls = []
  const fetchOk = async (url) => {
    calls.push(url)
    return new Response(JSON.stringify(newer), { status: 200 })
  }
  const ok = scriptedIo([])
  assert.equal(await main(["update-data", "--home", files.home], { io: ok.io, seams: { fetch: fetchOk } }), 0)
  assert.deepEqual(calls, [DATA_URL])
  assert.equal(JSON.parse(readFileSync(files.providers, "utf8")).updated, "2027-01-15")
  const list = scriptedIo([])
  await main(["list", "--home", files.home, "--search", "apollo"], { io: list.io })
  assert.match(list.text(), /List of 2027-01-15 \(updated copy\)/)

  const broken = { ...newer, updated: "2027-02-01", providers: [{ slug: "x" }] }
  const bad = scriptedIo([])
  assert.equal(await main(["update-data", "--home", files.home], { io: bad.io, seams: { fetch: async () => new Response(JSON.stringify(broken)) } }), 1)
  assert.match(bad.text(), /did not pass the checks, so nothing was changed/)
  assert.equal(JSON.parse(readFileSync(files.providers, "utf8")).updated, "2027-01-15")
})

test("commands that need a profile say how to make one", async (t) => {
  const files = tempHome(t)
  const { io, text } = scriptedIo([])
  assert.equal(await main(["preview", "--home", files.home], { io }), 1)
  assert.match(text(), /Run "ai-data-removal setup" first/)
})

test("handled notes what the person did, for a mail provider and for a form, and --closed closes it", async (t) => {
  const files = tempHome(t)
  saveProfile(files.profile, { ...PERSON })
  const plan = JSON.parse(run(["list", "--channel", "form", "--json"]).stdout)
  const form = plan.find((p) => p.slug === "zoominfo")
  assert.ok(form, "ZoomInfo takes only a form")
  const at = new Date("2026-12-15T10:00:00.000Z")
  appendEntry(files.sentLog, { status: "sent", slug: "lusha", provider: "Lusha", to: "x@example.net", at: at.toISOString() })
  appendEntry(files.inboxLog, { key: "1", slug: "lusha", category: "other", forPerson: true, note: "an answer the tool could not place", at: at.toISOString() })
  appendEntry(files.formsLog, { slug: "zoominfo", outcome: "not_submitted", auto: true, reason: "captcha", detail: "a bot check", at: at.toISOString() })
  const now = () => new Date("2026-12-15T11:00:00.000Z")
  const go = async (args) => {
    const { io, text } = scriptedIo([])
    const code = await main([...args, "--home", files.home], { io, now, seams: { scheduler: { status: async () => ({ installed: false }) } } })
    return { code, out: text() }
  }
  const left = (out) => out.split("Left for you:")[1]?.split("\n\n")[0] ?? ""

  const before = left((await go(["status"])).out)
  assert.match(before, /Lusha: an answer the tool could not place/)
  assert.match(before, /ZoomInfo: the web form is for you/)

  assert.equal((await go(["handled"])).code, 1, "it needs to know which providers")
  assert.equal((await go(["handled", "--only", "no-such-provider"])).code, 1)
  const noted = await go(["handled", "--only", "lusha,zoominfo"])
  assert.equal(noted.code, 0, noted.out)
  assert.match(noted.out, /2 providers noted\. Nothing was sent\./)
  const after = (await go(["status"])).out
  assert.doesNotMatch(left(after), /Lusha|ZoomInfo/)
  assert.match(after, /Lusha: handled by you, their answer follows/)

  assert.equal((await go(["handled", "--only", "lusha", "--closed"])).code, 0)
  const end = (await go(["status"])).out
  assert.match(end, /Answers read by the autopilot: 1 closed/)
  assert.match(end, /Lusha: closed by you/)
})
