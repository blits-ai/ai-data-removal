// Reading the mailbox over IMAP. fetchInbox runs against a fake ImapFlow
// client handed in through the `connect` option, and once against the real
// ImapFlow client talking to a scripted IMAP server in memory (its `transport`
// option), so the commands on the wire are checked too. No test opens a
// network connection, and every person, company and mailbox is made up.

import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { Duplex } from "node:stream"
import { test } from "node:test"
import { ImapFlow } from "imapflow"
import { simpleParser } from "mailparser"
import { IMAP_PRESETS, createImapClient, explainImapError, fetchInbox, imapClientOptions, imapSettingsFor } from "../src/inbox/imap.js"
import { parseHeaderBlock } from "../src/inbox/parse.js"

const FIXTURES = new URL("./fixtures/inbox/", import.meta.url)
const PASSWORD = "app-password-123"
const SETTINGS = Object.freeze({ host: "imap.example.net", port: 993, secure: true, user: "alex.examplestone@example.net" })
const SINCE = new Date("2026-12-10T09:00:00Z")

// The Message-IDs of the requests the tool sent, and the vendors written to.
const SENT = new Set(["a7c3e1f0-1b2c-4d5e-8f90-0a1b2c3d4e5f@example.com", "c4f1a2b3-7d8e-4f90-a1b2-c3d4e5f6a7b8@example.com", "early-1@example.com"])
const VENDOR_DOMAINS = ["prospectly.example"]

function matchesARequest(header) {
  return (
    header.hasFailedRecipientsHeader ||
    [header.inReplyTo, ...header.references].some((id) => SENT.has(id)) ||
    VENDOR_DOMAINS.some((domain) => header.from.address.endsWith(`@${domain}`))
  )
}

function fixture(name) {
  return readFileSync(new URL(name, FIXTURES), "utf8")
}

function personalMail(subject, from, date, id) {
  return `From: ${from}\nTo: alex.examplestone@example.com\nSubject: ${subject}\nDate: ${date}\nMessage-ID: <${id}>\n\nSee you at eight.\n`
}

// One stored mail as the server keeps it, with the envelope ImapFlow would give.
async function stored(uid, raw, arrived) {
  const parsed = await simpleParser(raw)
  const addresses = (header) => (header?.value ?? []).map(({ name, address }) => ({ name, address }))
  return {
    uid,
    raw,
    internalDate: new Date(arrived),
    seen: false,
    envelope: {
      date: parsed.date,
      dateText: parseHeaderBlock(raw).get("date")?.[0] ?? null,
      subject: parsed.subject,
      messageId: parsed.messageId,
      inReplyTo: parsed.inReplyTo,
      from: addresses(parsed.from),
      to: addresses(parsed.to),
    },
  }
}

// The requested header lines of a raw mail, as a server returns them.
function headerLines(raw, names) {
  const wanted = new Set(names.map((n) => n.toLowerCase()))
  const out = []
  let keep = false
  for (const line of raw.split(/\r?\n\r?\n/)[0].split(/\r?\n/)) {
    if (!/^[ \t]/.test(line)) keep = wanted.has(line.slice(0, line.indexOf(":")).trim().toLowerCase())
    if (keep) out.push(line)
  }
  return `${out.join("\r\n")}\r\n\r\n`
}

// "1:3,7" as a set of numbers.
function parseRange(range) {
  const set = new Set()
  for (const part of String(range).split(",")) {
    const [from, to = from] = part.split(":").map(Number)
    for (let n = from; n <= to; n++) set.add(n)
  }
  return set
}

// The read only part of ImapFlow that fetchInbox may use. Touching anything
// else (a flag, a move, a delete, an append, mailboxOpen) fails the test.
const ALLOWED = new Set(["connect", "list", "getMailboxLock", "search", "fetch", "logout", "close"])

