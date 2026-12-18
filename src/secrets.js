/**
 * Secrets kept in the operating system's own credential store, so the
 * autopilot can send without a person typing the app password each time:
 *
 *   macOS     the Keychain, through /usr/bin/security
 *   Linux     the Secret Service (GNOME Keyring, KWallet), through secret-tool
 *   Windows   a file in <home>/secrets that DPAPI encrypts for this Windows user
 *
 * A secret never goes into a process argument list (other users can read
 * those with `ps`), never into a plain file, a log or an error message. It
 * travels to the helper program over stdin and back over stdout only.
 */

import { spawn } from "node:child_process"
import { createHash } from "node:crypto"
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { join, win32 } from "node:path"

/**
 * @typedef {Object} ExecResult
 * @property {number} code    the exit code, 127 when the program could not be started
 * @property {string} stdout
 * @property {string} stderr
 */

/**
 * Runs a program without a shell. Never throws on a non zero exit.
 * @typedef {(file: string, args: string[], options?: { input?: string, timeoutMs?: number }) => Promise<ExecResult>} Exec
 */

/**
 * @typedef {Object} SecretStore
 * @property {"keychain" | "secret-service" | "dpapi" | "none"} kind
 * @property {() => string} describe                                   where the secrets go, in one plain sentence part
 * @property {() => Promise<boolean>} available                        the helper program exists and answers
 * @property {(name: string) => Promise<string | null>} get            null when absent or the store is missing
 * @property {(name: string, value: string) => Promise<void>} set      throws a plain Error when it fails
 * @property {(name: string) => Promise<boolean>} delete               true when something was removed
 */

/** The service name every secret of this tool is filed under. */
export const SECRET_SERVICE = "ai-data-removal"

const NAME_RE = /^[a-z0-9][a-z0-9:@._+-]{0,199}$/i
const SECURITY = "/usr/bin/security"
const SECRET_TOOL = "secret-tool"

// `security -i` reads its commands in chunks of 4095 bytes. A longer line is
// split: the first part is stored as a cut off secret and the rest comes back
// as an "unknown command" error that repeats part of the secret. Measured on
// macOS 27; the margin covers other versions.
const MAX_SECURITY_LINE_BYTES = 4000
/** How long a helper program may take before the tool stops waiting for it. */
const HELPER_TIMEOUT_MS = 60_000

/**
 * Run a program without a shell, write `input` to its stdin and close it.
 * Resolves with the exit code and the output; never rejects, so a missing
 * program reads as exit code 127, like in a shell, and one that does not
 * answer in time as 124.
 * @type {Exec}
 */
export function defaultExec(file, args, { input, timeoutMs = HELPER_TIMEOUT_MS } = {}) {
  return new Promise((resolve) => {
    let settled = false
    let timer = null
    const finish = (result) => {
      if (settled) return
      settled = true
      if (timer) clearTimeout(timer)
      resolve(result)
    }
    let child
    try {
      child = spawn(file, args, { stdio: ["pipe", "pipe", "pipe"], windowsHide: true })
    } catch (err) {
      finish({ code: 127, stdout: "", stderr: String(err?.message ?? err) })
      return
    }
    const out = []
    const errs = []
    child.stdout.on("data", (chunk) => out.push(chunk))
    child.stderr.on("data", (chunk) => errs.push(chunk))
    child.on("error", (err) => finish({ code: 127, stdout: "", stderr: String(err?.message ?? err) }))
    child.on("close", (code) => finish({ code: code ?? 1, stdout: Buffer.concat(out).toString("utf8"), stderr: Buffer.concat(errs).toString("utf8") }))
    // A program that exits without reading its input closes the pipe early;
    // that is not an error worth crashing over.
    child.stdin.on("error", () => {})
    child.stdin.end(input ?? "")
    // A helper that waits for a window nobody sees (a locked keychain in a
    // background run) must not hold the whole run forever.
    timer = setTimeout(() => {
      child.kill()
      finish({ code: 124, stdout: "", stderr: "the helper program did not answer in time" })
    }, timeoutMs)
    timer.unref?.()
  })
}

