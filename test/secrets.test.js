// The secret store: the macOS Keychain, the Secret Service on Linux and
// Windows DPAPI. Every helper program is a fake that records its calls; no
// test touches a real keychain. The one real program started is node itself,
// to check defaultExec.

import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { existsSync, readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"
import { createSecretStore, defaultExec, SECRET_SERVICE } from "../src/secrets.js"
import { tempHome } from "./support/helpers.js"

const NAME = "smtp-password:someone@example.com"
const TRICKY = ` app "pass" word \\ with \\\\ backslashes\\ `

/** Record every call and answer with `answer(call)`, or a plain success. */
function recorder(answer = () => undefined) {
  const calls = []
  const exec = async (file, args, options = {}) => {
    const call = { file, args: [...args], input: options.input }
    calls.push(call)
    return { code: 0, stdout: "", stderr: "", ...(await answer(call)) }
  }
  return { calls, exec }
}

/** No call may carry the secret in its argument list. */
function assertNotInArgs(calls, secret) {
  for (const c of calls) for (const a of c.args) assert.ok(!a.includes(secret), `the secret is in the arguments of ${c.file}`)
}

/** Error messages follow the writing rules and never hold the secret. */
function assertPlain(message, secret) {
  if (secret) assert.ok(!message.includes(secret), "the secret is in the error message")
  assert.doesNotMatch(message, /[–—]| - /)
}

// A fake /usr/bin/security that parses `security -i` lines the way the real
// one does (double quotes, a backslash escapes the next character) and
// prints passwords the way `find-generic-password -g` does, as found by
// experiment on macOS: the quoted form for printable ASCII without a
// backslash, otherwise 0x and upper case hex, then an octal escaped copy.
function fakeKeychain() {
  const items = new Map()
  const gForm = (value) => {
    const bytes = [...Buffer.from(value, "utf8")]
    if (bytes.every((b) => b >= 0x20 && b <= 0x7e && b !== 0x5c)) return `"${value}"`
    const octal = bytes.map((b) => (b >= 0x20 && b <= 0x7e && b !== 0x5c ? String.fromCharCode(b) : `\\${b.toString(8).padStart(3, "0")}`)).join("")
    return `0x${Buffer.from(bytes).toString("hex").toUpperCase()}  "${octal}"`
  }
  const notFound = { code: 44, stderr: "security: SecKeychainSearchCopyNext: The specified item could not be found in the keychain.\n" }
  const fake = recorder(({ args, input }) => {
    const account = args[args.indexOf("-a") + 1]
    if (args[0] === "-i") {
      const m = /^add-generic-password -U -s (\S+) -a "([^"]*)" -w "((?:[^"\\]|\\.)*)"\n$/.exec(input ?? "")
      if (!m) return { code: 1, stderr: `security: unknown command "${input}"\n` }
      items.set(`${m[1]}/${m[2]}`, m[3].replace(/\\(.)/g, "$1"))
      return {}
    }
    const key = `${args[args.indexOf("-s") + 1]}/${account}`
    if (args[0] === "find-generic-password") {
      if (!items.has(key)) return notFound
      return { stdout: 'keychain: "/Users/someone/Library/Keychains/login.keychain-db"\n', stderr: `password: ${gForm(items.get(key))}\n` }
    }
    if (args[0] === "delete-generic-password") return items.delete(key) ? {} : notFound
    if (args[0] === "default-keychain") return { stdout: '    "/Users/someone/Library/Keychains/login.keychain-db"\n' }
    return { code: 1, stderr: "unexpected call" }
  })
  return { ...fake, items }
}

// A fake secret-tool: store reads the secret from stdin, lookup prints it
// without a line end (stdout is a pipe), clear removes it.
function fakeSecretTool() {
  const items = new Map()
  const fake = recorder(({ args, input }) => {
    const account = args[args.indexOf("account") + 1]
    if (args[0] === "store") {
      items.set(account, input)
      return {}
    }
    if (args[0] === "lookup") return items.has(account) ? { stdout: items.get(account) } : { code: 1 }
    if (args[0] === "clear") return items.delete(account) ? {} : { code: 1 }
    return { code: 2, stderr: "usage: secret-tool ..." }
  })
  return { ...fake, items }
}

// A fake PowerShell: "encrypts" to a random looking token and remembers
// which token belongs to which value, as DPAPI would for one user.
function fakePowerShell() {
  const vault = new Map()
  let counter = 0
  return recorder(({ args, input }) => {
    const script = args[args.length - 1]
    if (script.includes("ConvertTo-SecureString -String $plain")) {
      const token = `01000000d08c9ddf0115d1118c7a00c04fc297eb${(++counter).toString(16).padStart(8, "0")}`
      vault.set(token, input)
      return { stdout: `${token}\r\n` }
    }
    if (script.includes("NetworkCredential")) {
      const value = vault.get(String(input).trim())
      return value === undefined ? { code: 1, stderr: "ConvertTo-SecureString : Key not valid for use in specified state." } : { stdout: value }
    }
    return {}
  })
}

test("names are checked before any program runs, and the error does not repeat them", async () => {
  for (const platform of ["darwin", "linux"]) {
    const { calls, exec } = recorder()
    const store = createSecretStore({ platform, exec })
    for (const bad of ["", " leading-space", "-starts-with-dash", "has space", 'quote"', "semi;colon", "new\nline", "a".repeat(201), "back\\slash", 42, null]) {
      for (const run of [() => store.get(bad), () => store.set(bad, "value"), () => store.delete(bad)]) {
        await assert.rejects(run, (err) => {
          assertPlain(err.message, typeof bad === "string" && bad.length > 2 ? bad : undefined)
          return /secret name/.test(err.message)
        })
      }
    }
    assert.equal(calls.length, 0)
  }
  const { exec } = fakeSecretTool()
  const store = createSecretStore({ platform: "linux", exec })
  for (const good of [NAME, "openai-api-key", "A1", "a".repeat(200), "x+tag@example.org"]) {
    await store.set(good, "value")
    assert.equal(await store.get(good), "value")
  }
})

test("values that no store can give back unchanged are refused before any program runs", async () => {
  const { calls, exec } = recorder()
  const store = createSecretStore({ platform: "darwin", exec })
  for (const bad of ["", "two\nlines", "carriage\rreturn", "nul\0byte", undefined, 12345]) {
    await assert.rejects(store.set(NAME, bad), (err) => {
      assertPlain(err.message, typeof bad === "string" && bad ? bad : undefined)
      return true
    })
  }
  assert.equal(calls.length, 0)
})

test("macOS: set goes over stdin of `security -i` with quotes and backslashes escaped, never in the arguments", async () => {
  const { calls, exec, items } = fakeKeychain()
  const store = createSecretStore({ platform: "darwin", exec })
  assert.equal(store.kind, "keychain")
  assert.equal(store.describe(), "the macOS Keychain (login keychain, item ai-data-removal)")

  await store.set(NAME, TRICKY)
  assertNotInArgs(calls, TRICKY)
  assert.deepEqual(calls[0].args, ["-i"])
  assert.equal(calls[0].file, "/usr/bin/security")
  // Every backslash and double quote gets one backslash in front.
  assert.equal(calls[0].input, `add-generic-password -U -s ai-data-removal -a "${NAME}" -w " app \\"pass\\" word \\\\ with \\\\\\\\ backslashes\\\\ "\n`)
  // Then the value is read back to make sure it was kept unchanged.
  assert.deepEqual(calls[1].args, ["find-generic-password", "-s", SECRET_SERVICE, "-a", NAME, "-g"])
  assert.equal(items.get(`ai-data-removal/${NAME}`), TRICKY)
  assert.equal(await store.get(NAME), TRICKY)
})

test("macOS: get reads both forms of `find-generic-password -g` and keeps spaces", async () => {
  const { exec } = fakeKeychain()
  const store = createSecretStore({ platform: "darwin", exec })
  // The quoted form, inner quotes included; the 0x form for non ASCII, tabs
  // and backslashes; and a literal hex password that -w could not tell apart.
  for (const value of [' a "b" c ', "unicode é ü 漢字", "tab\there", "only\\backslash", "c3a9", "0xDEAD", "abcd efgh ijkl mnop"]) {
    await store.set(NAME, value)
    assert.equal(await store.get(NAME), value)
  }
  // The exact lines the real security printed in the experiments.
  const answer = (stderr) => createSecretStore({ platform: "darwin", exec: async () => ({ code: 0, stdout: "", stderr }) })
  assert.equal(await answer('password: " a "b" c "\n').get(NAME), ' a "b" c ')
  assert.equal(await answer('password: 0xC3A93535383536316432  "\\303\\251558561d2"\n').get(NAME), "é558561d2")
  assert.equal(await answer('password: 0x647122785C79203535383536316432  "dq"x\\134y 558561d2"\n').get(NAME), 'dq"x\\y 558561d2')
  assert.equal(await answer("password: \n").get(NAME), "")
  assert.equal(await answer("nothing useful\n").get(NAME), null)
})

test("macOS: a missing item or a failing helper gives null, delete says whether something went", async () => {
  const { exec } = fakeKeychain()
  const store = createSecretStore({ platform: "darwin", exec })
  assert.equal(await store.get(NAME), null)
  assert.equal(await store.delete(NAME), false)
  await store.set(NAME, "secret value")
  assert.equal(await store.delete(NAME), true)
  assert.equal(await store.get(NAME), null)
  assert.equal(await store.available(), true)
  const missing = createSecretStore({ platform: "darwin", exec: async () => ({ code: 127, stdout: "", stderr: "spawn /usr/bin/security ENOENT" }) })
  assert.equal(await missing.available(), false)
  assert.equal(await missing.get(NAME), null)
})

test("macOS: a failed set throws a plain error without the secret, even when the helper echoes it", async () => {
  const secret = "hunter2 correct horse"
  const echoing = recorder(({ args }) => (args[0] === "-i" ? { code: 1, stderr: `security: unknown command "${secret.slice(3)}"\n` } : {}))
  await assert.rejects(createSecretStore({ platform: "darwin", exec: echoing.exec }).set(NAME, secret), (err) => {
    assertPlain(err.message, secret)
    assert.ok(!err.message.includes("ter2 cor"))
    assert.match(err.message, /did not store the secret: security stopped with exit code 1\.$/)
    return true
  })
  const locked = recorder(() => ({ code: 36, stderr: "security: SecKeychainItemCreateFromContent (<default>): User interaction is not allowed.\n" }))
  await assert.rejects(createSecretStore({ platform: "darwin", exec: locked.exec }).set(NAME, secret), (err) => {
    assertPlain(err.message, secret)
    assert.match(err.message, /exit code 36 and said: security: SecKeychainItemCreateFromContent \(<default>\): User interaction is not allowed\./)
    return true
  })
})

test("macOS: a secret too long for one `security -i` line is refused before anything runs", async () => {
  const { calls, exec } = fakeKeychain()
  const secret = "x".repeat(5000)
  await assert.rejects(createSecretStore({ platform: "darwin", exec }).set(NAME, secret), (err) => {
    assertPlain(err.message, secret)
    return /too long/.test(err.message)
  })
  // Counted in bytes: 2,000 two byte characters are over the limit as well.
  await assert.rejects(createSecretStore({ platform: "darwin", exec }).set(NAME, "é".repeat(2000)), /too long/)
  assert.equal(calls.length, 0)
  await createSecretStore({ platform: "darwin", exec }).set(NAME, "y".repeat(3800))
})

test("a value that does not read back the same is removed again and reported", async () => {
  // A helper that says yes but keeps something else.
  const { calls, exec } = recorder(({ args }) => (args[0] === "find-generic-password" ? { stderr: 'password: "something else"\n' } : {}))
  await assert.rejects(createSecretStore({ platform: "darwin", exec }).set(NAME, "the real one"), (err) => {
    assertPlain(err.message, "the real one")
    return /removed again/.test(err.message)
  })
  assert.deepEqual(calls.map((c) => c.args[0]), ["-i", "find-generic-password", "delete-generic-password"])
})

test("Linux: secret-tool gets the secret on stdin exactly, and lookup output keeps inner spaces", async () => {
  const { calls, exec, items } = fakeSecretTool()
  const store = createSecretStore({ platform: "linux", exec })
  assert.equal(store.kind, "secret-service")
  assert.match(store.describe(), /Secret Service/)

  await store.set(NAME, TRICKY)
  assertNotInArgs(calls, TRICKY)
  assert.equal(calls[0].file, "secret-tool")
  assert.deepEqual(calls[0].args, ["store", `--label=AI Data Removal: ${NAME}`, "service", "ai-data-removal", "account", NAME])
  assert.equal(calls[0].input, TRICKY)
  assert.deepEqual(calls[1].args, ["lookup", "service", "ai-data-removal", "account", NAME])
  assert.equal(items.get(NAME), TRICKY)
  assert.equal(await store.get(NAME), TRICKY)

  // Only one line end is taken off, never spaces.
  const printing = (stdout) => createSecretStore({ platform: "linux", exec: async () => ({ code: 0, stdout, stderr: "" }) })
  assert.equal(await printing("  pass word  \n").get(NAME), "  pass word  ")
  assert.equal(await printing("  pass word  ").get(NAME), "  pass word  ")
  assert.equal(await printing("x\n\n").get(NAME), "x\n")
})

test("Linux: missing secrets, a missing secret-tool and a failed store", async () => {
  const { calls, exec } = fakeSecretTool()
  const store = createSecretStore({ platform: "linux", exec })
  assert.equal(await store.get(NAME), null)
  // Nothing there: delete looks and does not call clear.
  assert.equal(await store.delete(NAME), false)
  assert.equal(calls.filter((c) => c.args[0] === "clear").length, 0)
  await store.set(NAME, "value")
  assert.equal(await store.delete(NAME), true)
  assert.equal(await store.get(NAME), null)
  // A lookup that finds nothing exits 1 silently: the store works.
  assert.equal(await store.available(), true)

  const missing = createSecretStore({ platform: "linux", exec: async () => ({ code: 127, stdout: "", stderr: "spawn secret-tool ENOENT" }) })
  assert.equal(await missing.available(), false)
  assert.equal(await missing.get(NAME), null)
  await assert.rejects(missing.set(NAME, "value"), /secret-tool could not be started/)

  const noBus = recorder(() => ({ code: 1, stderr: "secret-tool: Cannot autolaunch D-Bus without X11 $DISPLAY\n" }))
  const headless = createSecretStore({ platform: "linux", exec: noBus.exec })
  assert.equal(await headless.available(), false)
  await assert.rejects(headless.set(NAME, "s3cret value"), (err) => {
    assertPlain(err.message, "s3cret value")
    assert.match(err.message, /Cannot autolaunch D-Bus/)
    return true
  })
})

test("Windows: DPAPI through PowerShell, the secret on stdin, the encrypted text in <home>/secrets", async (t) => {
  const files = tempHome(t)
  const { calls, exec } = fakePowerShell()
  const store = createSecretStore({ platform: "win32", exec, home: files.home })
  assert.equal(store.kind, "dpapi")
  assert.match(store.describe(), /Windows DPAPI/)

  await store.set(NAME, TRICKY)
  assertNotInArgs(calls, TRICKY)
  assert.match(calls[0].file, /\\System32\\WindowsPowerShell\\v1\.0\\powershell\.exe$/)
  assert.deepEqual(calls[0].args.slice(0, 3), ["-NoProfile", "-NonInteractive", "-Command"])
  assert.equal(calls[0].input, TRICKY)
  // The scripts hold no double quote, which the Windows command line would mangle.
  for (const c of calls) assert.ok(!c.args.at(-1).includes('"'))

  const expected = join(files.home, "secrets", `${createHash("sha256").update(NAME).digest("hex")}.dpapi`)
  assert.deepEqual(readdirSync(join(files.home, "secrets")), [expected.split(/[\\/]/).pop()])
  const stored = readFileSync(expected, "utf8")
  assert.match(stored, /^[0-9a-f]+$/)
  assert.ok(!stored.includes(TRICKY))
  // The read back sends the encrypted text over stdin, not in the arguments.
  assert.equal(calls[1].input, stored)
  assertNotInArgs(calls, stored)
  assert.equal(await store.get(NAME), TRICKY)

  assert.equal(await store.delete(NAME), true)
  assert.equal(existsSync(expected), false)
  assert.equal(await store.delete(NAME), false)
  const before = calls.length
  assert.equal(await store.get(NAME), null)
  assert.equal(calls.length, before, "no PowerShell for a file that is not there")
})

test("Windows: names that differ only in case get their own file, and failures stay plain", async (t) => {
  const files = tempHome(t)
  const store = createSecretStore({ platform: "win32", exec: fakePowerShell().exec, home: files.home })
  await store.set("openai-api-key", "lower")
  await store.set("OpenAI-API-Key", "mixed")
  assert.equal(await store.get("openai-api-key"), "lower")
  assert.equal(await store.get("OpenAI-API-Key"), "mixed")
  // 200 character names still give a short file name.
  await store.set("n".repeat(200), "long name")
  for (const f of readdirSync(join(files.home, "secrets"))) assert.ok(f.length < 80)

  const failing = createSecretStore({ platform: "win32", home: files.home, exec: async () => ({ code: 1, stdout: "", stderr: "ConvertTo-SecureString : something about s3cret value\n" }) })
  await assert.rejects(failing.set(NAME, "s3cret value"), (err) => {
    assertPlain(err.message, "s3cret value")
    assert.match(err.message, /PowerShell stopped with exit code 1\.$/)
    return true
  })
  const empty = createSecretStore({ platform: "win32", home: files.home, exec: async () => ({ code: 0, stdout: "", stderr: "" }) })
  await assert.rejects(empty.set(NAME, "value"), /gave no encrypted text/)
  assert.throws(() => createSecretStore({ platform: "win32", exec: fakePowerShell().exec }), /needs the tool's local folder/)
})

test("other systems: no store, nothing runs, and set says so plainly", async () => {
  const { calls, exec } = recorder()
  const store = createSecretStore({ platform: "freebsd", exec })
  assert.equal(store.kind, "none")
  assert.equal(await store.available(), false)
  assert.equal(await store.get(NAME), null)
  assert.equal(await store.delete(NAME), false)
  await assert.rejects(store.set(NAME, "value"), (err) => {
    assertPlain(err.message, "value")
    return /no credential store/.test(err.message)
  })
  assert.equal(calls.length, 0)
  for (const platform of ["darwin", "linux", "win32", "freebsd"]) assertPlain(createSecretStore({ platform, exec, home: "/tmp/unused" }).describe())
})

test("defaultExec writes stdin, returns exit codes without throwing, and reports a missing program as 127", async () => {
  const echo = await defaultExec(process.execPath, ["-e", "let s='';process.stdin.on('data',(c)=>s+=c).on('end',()=>{process.stdout.write(s.toUpperCase());process.stderr.write('note');process.exit(3)})"], { input: "on stdin é" })
  assert.deepEqual(echo, { code: 3, stdout: "ON STDIN É", stderr: "note" })
  // A program that never reads its input does not break the call.
  const deaf = await defaultExec(process.execPath, ["-e", "process.exit(0)"], { input: "x".repeat(1_000_000) })
  assert.equal(deaf.code, 0)
  const missing = await defaultExec("/nonexistent/ai-data-removal-no-such-program", [])
  assert.equal(missing.code, 127)
})