function fakeClient({ folders, connectError = null, fetchError = null }) {
  const calls = []
  const forbidden = []
  let selected = null
  const impl = {
    async connect() {
      calls.push(["connect"])
      if (connectError) throw connectError
    },
    async list() {
      calls.push(["list"])
      return folders.map((f) => ({ path: f.path, name: f.path, delimiter: "/", specialUse: f.specialUse, flags: new Set(f.flags ?? []) }))
    },
    async getMailboxLock(path, options) {
      calls.push(["getMailboxLock", path, options])
      const folder = folders.find((f) => f.path === path && !f.missing)
      if (!folder) throw Object.assign(new Error("Command failed"), { responseStatus: "NO", mailboxMissing: true })
      selected = folder
      return {
        path,
        release: () => {
          calls.push(["release", path])
          selected = null
        },
      }
    },
    async search(query, options) {
      calls.push(["search", selected.path, query, options])
      // IMAP SINCE: by day, the time is not looked at.
      const day = Date.UTC(query.since.getUTCFullYear(), query.since.getUTCMonth(), query.since.getUTCDate())
      return selected.messages.filter((m) => m.internalDate.getTime() >= day).map((m) => m.uid)
    },
    fetch(range, query, options) {
      calls.push(["fetch", selected.path, range, query, options])
      const wanted = parseRange(range)
      const messages = selected.messages.filter((m) => wanted.has(m.uid))
      return (async function* () {
        for (const m of messages) {
          if (fetchError) throw fetchError
          const out = { seq: m.uid, uid: m.uid }
          if (query.envelope) out.envelope = m.envelope
          if (query.internalDate) out.internalDate = m.internalDate
          if (query.headers) out.headers = Buffer.from(headerLines(m.raw, query.headers))
          if (query.source) out.source = Buffer.from(m.raw)
          yield out
        }
      })()
    },
    async logout() {
      calls.push(["logout"])
    },
    close() {
      calls.push(["close"])
    },
  }
  const client = new Proxy(impl, {
    get(target, prop) {
      if (typeof prop === "symbol" || prop === "then") return undefined
      if (ALLOWED.has(prop)) return target[prop]
      forbidden.push(prop)
      return () => {
        throw new Error(`fetchInbox must not use client.${prop}`)
      }
    },
  })
  return { client, calls, forbidden }
}

async function sampleFolders() {
  return [
    { path: "[Gmail]", flags: ["\\Noselect", "\\HasChildren"], messages: [] },
    {
      path: "INBOX",
      specialUse: "\\Inbox",
      messages: [
        // Two days before: not found by the search at all.
        await stored(3, personalMail("Old news", "Robin Friend <robin@example.net>", "Tue, 08 Dec 2026 10:00:00 +0000", "old-1@example.net"), "2026-12-08T10:00:00Z"),
        // The same day, but before the first request went out: dropped on its arrival time.
        await stored(5, personalMail("Re: early", "Vendor <privacy@early.example>", "Thu, 10 Dec 2026 07:00:00 +0000", "early-reply@early.example").replace("Message-ID:", "In-Reply-To: <early-1@example.com>\nMessage-ID:"), "2026-12-10T07:00:00Z"),
        await stored(10, personalMail("Dinner on Friday", "Robin Friend <robin@example.net>", "Thu, 10 Dec 2026 20:00:00 +0000", "dinner-1@example.net"), "2026-12-10T20:00:05Z"),
        await stored(11, fixture("gmail-bounce-address-not-found.eml"), "2026-12-10T17:14:24Z"),
        await stored(12, fixture("human-reply.eml"), "2026-12-11T07:41:07Z"),
      ],
    },
    {
      path: "[Gmail]/Spam",
      specialUse: "\\Junk",
      messages: [
        await stored(7, fixture("html-only-confirm.eml"), "2026-12-10T19:30:01Z"),
        await stored(8, personalMail("Cheap watches", "Shop <deals@shop.example>", "Thu, 10 Dec 2026 12:00:00 +0000", "deal-9@shop.example"), "2026-12-10T12:00:00Z"),
      ],
    },
    // Never read: only the inbox and the junk folder are.
    { path: "[Gmail]/Trash", specialUse: "\\Trash", messages: [await stored(1, fixture("auto-reply-ticket.eml"), "2026-12-10T18:05:13Z")] },
  ]
}