/**
 * The credential store of this computer.
 * @param {{ platform?: string, exec?: Exec, home?: string }} [options] `home` is the tool's local folder, used on Windows only
 * @returns {SecretStore}
 */
export function createSecretStore({ platform = process.platform, exec = defaultExec, home } = {}) {
  const backend = pickBackend(platform, exec, home)
  return {
    kind: backend.kind,
    describe: () => backend.description,
    available: () => backend.available(),
    async get(name) {
      checkName(name)
      return backend.get(name)
    },
    async set(name, value) {
      checkName(name)
      checkValue(value)
      await backend.set(name, value)
      // Read it back: a helper can report success and still keep something
      // else (a cut off line, a changed character). A wrong secret would only
      // show up later as a refused login in a run nobody watches.
      const back = await backend.get(name)
      if (back !== value) {
        await backend.remove(name)
        throw new Error(`The secret went to ${backend.description}, but reading it back gave something else, so it was removed again. Nothing was stored.`)
      }
    },
    async delete(name) {
      checkName(name)
      return backend.remove(name)
    },
  }
}

/**
 * Throw on a name that could change the meaning of a helper's arguments.
 * The name itself is not repeated, in case a secret was passed by mistake.
 * @param {unknown} name
 */
function checkName(name) {
  if (typeof name !== "string" || !NAME_RE.test(name)) {
    throw new Error("A secret name starts with a letter or digit and holds only letters, digits and : @ . _ + -, at most 200 characters.")
  }
}

/**
 * Throw on a value no store can keep and give back unchanged.
 * @param {unknown} value
 */
function checkValue(value) {
  if (typeof value !== "string" || value.length === 0) throw new Error("The secret is empty, so there is nothing to store.")
  // Every helper reads the secret as one line, and get() trims one line end.
  if (/[\r\n\0]/.test(value)) throw new Error("The secret holds a line break or a NUL character, which cannot be stored.")
}

/**
 * The first line a helper printed on stderr, for an error message, unless it
 * repeats a piece of the secret (`security -i` echoes a line it cannot
 * parse). Pieces of six characters: shorter ones match ordinary words in
 * normal messages and would hide every useful explanation.
 * @param {string} stderr
 * @param {string} [secret]
 */
function safeDetail(stderr, secret) {
  const line = (String(stderr ?? "").split("\n").map((l) => l.trim()).find(Boolean) ?? "").slice(0, 200)
  if (!line || !secret) return line
  const size = Math.min(6, secret.length)
  for (let i = 0; i + size <= secret.length; i++) if (line.includes(secret.slice(i, i + size))) return ""
  return line
}

/**
 * A plain error for a failed helper call, with its exit code and, when safe,
 * what it said.
 * @param {string} what
 * @param {string} program
 * @param {ExecResult} result
 * @param {string} [secret]
 */
function helperError(what, program, result, secret) {
  if (result.code === 127) return new Error(`${what}: ${program} could not be started. Is it installed?`)
  const detail = safeDetail(result.stderr, secret)
  return new Error(`${what}: ${program} stopped with exit code ${result.code}${detail ? ` and said: ${detail}` : "."}`)
}

/** Remove exactly one line end, so spaces inside and at the end of a secret stay. */
function withoutLineEnd(text) {
  return text.replace(/\r?\n$/, "")
}

/**
 * @param {string} platform
 * @param {Exec} exec
 * @param {string | undefined} home
 */
function pickBackend(platform, exec, home) {
  if (platform === "darwin") return keychainBackend(exec)
  if (platform === "linux") return secretServiceBackend(exec)
  if (platform === "win32") return dpapiBackend(exec, home)
  return noBackend()
}

// macOS: the Keychain.

/**
 * Quote a value for the command parser of `security -i`: inside double
 * quotes a backslash escapes the next character, so backslashes and double
 * quotes get one. Checked by round trips on a real Keychain.
 * @param {string} value
 */
function keychainQuote(value) {
  return `"${value.replace(/[\\"]/g, (c) => `\\${c}`)}"`
}

/**
 * The password from the stderr of `security find-generic-password -g`.
 * `-w` is not used: it prints a value with a tab or a non ASCII character as
 * bare hex, the same output a literal hex password gives. `-g` marks hex with
 * 0x, and uses it for every value with a backslash or a non printable byte,
 * so the quoted form never holds an escape.
 * @param {string} stderr
 * @returns {string | null}
 */
function parseKeychainPassword(stderr) {
  const line = String(stderr ?? "").split("\n").find((l) => l.startsWith("password:"))
  if (line === undefined) return null
  const rest = line.slice("password:".length).replace(/^ /, "")
  if (rest === "") return ""
  const hex = /^0x([0-9a-f]*)(?:\s|$)/i.exec(rest)
  if (hex) return Buffer.from(hex[1], "hex").toString("utf8")
  if (rest.length >= 2 && rest.startsWith('"') && rest.endsWith('"')) return rest.slice(1, -1)
  return null
}

/** @param {Exec} exec */
function keychainBackend(exec) {
  return {
    kind: /** @type {const} */ ("keychain"),
    description: `the macOS Keychain (login keychain, item ${SECRET_SERVICE})`,
    async available() {
      return (await exec(SECURITY, ["default-keychain"])).code === 0
    },
    async get(name) {
      const r = await exec(SECURITY, ["find-generic-password", "-s", SECRET_SERVICE, "-a", name, "-g"])
      return r.code === 0 ? parseKeychainPassword(r.stderr) : null
    },
    async set(name, value) {
      // `security add-generic-password -w <value>` would put the secret in
      // the argument list; the interactive mode reads the same command from
      // stdin instead.
      const line = `add-generic-password -U -s ${SECRET_SERVICE} -a "${name}" -w ${keychainQuote(value)}\n`
      if (Buffer.byteLength(line) > MAX_SECURITY_LINE_BYTES) throw new Error("The secret is too long for the macOS Keychain helper (at most about 3,900 bytes).")
      const r = await exec(SECURITY, ["-i"], { input: line })
      if (r.code !== 0) throw helperError("The macOS Keychain did not store the secret", "security", r, value)
    },
    async remove(name) {
      return (await exec(SECURITY, ["delete-generic-password", "-s", SECRET_SERVICE, "-a", name])).code === 0
    },
  }
}

// Linux: the Secret Service, through secret-tool from libsecret.

/** @param {Exec} exec */
function secretServiceBackend(exec) {
  const lookup = async (name) => {
    const r = await exec(SECRET_TOOL, ["lookup", "service", SECRET_SERVICE, "account", name])
    return r.code === 0 ? withoutLineEnd(r.stdout) : null
  }
  return {
    kind: /** @type {const} */ ("secret-service"),
    description: `the Secret Service of your desktop (GNOME Keyring or KWallet, items of service ${SECRET_SERVICE})`,
    async available() {
      // A lookup that finds nothing exits 1 without a word; a missing
      // program or an unreachable keyring says why on stderr.
      const r = await exec(SECRET_TOOL, ["lookup", "service", SECRET_SERVICE, "account", "availability-check"])
      return r.code === 0 || (r.code === 1 && r.stderr.trim() === "")
    },
    get: lookup,
    async set(name, value) {
      // With stdin not a terminal, secret-tool stores all of stdin as the
      // secret, so no line end is added.
      const r = await exec(SECRET_TOOL, ["store", `--label=AI Data Removal: ${name}`, "service", SECRET_SERVICE, "account", name], { input: value })
      if (r.code !== 0) throw helperError("The Secret Service did not store the secret", "secret-tool", r, value)
    },
    async remove(name) {
      // Look first, so the answer says whether something was really there.
      if ((await lookup(name)) === null) return false
      return (await exec(SECRET_TOOL, ["clear", "service", SECRET_SERVICE, "account", name])).code === 0
    },
  }
}

// Windows: DPAPI through Windows PowerShell 5.1, which every Windows 10 and
// 11 has. The scripts are fixed text without double quotes (those get mangled
// on the way through the Windows command line) and hold no secret. The secret
// goes in and out as raw UTF-8 bytes, because the console code page would
// change any character outside ASCII.