test("two passes: the headers of every mail since the date, the full mail only for candidates, inbox and junk, oldest first", async () => {
  const fake = fakeClient({ folders: await sampleFolders() })
  const seen = []
  const progress = []
  const result = await fetchInbox({
    settings: SETTINGS,
    password: PASSWORD,
    since: SINCE,
    isCandidate: (header) => {
      seen.push(header)
      return matchesARequest(header)
    },
    connect: () => fake.client,
    onProgress: (p) => progress.push(p),
  })

  assert.deepEqual(
    result.map((m) => [m.mailbox, m.uid, m.subject]),
    [
      ["INBOX", 11, "Delivery Status Notification (Failure)"],
      ["[Gmail]/Spam", 7, "Please confirm your privacy request"],
      ["INBOX", 12, "RE: Request to erase my personal data under Article 17 GDPR"],
    ],
  )
  // The parsed shape plus where the mail is.
  assert.equal(result[0].isBounce, true)
  assert.deepEqual(result[0].failedRecipients, ["privacy@nosuchvendor.example"])
  assert.equal(result[0].bouncedMessageId, "a7c3e1f0-1b2c-4d5e-8f90-0a1b2c3d4e5f@example.com")
  assert.equal(result[1].links[0].url, "https://privacy.prospectly.example/confirm?token=q8Zr2Lm5Xw&request=erasure")
  assert.equal(result[2].inReplyTo, "c4f1a2b3-7d8e-4f90-a1b2-c3d4e5f6a7b8@example.com")
  assert.deepEqual(Object.keys(result[2]).sort(), [
    "autoSubmitted",
    "bounceReason",
    "bouncedMessageId",
    "date",
    "failedRecipients",
    "from",
    "inReplyTo",
    "isBounce",
    "links",
    "mailbox",
    "messageId",
    "references",
    "subject",
    "text",
    "to",
    "uid",
  ])

  // isCandidate saw every mail since the moment, and nothing older.
  assert.deepEqual(
    seen.map((h) => [h.mailbox, h.uid]),
    [
      ["INBOX", 10],
      ["INBOX", 11],
      ["INBOX", 12],
      ["[Gmail]/Spam", 7],
      ["[Gmail]/Spam", 8],
    ],
  )
  const reply = seen.find((h) => h.uid === 12)
  const { contentType, ...rest } = reply
  assert.deepEqual(rest, {
    mailbox: "INBOX",
    uid: 12,
    messageId: "DB9PR04MB8112C0FFEE5A1B2C3D4E5F6A7B8C@DB9PR04MB8112.eurprd04.example",
    inReplyTo: "c4f1a2b3-7d8e-4f90-a1b2-c3d4e5f6a7b8@example.com",
    references: ["c4f1a2b3-7d8e-4f90-a1b2-c3d4e5f6a7b8@example.com", "ticket-55120.ack@acme-data.example"],
    from: { name: "Dana Fictive (Acme Data Privacy Team)", address: "privacy@acme-data.example" },
    to: ["alex.examplestone@example.com"],
    subject: "RE: Request to erase my personal data under Article 17 GDPR",
    date: "2026-12-11T07:41:05.000Z",
    hasFailedRecipientsHeader: false,
    autoSubmitted: false,
  })
  assert.match(contentType, /^multipart\/alternative; boundary="_000_db9pr04mb8112/)
  const bounce = seen.find((h) => h.uid === 11)
  assert.equal(bounce.hasFailedRecipientsHeader, true)
  assert.equal(bounce.autoSubmitted, true)
  assert.match(bounce.contentType, /^multipart\/report;/)

  // The search asks from a day earlier, because IMAP compares by day.
  const searches = fake.calls.filter((c) => c[0] === "search")
  assert.deepEqual(
    searches.map((c) => [c[1], c[2].since.toISOString(), c[3]]),
    [
      ["INBOX", "2026-12-09T09:00:00.000Z", { uid: true }],
      ["[Gmail]/Spam", "2026-12-09T09:00:00.000Z", { uid: true }],
    ],
  )

  // Pass one reads only the envelope, the arrival time and named headers; pass two the full mail of the candidates only.
  const fetches = fake.calls.filter((c) => c[0] === "fetch").map(([, path, range, query, options]) => ({ path, range, query, options }))
  assert.deepEqual(
    fetches.map((f) => [f.path, f.range, Object.keys(f.query).sort().join(",")]),
    [
      ["INBOX", "5,10:12", "envelope,headers,internalDate,uid"],
      ["INBOX", "11:12", "source,uid"],
      ["[Gmail]/Spam", "7:8", "envelope,headers,internalDate,uid"],
      ["[Gmail]/Spam", "7", "source,uid"],
    ],
  )
  for (const f of fetches) assert.deepEqual(f.options, { uid: true })
  assert.deepEqual(fetches[1].query, { uid: true, source: { maxLength: 5 * 1024 * 1024 } })
  assert.deepEqual(fetches[0].query.headers, [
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
  const fullyRead = fetches.filter((f) => f.query.source).flatMap((f) => [...parseRange(f.range)].map((uid) => `${f.path}/${uid}`))
  assert.deepEqual(fullyRead, ["INBOX/11", "INBOX/12", "[Gmail]/Spam/7"])

  assert.deepEqual(progress.at(-1), { mailbox: "[Gmail]/Spam", scanned: 2, candidates: 1 })
  assert.deepEqual(
    progress.find((p) => p.mailbox === "INBOX"),
    { mailbox: "INBOX", scanned: 3, candidates: 2 },
  )
})

test("every folder is opened read only, the trash is never opened, and no other client method is touched", async () => {
  const fake = fakeClient({ folders: await sampleFolders() })
  await fetchInbox({ settings: SETTINGS, password: PASSWORD, since: SINCE, isCandidate: matchesARequest, connect: () => fake.client })
  const locks = fake.calls.filter((c) => c[0] === "getMailboxLock")
  assert.deepEqual(
    locks.map((c) => c[1]),
    ["INBOX", "[Gmail]/Spam"],
  )
  for (const [, , options] of locks) assert.equal(options.readOnly, true)
  // No flag change, move, delete, append, mailboxOpen or anything else was asked for.
  assert.deepEqual(fake.forbidden, [])
  assert.deepEqual(
    fake.calls.filter((c) => c[0] === "release").map((c) => c[1]),
    ["INBOX", "[Gmail]/Spam"],
  )
  assert.deepEqual(fake.calls.at(-1), ["logout"])
  assert.equal(fake.calls.filter((c) => c[0] === "logout").length, 1)
})

test("a junk folder that is listed but cannot be opened is skipped, and without one only the inbox is read", async () => {
  const folders = await sampleFolders()
  folders[2].missing = true
  const missing = fakeClient({ folders })
  const result = await fetchInbox({ settings: SETTINGS, password: PASSWORD, since: SINCE, isCandidate: matchesARequest, connect: () => missing.client })
  assert.deepEqual(
    result.map((m) => m.uid),
    [11, 12],
  )
  assert.deepEqual(missing.calls.at(-1), ["logout"])

  const inboxOnly = fakeClient({ folders: (await sampleFolders()).filter((f) => f.specialUse !== "\\Junk") })
  await fetchInbox({ settings: SETTINGS, password: PASSWORD, since: SINCE, isCandidate: matchesARequest, connect: () => inboxOnly.client })
  assert.deepEqual(
    inboxOnly.calls.filter((c) => c[0] === "getMailboxLock").map((c) => c[1]),
    ["INBOX"],
  )
})

test("maxMessages keeps the newest mails of a folder", async () => {
  const messages = []
  for (let uid = 1; uid <= 5; uid++) {
    messages.push(await stored(uid, personalMail(`Mail ${uid}`, "Robin Friend <robin@example.net>", "Fri, 11 Dec 2026 10:00:00 +0000", `m${uid}@example.net`), `2026-12-11T10:0${uid}:00Z`))
  }
  const fake = fakeClient({ folders: [{ path: "INBOX", messages }] })
  const seen = []
  await fetchInbox({
    settings: SETTINGS,
    password: PASSWORD,
    since: SINCE,
    maxMessages: 2,
    isCandidate: (h) => {
      seen.push(h.uid)
      return false
    },
    connect: () => fake.client,
  })
  assert.deepEqual(seen, [4, 5])
  assert.deepEqual(
    fake.calls.filter((c) => c[0] === "fetch").map((c) => c[2]),
    ["4:5"],
  )
})

test("an error halfway still releases the folder and logs out, and the error never holds the password", async () => {
  const echo = Object.assign(new Error(`Connection lost while running UID FETCH (server said: bad token ${PASSWORD})`), { code: "NoConnection" })
  const fake = fakeClient({ folders: await sampleFolders(), fetchError: echo })
  const err = await fetchInbox({ settings: SETTINGS, password: PASSWORD, since: SINCE, isCandidate: matchesARequest, connect: () => fake.client }).then(
    () => assert.fail("fetchInbox should fail"),
    (e) => e,
  )
  assert.equal(err.code, "NoConnection")
  assert.ok(!err.message.includes(PASSWORD))
  assert.ok(!String(err.stack).includes(PASSWORD))
  assert.match(err.message, /\[hidden\]/)
  assert.deepEqual(
    fake.calls.filter((c) => c[0] === "release").map((c) => c[1]),
    ["INBOX"],
  )
  assert.deepEqual(fake.calls.at(-1), ["logout"])
  assert.equal(explainImapError(err).kind, "connection")
})

test("a wrong app password: logged out, explained in plain words, and the password is not in the error", async () => {
  const refused = Object.assign(new Error("Command failed"), {
    authenticationFailed: true,
    serverResponseCode: "AUTHENTICATIONFAILED",
    responseStatus: "NO",
    response: `Invalid credentials (Failure) for ${SETTINGS.user} ${PASSWORD}`,
  })
  const fake = fakeClient({ folders: await sampleFolders(), connectError: refused })
  const err = await fetchInbox({ settings: SETTINGS, password: PASSWORD, since: SINCE, isCandidate: matchesARequest, connect: () => fake.client }).then(
    () => assert.fail("fetchInbox should fail"),
    (e) => e,
  )
  assert.ok(!JSON.stringify({ message: err.message, response: err.response, stack: err.stack }).includes(PASSWORD))
  assert.deepEqual(
    fake.calls.map((c) => c[0]),
    ["connect", "logout"],
  )
  const problem = explainImapError(err, "gmail")
  assert.equal(problem.kind, "auth")
  assert.match(problem.message, /refused the login/)
  assert.match(problem.advice, /support\.google\.com\/accounts\/answer\/185833/)
  assert.ok(!`${problem.message} ${problem.advice}`.includes(PASSWORD))
})

test("a candidate the parser cannot read is still returned with what its headers said", async () => {
  const raw = `From: Odd Vendor <privacy@odd.example>\nTo: alex.examplestone@example.com\nSubject: Re: your request\nIn-Reply-To: <c4f1a2b3-7d8e-4f90-a1b2-c3d4e5f6a7b8@example.com>\nMessage-ID: <odd-1@odd.example>\nX-Padding: ${"a".repeat(1_100_000)}\n\nBody.`
  const message = {
    uid: 30,
    raw,
    internalDate: new Date("2026-12-11T09:00:00Z"),
    envelope: {
      date: new Date("2026-12-11T09:00:00Z"),
      subject: "Re: your request",
      messageId: "<odd-1@odd.example>",
      inReplyTo: "<c4f1a2b3-7d8e-4f90-a1b2-c3d4e5f6a7b8@example.com>",
      from: [{ name: "Odd Vendor", address: "privacy@odd.example" }],
      to: [{ name: "", address: "alex.examplestone@example.com" }],
    },
  }
  const fake = fakeClient({ folders: [{ path: "INBOX", messages: [message] }] })
  const [only] = await fetchInbox({ settings: SETTINGS, password: PASSWORD, since: SINCE, isCandidate: matchesARequest, connect: () => fake.client })
  assert.deepEqual(only, {
    messageId: "odd-1@odd.example",
    inReplyTo: "c4f1a2b3-7d8e-4f90-a1b2-c3d4e5f6a7b8@example.com",
    references: [],
    from: { name: "Odd Vendor", address: "privacy@odd.example" },
    to: ["alex.examplestone@example.com"],
    subject: "Re: your request",
    date: "2026-12-11T09:00:00.000Z",
    text: "",
    links: [],
    isBounce: false,
    failedRecipients: [],
    bounceReason: null,
    bouncedMessageId: null,
    autoSubmitted: false,
    mailbox: "INBOX",
    uid: 30,
  })
})

test("fetchInbox checks its options before it connects", async () => {
  let made = 0
  const connect = () => {
    made++
    return fakeClient({ folders: [] }).client
  }
  await assert.rejects(() => fetchInbox({ settings: SETTINGS, password: PASSWORD, since: "2026-12-10", isCandidate: matchesARequest, connect }), TypeError)
  await assert.rejects(() => fetchInbox({ settings: SETTINGS, password: PASSWORD, since: SINCE, connect }), TypeError)
  assert.equal(made, 0)
})

// A scripted IMAP server in memory. ImapFlow talks to it through its
// `transport` option; it records every command and, like a real server, marks
// a mail as read when a fetch without PEEK reads its body.
const CAPABILITIES = "IMAP4rev1 SPECIAL-USE"

function memoryImapServer({ folders }) {
  const commands = []
  const transport = {
    connect(_options, onConnect) {
      let pending = ""
      let selected = null
      const socket = new Duplex({
        read() {},
        write(chunk, _encoding, callback) {
          pending += chunk.toString("latin1")
          let end
          while ((end = pending.indexOf("\r\n")) >= 0) {
            const line = pending.slice(0, end)
            pending = pending.slice(end + 2)
            respond(line)
          }
          callback()
        },
        final(callback) {
          callback()
        },
      })
      socket.setTimeout = () => socket
      const send = (...chunks) => socket.push(Buffer.concat(chunks.map((c) => (Buffer.isBuffer(c) ? c : Buffer.from(c, "utf8")))))

      function respond(line) {
        const words = line.split(" ")
        const tag = words[0]
        const isUid = words[1]?.toUpperCase() === "UID"
        const command = isUid ? `UID ${words[2]?.toUpperCase()}` : String(words[1]).toUpperCase()
        const args = words.slice(isUid ? 3 : 2).join(" ")
        commands.push({ command, line: command === "LOGIN" ? `${tag} LOGIN [not recorded]` : line })
        const ok = (code = "") => send(`${tag} OK ${code}${command} completed\r\n`)
        const unquote = (value) => value.replace(/^"(.*)"$/, "$1")

        if (command === "CAPABILITY") {
          send(`* CAPABILITY ${CAPABILITIES}\r\n`)
          return ok()
        }
        if (command === "LOGIN") return args.includes(PASSWORD) ? ok(`[CAPABILITY ${CAPABILITIES}] `) : send(`${tag} NO [AUTHENTICATIONFAILED] Invalid credentials\r\n`)
        if (command === "LIST" || command === "LSUB") {
          const pattern = unquote(args.replace(/\s+RETURN\s+\(.*\)$/i, "").split(" ").pop())
          for (const f of folders) if (pattern === "*" || pattern === f.path) send(`* ${command} (${f.flags.join(" ")}) "/" "${f.path}"\r\n`)
          return ok()
        }
        if (command === "EXAMINE" || command === "SELECT") {
          selected = folders.find((f) => f.path === unquote(args))
          if (!selected) return send(`${tag} NO Mailbox does not exist\r\n`)
          send(`* ${selected.messages.length} EXISTS\r\n* 0 RECENT\r\n* OK [UIDVALIDITY 7] UIDs valid\r\n* OK [UIDNEXT 100] Next UID\r\n* FLAGS (\\Seen \\Answered \\Flagged \\Deleted \\Draft)\r\n`)
          return ok(command === "EXAMINE" ? "[READ-ONLY] " : "[READ-WRITE] ")
        }
        if (command === "UID SEARCH") {
          const m = args.match(/SINCE "?(\d{1,2})-([A-Za-z]{3})-(\d{4})"?/i)
          const day = m ? Date.parse(`${m[1]} ${m[2]} ${m[3]} 00:00:00 GMT`) : 0
          send(`* SEARCH ${selected.messages.filter((x) => x.internalDate.getTime() >= day).map((x) => x.uid).join(" ")}\r\n`)
          return ok()
        }
        if (command === "UID FETCH") {
          const [range, ...rest] = args.split(" ")
          const items = rest.join(" ")
          const wanted = parseRange(range)
          selected.messages.forEach((m, i) => {
            if (wanted.has(m.uid)) send(...fetchAnswer(i + 1, m, items))
          })
          return ok()
        }
        if (/STORE$/.test(command)) {
          for (const m of selected?.messages ?? []) if (/\\Seen/i.test(args)) m.seen = true
          return ok()
        }
        if (command === "LOGOUT") {
          send("* BYE Logging out\r\n")
          ok()
          socket.push(null)
          return
        }
        return ok()
      }

      setImmediate(() => {
        onConnect()
        send(`* OK [CAPABILITY ${CAPABILITIES}] Memory IMAP ready\r\n`)
      })
      return socket
    },
  }
  return { transport, commands }
}

function fetchAnswer(seq, m, items) {
  // A body read without PEEK marks the mail as read on a real server.
  if (/(^|[\s(])(BODY|BINARY)\[|RFC822(\.TEXT)?(?![.\w])/i.test(items)) m.seen = true
  const q = (v) => (v === null || v === undefined || v === "" ? "NIL" : `"${String(v).replace(/[\\"]/g, "\\$&")}"`)
  const addresses = (list) =>
    list?.length
      ? `(${list
          .map((a) => {
            const [mailbox, host] = a.address.split("@")
            return `(${q(a.name)} NIL ${q(mailbox)} ${q(host)})`
          })
          .join("")})`
      : "NIL"
  const e = m.envelope
  const chunks = [`* ${seq} FETCH (UID ${m.uid}`]
  if (/\bENVELOPE\b/i.test(items)) {
    chunks.push(` ENVELOPE (${q(e.dateText)} ${q(e.subject)} ${addresses(e.from)} ${addresses(e.from)} ${addresses(e.from)} ${addresses(e.to)} NIL NIL ${q(e.inReplyTo)} ${q(e.messageId)})`)
  }
  if (/\bINTERNALDATE\b/i.test(items)) {
    const d = m.internalDate
    const month = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][d.getUTCMonth()]
    const two = (n) => String(n).padStart(2, "0")
    chunks.push(` INTERNALDATE "${two(d.getUTCDate())}-${month}-${d.getUTCFullYear()} ${two(d.getUTCHours())}:${two(d.getUTCMinutes())}:${two(d.getUTCSeconds())} +0000"`)
  }
  const fields = items.match(/BODY\.PEEK\[HEADER\.FIELDS \(([^)]*)\)\]/i)
  if (fields) {
    const block = Buffer.from(headerLines(m.raw, fields[1].split(" ")))
    chunks.push(` BODY[HEADER.FIELDS (${fields[1]})] {${block.length}}\r\n`, block)
  }
  const whole = items.match(/BODY\.PEEK\[\](?:<(\d+)\.(\d+)>)?/i)
  if (whole) {
    const all = Buffer.from(m.raw.replace(/\r?\n/g, "\r\n"))
    const start = Number(whole[1] ?? 0)
    const body = whole[2] ? all.subarray(start, start + Number(whole[2])) : all
    chunks.push(` BODY[]${whole[1] === undefined ? "" : `<${start}>`} {${body.length}}\r\n`, body)
  }
  chunks.push(")\r\n")
  return chunks
}

test("the real ImapFlow client on the wire: EXAMINE, UID SEARCH and BODY.PEEK only, nothing marked as read", async () => {
  const folders = [
    {
      path: "INBOX",
      flags: ["\\HasNoChildren"],
      messages: [
        await stored(20, personalMail("Dinner on Friday", "Robin Friend <robin@example.net>", "Thu, 10 Dec 2026 20:00:00 +0000", "dinner-1@example.net"), "2026-12-10T20:00:05Z"),
        await stored(21, fixture("human-reply.eml"), "2026-12-11T07:41:07Z"),
      ],
    },
    // Found by its \Junk flag, not by its name.
    { path: "Unwanted", flags: ["\\HasNoChildren", "\\Junk"], messages: [await stored(4, fixture("html-only-confirm.eml"), "2026-12-10T19:30:01Z")] },
    { path: "Archive", flags: ["\\HasNoChildren", "\\Archive"], messages: [await stored(9, fixture("auto-reply-ticket.eml"), "2026-12-10T18:05:13Z")] },
  ]
  const server = memoryImapServer({ folders })
  const result = await fetchInbox({
    settings: SETTINGS,
    password: PASSWORD,
    since: SINCE,
    isCandidate: matchesARequest,
    connect: (settings, password) => new ImapFlow(imapClientOptions(settings, password, { transport: server.transport })),
  })

  assert.deepEqual(
    result.map((m) => [m.mailbox, m.uid, m.subject]),
    [
      ["Unwanted", 4, "Please confirm your privacy request"],
      ["INBOX", 21, "RE: Request to erase my personal data under Article 17 GDPR"],
    ],
  )
  assert.equal(result[1].from.address, "privacy@acme-data.example")
  assert.match(result[1].text, /^Dear Alex,/)
  assert.equal(result[0].links[0].text, "Confirm your request")

  // Only read commands went over the wire; the folders were opened with EXAMINE.
  const kinds = new Set(server.commands.map((c) => c.command))
  for (const kind of kinds) assert.ok(["CAPABILITY", "LOGIN", "LIST", "LSUB", "EXAMINE", "UID SEARCH", "UID FETCH", "LOGOUT", "NOOP"].includes(kind), `unexpected IMAP command ${kind}`)
  assert.deepEqual(
    server.commands.filter((c) => c.command === "EXAMINE").map((c) => c.line.replace(/^\S+ /, "")),
    ["EXAMINE INBOX", "EXAMINE Unwanted"],
  )
  // Every fetch reads with BODY.PEEK; pass one only named headers, pass two only the candidates.
  const fetches = server.commands.filter((c) => c.command === "UID FETCH").map((c) => c.line.replace(/^\S+ UID FETCH /, ""))
  assert.equal(fetches.length, 4)
  for (const f of fetches) {
    assert.match(f, /BODY\.PEEK\[/)
    assert.doesNotMatch(f, /(^|[\s(])BODY\[|RFC822(?!\.SIZE)|FLAGS/)
  }
  assert.match(fetches[0], /^20:21 \(UID ENVELOPE INTERNALDATE BODY\.PEEK\[HEADER\.FIELDS \(Message-ID In-Reply-To References From To Subject Date Auto-Submitted X-Autoreply X-Autorespond Precedence X-Failed-Recipients Content-Type\)\]\)$/)
  assert.equal(fetches[1], "21 (UID BODY.PEEK[]<0.5242880>)")
  assert.match(fetches[2], /^4 \(UID ENVELOPE INTERNALDATE BODY\.PEEK\[HEADER\.FIELDS /)
  assert.equal(fetches[3], "4 (UID BODY.PEEK[]<0.5242880>)")
  assert.equal(server.commands.at(-1).command, "LOGOUT")
  // A mail that was unread before is still unread.
  for (const folder of folders) for (const m of folder.messages) assert.equal(m.seen, false, `${folder.path}/${m.uid}`)
})

test("imapSettingsFor: the preset's server, or the SMTP host turned into imap. on 993, with explicit values winning", () => {
  const mail = (preset, host = "") => ({ preset, host, port: 587, secure: false, user: "alex.examplestone@example.net", from: "alex.examplestone@example.net" })
  assert.deepEqual(imapSettingsFor(mail("gmail", "smtp.gmail.com")), { host: "imap.gmail.com", port: 993, secure: true, user: "alex.examplestone@example.net" })
  assert.equal(imapSettingsFor(mail("outlook")).host, "outlook.office365.com")
  assert.equal(imapSettingsFor(mail("microsoft365")).host, "outlook.office365.com")
  assert.equal(imapSettingsFor(mail("yahoo")).host, "imap.mail.yahoo.com")
  assert.equal(imapSettingsFor(mail("icloud")).host, "imap.mail.me.com")
  assert.equal(imapSettingsFor(mail("fastmail")).host, "imap.fastmail.com")
  assert.deepEqual(imapSettingsFor(mail("custom", "smtp.example.net")), { host: "imap.example.net", port: 993, secure: true, user: "alex.examplestone@example.net" })
  assert.deepEqual(imapSettingsFor(mail("custom", "SMTP.Example.net")).host, "imap.Example.net")
  assert.equal(imapSettingsFor(mail("custom", "mail.example.net")).host, "mail.example.net")
  assert.equal(imapSettingsFor({ host: "smtp.example.org", user: "a@example.org" }).host, "imap.example.org")
  // Explicit values win; a port without `secure` means TLS on 993 and STARTTLS otherwise.
  assert.deepEqual(imapSettingsFor(mail("custom", "smtp.example.net"), { host: "mx.example.net", port: 143 }), { host: "mx.example.net", port: 143, secure: false, user: "alex.examplestone@example.net" })
  assert.equal(imapSettingsFor(mail("gmail"), { port: "993" }).secure, true)
  assert.equal(imapSettingsFor(mail("gmail"), { port: 993, secure: false }).secure, false)
  assert.equal(imapSettingsFor(mail("gmail"), { host: "  " }).host, "imap.gmail.com")
  assert.throws(() => imapSettingsFor(mail("gmail"), { port: "imap" }), RangeError)
  assert.deepEqual(Object.keys(IMAP_PRESETS).sort(), ["custom", "fastmail", "gmail", "icloud", "microsoft365", "outlook", "yahoo"])
  for (const preset of Object.values(IMAP_PRESETS)) assert.doesNotMatch(preset.note ?? "", /[\u2013\u2014]| - |Blits(?!\.ai)/)
})

test("the ImapFlow client: logging off, TLS before the login, and nothing opened when it is made", () => {
  const options = imapClientOptions({ ...SETTINGS, secure: false, port: 143 }, PASSWORD)
  assert.equal(options.logger, false)
  assert.equal(options.doSTARTTLS, true)
  assert.deepEqual(options.auth, { user: SETTINGS.user, pass: PASSWORD })
  assert.equal("doSTARTTLS" in imapClientOptions(SETTINGS, PASSWORD), false)
  const client = createImapClient(SETTINGS, PASSWORD)
  assert.ok(client instanceof ImapFlow)
  assert.equal(client.usable, false)
  assert.equal(client.options.logger, false)
  client.close()
})

test("IMAP errors are explained in plain words", () => {
  const gmail = explainImapError({ authenticationFailed: true, serverResponseCode: "AUTHENTICATIONFAILED", response: "Invalid credentials (Failure)" }, "gmail")
  assert.equal(gmail.kind, "auth")
  assert.match(gmail.advice, /support\.google\.com/)
  const appPassword = explainImapError({ authenticationFailed: true, response: "[ALERT] Application-specific password required: https://support.google.com/accounts/answer/185833 (Failure)" }, "gmail")
  assert.equal(appPassword.kind, "auth")
  assert.match(appPassword.message, /app password/)
  const ms = explainImapError({ authenticationFailed: true, response: "AUTHENTICATE failed." }, "microsoft365")
  assert.equal(ms.kind, "imap_off")
  assert.match(ms.advice, /Outlook/)
  const outlook = explainImapError({ authenticationFailed: true, response: "LOGIN failed." }, "outlook")
  assert.equal(outlook.kind, "auth")
  assert.match(outlook.advice, /Outlook\.com/)
  assert.equal(explainImapError({ response: "[ALERT] Your account is not enabled for IMAP use." }, "gmail").kind, "imap_off")
  assert.equal(explainImapError({ code: "ECONNREFUSED", message: "connect ECONNREFUSED 192.0.2.1:993" }).kind, "connection")
  assert.equal(explainImapError({ code: "CONNECT_TIMEOUT", message: "Connection timed out" }).kind, "connection")
  assert.equal(explainImapError({ tlsFailed: true, message: "The transport can not start TLS" }).kind, "connection")
  const other = explainImapError({ responseStatus: "NO", responseText: "[OVERQUOTA] Mailbox is over quota" })
  assert.equal(other.kind, "other")
  assert.match(other.message, /over quota/)
  for (const p of [gmail, appPassword, ms, outlook, other]) assert.doesNotMatch(`${p.message} ${p.advice}`, /[\u2013\u2014]| - /)
})