const DPAPI_ENCRYPT = [
  "$ErrorActionPreference = 'Stop'",
  "$buffer = New-Object System.IO.MemoryStream",
  "[Console]::OpenStandardInput().CopyTo($buffer)",
  "$plain = [System.Text.Encoding]::UTF8.GetString($buffer.ToArray())",
  "if ($plain.Length -eq 0) { exit 3 }",
  "$secure = ConvertTo-SecureString -String $plain -AsPlainText -Force",
  "$plain = $null",
  "[Console]::Out.Write((ConvertFrom-SecureString -SecureString $secure))",
].join("; ")

const DPAPI_DECRYPT = [
  "$ErrorActionPreference = 'Stop'",
  "$secure = ConvertTo-SecureString -String ([Console]::In.ReadToEnd().Trim())",
  "$bytes = [System.Text.Encoding]::UTF8.GetBytes((New-Object System.Net.NetworkCredential('', $secure)).Password)",
  "$out = [Console]::OpenStandardOutput()",
  "$out.Write($bytes, 0, $bytes.Length)",
  "$out.Flush()",
].join("; ")

const DPAPI_CHECK = "if (Get-Command ConvertFrom-SecureString -ErrorAction SilentlyContinue) { exit 0 } else { exit 1 }"

/**
 * @param {Exec} exec
 * @param {string | undefined} home
 */
function dpapiBackend(exec, home) {
  if (!home) throw new Error("On Windows the secret store needs the tool's local folder (home) to keep its encrypted files in.")
  // The full path, so a powershell.exe earlier on PATH is never picked up.
  const powershell = win32.join(process.env.SystemRoot || "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe")
  const run = (script, input) => exec(powershell, ["-NoProfile", "-NonInteractive", "-Command", script], { input })
  const dir = join(home, "secrets")
  // A hash keeps the file name short (Windows allows 255 characters, a hex
  // name of 200 characters would need 400) and apart for names that differ
  // only in case, which the Windows file system would mix up.
  const fileFor = (name) => join(dir, `${createHash("sha256").update(name, "utf8").digest("hex")}.dpapi`)
  return {
    kind: /** @type {const} */ ("dpapi"),
    description: `a file in ${dir} that Windows DPAPI encrypts for your Windows user account`,
    async available() {
      return (await run(DPAPI_CHECK)).code === 0
    },
    async get(name) {
      const file = fileFor(name)
      if (!existsSync(file)) return null
      // The encrypted text only opens for this Windows user, but it still
      // goes over stdin rather than into the argument list.
      const r = await run(DPAPI_DECRYPT, readFileSync(file, "utf8"))
      return r.code === 0 ? withoutLineEnd(r.stdout) : null
    },
    async set(name, value) {
      const r = await run(DPAPI_ENCRYPT, value)
      if (r.code !== 0) throw helperError("Windows DPAPI did not encrypt the secret", "PowerShell", r, value)
      const encrypted = r.stdout.trim()
      if (!/^[0-9a-f]+$/i.test(encrypted)) throw new Error("Windows DPAPI did not encrypt the secret: PowerShell gave no encrypted text.")
      mkdirSync(dir, { recursive: true, mode: 0o700 })
      writeFileSync(fileFor(name), encrypted, { encoding: "utf8", mode: 0o600 })
    },
    async remove(name) {
      const file = fileFor(name)
      if (!existsSync(file)) return false
      rmSync(file, { force: true })
      return true
    },
  }
}

// Any other system: nothing to store in.

function noBackend() {
  return {
    kind: /** @type {const} */ ("none"),
    description: "no credential store (this system has no macOS Keychain, Secret Service or Windows DPAPI that the tool can use)",
    available: async () => false,
    get: async () => null,
    async set() {
      throw new Error("This system has no credential store the tool can use (the macOS Keychain, the Secret Service on Linux or Windows DPAPI), so the secret was not stored.")
    },
    remove: async () => false,
  }
}
