/**
 * The background job of the autopilot: one command, run every N minutes for
 * the current user, without admin rights.
 *
 *   macOS     a LaunchAgent in ~/Library/LaunchAgents, loaded with launchctl
 *   Linux     a systemd user service and timer in ~/.config/systemd/user
 *   Windows   a Task Scheduler task, made with schtasks
 *
 * A job is written to plain files, so it never holds a secret: the mailbox
 * password stays in the credential store (see ./secrets.js).
 */

import { chmodSync, existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { dirname, join, posix, win32 } from "node:path"
import { defaultExec } from "./secrets.js"

/**
 * @typedef {Object} Job
 * @property {string} [label]               the job's name, default "ai.blits.ai-data-removal"
 * @property {string[]} programArguments    the absolute path of the program first, then its arguments
 * @property {number} everyMinutes          a whole number from 5 to 1439 (Task Scheduler's limit)
 * @property {string} logFile               absolute; output and errors are added to the end
 * @property {Record<string, string>} [env] for example PATH; never a secret, it lands in a plain file.
 *                                          Not used on Windows: a task gets the person's own environment.
 */

/**
 * @typedef {Object} Scheduler
 * @property {(job: Job) => Promise<{ where: string, how: string }>} install   where: the file or task name; how: one sentence for the person
 * @property {(label?: string) => Promise<boolean>} remove                     true when something was removed
 * @property {(label?: string) => Promise<{ installed: boolean, where: string | null }>} status
 */

/** The job's name when the caller gives none. */
export const DEFAULT_LABEL = "ai.blits.ai-data-removal"

// The default job shows up under this friendlier name in Task Scheduler.
const WINDOWS_TASK_NAME = "AI Data Removal"
// schtasks refuses a /TR command longer than this.
const SCHTASKS_MAX_COMMAND = 261
const LAUNCHCTL = "/bin/launchctl"
const SYSTEMCTL = "systemctl"

const LABEL_RE = /^[a-z0-9][a-z0-9._-]{0,99}$/i
const ENV_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]*$/
// Control characters have no safe spelling in a plist, a unit file or a
// command line, and a scheduled command never needs one.
const CONTROL_RE = /[\u0000-\u001f\u007f]/

/**
 * The scheduler of this computer.
 * @param {{ platform?: string, exec?: import("./secrets.js").Exec, homeDir?: string, uid?: number, writeFile?: (file: string, content: string) => void }} [options] `writeFile` is for the tests
 * @returns {Scheduler}
 */
export function createScheduler({ platform = process.platform, exec = defaultExec, homeDir = homedir(), uid = process.getuid?.(), writeFile = writeFileSync } = {}) {
  if (platform === "darwin") return launchdScheduler(exec, homeDir, uid)
  if (platform === "linux") return systemdScheduler(exec, homeDir)
  if (platform === "win32") return taskScheduler(exec, writeFile)
  return {
    async install() {
      throw new Error(`Background runs are not supported on this system (${platform}). Run the command from your own scheduler instead.`)
    },
    remove: async () => false,
    status: async () => ({ installed: false, where: null }),
  }
}

/**
 * The launchd property list of a job.
 * @param {Job} job
 * @returns {string}
 */
export function launchdPlist(job) {
  const j = normalizeJob(job, posix)
  const string = (value) => `<string>${xml(value)}</string>`
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
    '<plist version="1.0">',
    "<dict>",
    "  <key>Label</key>",
    `  ${string(j.label)}`,
    "  <key>ProgramArguments</key>",
    "  <array>",
    ...j.programArguments.map((a) => `    ${string(a)}`),
    "  </array>",
    "  <key>StartInterval</key>",
    `  <integer>${j.everyMinutes * 60}</integer>`,
    "  <key>RunAtLoad</key>",
    "  <true/>",
    "  <key>StandardOutPath</key>",
    `  ${string(j.logFile)}`,
    "  <key>StandardErrorPath</key>",
    `  ${string(j.logFile)}`,
    "  <key>EnvironmentVariables</key>",
    "  <dict>",
    ...Object.entries(j.env).flatMap(([name, value]) => [`    <key>${xml(name)}</key>`, `    ${string(value)}`]),
    "  </dict>",
    "  <key>ProcessType</key>",
    "  <string>Background</string>",
    "</dict>",
    "</plist>",
    "",
  ].join("\n")
}

/**
 * The systemd user service and timer of a job.
 * @param {Job} job
 * @returns {{ service: string, timer: string }}
 */
export function systemdUnits(job) {
  const j = normalizeJob(job, posix)
  const service = [
    "[Unit]",
    "Description=AI Data Removal autopilot",
    "",
    "[Service]",
    "Type=oneshot",
    // ExecStart expands $NAME, so a literal dollar sign is written twice.
    `ExecStart=${j.programArguments.map((a) => systemdQuote(a).replace(/\$/g, "$$$$")).join(" ")}`,
    ...Object.entries(j.env).map(([name, value]) => `Environment=${systemdQuote(`${name}=${value}`)}`),
    `StandardOutput=append:${j.logFile.replace(/%/g, "%%")}`,
    `StandardError=append:${j.logFile.replace(/%/g, "%%")}`,
    "",
  ].join("\n")
  const timer = [
    "[Unit]",
    `Description=Run AI Data Removal every ${j.everyMinutes} minutes`,
    "",
    "[Timer]",
    // A fresh timer whose boot time has passed fires at once; after that
    // each run is counted from the last one.
    "OnBootSec=2min",
    `OnUnitActiveSec=${j.everyMinutes}min`,
    "Persistent=true",
    "",
    "[Install]",
    "WantedBy=timers.target",
    "",
  ].join("\n")
  return { service, timer }
}

/**
 * The arguments for `schtasks` that create the task of a job. The command
 * goes through cmd.exe, because Task Scheduler itself cannot send output to
 * a file.
 * @param {Job} job
 * @returns {string[]}
 */
export function schtasksArguments(job) {
  const j = normalizeJob(job, win32)
  for (const value of [...j.programArguments, j.logFile]) {
    // cmd.exe expands %NAME% even inside quotes, and a double quote inside an
    // argument would end cmd's quoting early. Windows paths hold neither.
    if (/["%]/.test(value)) throw new Error("On Windows a scheduled command cannot hold a double quote or a percent sign.")
  }
  const inner = [...j.programArguments.map(windowsQuote), ">>", windowsQuote(j.logFile), "2>&1"].join(" ")
  // With /s, cmd takes off only the outer pair of quotes and runs the rest as written.
  const command = `cmd.exe /d /s /c "${inner}"`
  if (command.length > SCHTASKS_MAX_COMMAND) {
    throw new Error(`The command for Task Scheduler is ${command.length} characters long and Task Scheduler takes at most ${SCHTASKS_MAX_COMMAND}. Install the tool or keep its log in a folder with a shorter path.`)
  }
  return ["/Create", "/F", "/SC", "MINUTE", "/MO", String(j.everyMinutes), "/TN", taskName(j.label), "/TR", command]
}

/**
 * For a command Task Scheduler finds too long: a small .cmd file beside the
 * log file that holds the command, and the schtasks arguments that run it.
 * @param {Job} job
 * @returns {{ file: string, content: string, args: string[] }}
 */
export function windowsWrapper(job) {
  const j = normalizeJob(job, win32)
  for (const value of [...j.programArguments, j.logFile]) {
    if (/["%]/.test(value)) throw new Error("On Windows a scheduled command cannot hold a double quote or a percent sign.")
  }
  const file = win32.join(win32.dirname(j.logFile), `${j.label}.cmd`)
  const inner = [...j.programArguments.map(windowsQuote), ">>", windowsQuote(j.logFile), "2>&1"].join(" ")
  const command = `cmd.exe /d /c ${windowsQuote(file)}`
  if (command.length > SCHTASKS_MAX_COMMAND) {
    throw new Error(`The tool's folder has a path too long for Task Scheduler (${command.length} characters, at most ${SCHTASKS_MAX_COMMAND}). Keep the tool's files in a folder with a shorter path (--home).`)
  }
  return { file, content: `@echo off\r\n${inner}\r\n`, args: ["/Create", "/F", "/SC", "MINUTE", "/MO", String(j.everyMinutes), "/TN", taskName(j.label), "/TR", command] }
}

/**
 * A crontab line for systems without systemd: the nearest cron can get to
 * every N minutes (every hour or every few hours from 60 minutes on).
 * @param {Job} job
 * @returns {string}
 */
export function cronLine(job) {
  const j = normalizeJob(job, posix)
  const n = j.everyMinutes
  const when = n < 60 ? `*/${n} * * * *` : `0 */${Math.min(23, Math.round(n / 60))} * * *`
  const env = Object.entries(j.env).map(([name, value]) => shellQuote(`${name}=${value}`))
  const command = [...(env.length ? ["env", ...env] : []), ...j.programArguments.map(shellQuote)].join(" ")
  // cron turns a bare % into a line break.
  return `${when} ${command} >> ${shellQuote(j.logFile)} 2>&1`.replace(/%/g, "\\%")
}

/**
 * Fill in the defaults and check a job, so no value can break out of the
 * file or command line it is written into.
 * @param {Job} job
 * @param {typeof posix} paths the path rules of the system the job is for
 */
function normalizeJob(job, paths) {
  const label = job?.label ?? DEFAULT_LABEL
  checkLabel(label)
  const args = job?.programArguments
  if (!Array.isArray(args) || args.length === 0 || !args.every((a) => typeof a === "string" && a.length > 0 && !CONTROL_RE.test(a))) {
    throw new Error("A job needs programArguments: the program and its arguments as text, without line breaks or other control characters.")
  }
  if (!paths.isAbsolute(args[0])) throw new Error("The program of a job must be given with its full path, because a background job does not search PATH the way a terminal does.")
  const everyMinutes = job.everyMinutes
  if (!Number.isInteger(everyMinutes) || everyMinutes < 5 || everyMinutes > 1439) throw new Error("A job runs every 5 to 1439 minutes, given as a whole number.")
  const logFile = job.logFile
  if (typeof logFile !== "string" || CONTROL_RE.test(logFile) || !paths.isAbsolute(logFile)) throw new Error("A job needs a log file with its full path.")
  const env = job.env ?? {}
  if (typeof env !== "object" || Array.isArray(env)) throw new Error("The environment of a job is a list of names and values.")
  for (const [name, value] of Object.entries(env)) {
    if (!ENV_NAME_RE.test(name) || typeof value !== "string" || CONTROL_RE.test(value)) {
      throw new Error("Environment names hold letters, digits and _ only, and values hold no line breaks or other control characters.")
    }
  }
  return { label, programArguments: [...args], everyMinutes, logFile, env: { ...env } }
}

/**
 * The label ends up in file names and launchctl and systemctl arguments.
 * @param {unknown} label
 */
function checkLabel(label) {
  if (typeof label !== "string" || !LABEL_RE.test(label)) throw new Error("A job label starts with a letter or digit and holds only letters, digits, dots, _ and -, at most 100 characters.")
}

/** @param {string} value */
function xml(value) {
  return value.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;" })[c])
}

/**
 * A double quoted systemd value: backslash escapes inside the quotes, and
 * %% for a literal percent sign, which systemd reads as a specifier.
 * @param {string} value
 */
function systemdQuote(value) {
  return `"${value.replace(/[\\"]/g, (c) => `\\${c}`).replace(/%/g, "%%")}"`
}

/**
 * Quote one argument for a Windows command line read by cmd.exe and then by
 * the program (the usual Microsoft C rules). Quotes only when needed, to stay
 * under Task Scheduler's length limit. Backslashes count only right before a
 * double quote, so only a run at the very end is doubled.
 * @param {string} value
 */
function windowsQuote(value) {
  if (value && !/[\s&|<>^(),;=]/.test(value)) return value
  return `"${value.replace(/(\\*)$/, "$1$1")}"`
}

/** @param {string} value */
function shellQuote(value) {
  return `'${value.replace(/'/g, "'\\''")}'`
}

/** @param {number} n */
function everyText(n) {
  return `every ${n} minutes`
}

/**
 * A plain error for a failed scheduler command, with what it said.
 * @param {string} what
 * @param {string} program
 * @param {import("./secrets.js").ExecResult} result
 */
function toolError(what, program, result) {
  if (result.code === 127) return new Error(`${what}: ${program} could not be started.`)
  const said = String(result.stderr || result.stdout || "").split("\n").map((l) => l.trim()).find(Boolean)?.slice(0, 300)
  return new Error(`${what}: ${program} stopped with exit code ${result.code}${said ? ` and said: ${said}` : "."}`)
}

/**
 * Write a file readable by this user only, also when it was there before
 * with other rights.
 * @param {string} file
 * @param {string} text
 */
function writePrivate(file, text) {
  writeFileSync(file, text, { encoding: "utf8", mode: 0o600 })
  chmodSync(file, 0o600)
}

/** @param {string} label */
function taskName(label) {
  return label === DEFAULT_LABEL ? WINDOWS_TASK_NAME : label
}

// macOS: launchd.

/**
 * @param {import("./secrets.js").Exec} exec
 * @param {string} homeDir
 * @param {number | undefined} uid
 * @returns {Scheduler}
 */
function launchdScheduler(exec, homeDir, uid) {
  const dir = join(homeDir, "Library", "LaunchAgents")
  const plistFor = (label) => join(dir, `${label}.plist`)
  const domain = () => {
    if (!Number.isInteger(uid)) throw new Error("The user id is unknown, so launchd cannot be told whose job this is.")
    return `gui/${uid}`
  }
  return {
    async install(job) {
      const j = normalizeJob(job, posix)
      const target = domain()
      const file = plistFor(j.label)
      // launchd does not make the folder of the log file; without it the job never starts.
      mkdirSync(dirname(j.logFile), { recursive: true, mode: 0o700 })
      mkdirSync(dir, { recursive: true })
      writePrivate(file, launchdPlist(j))
      // A job that is loaded keeps its old settings until it is unloaded; when
      // none is loaded this fails, which is fine.
      await exec(LAUNCHCTL, ["bootout", `${target}/${j.label}`])
      const r = await exec(LAUNCHCTL, ["bootstrap", target, file])
      if (r.code !== 0) {
        // Otherwise the half made job would start at the next login.
        rmSync(file, { force: true })
        throw toolError("launchd did not load the job", "launchctl", r)
      }
      return { where: file, how: `launchd starts it ${everyText(j.everyMinutes)} while you are logged in to this Mac, and once right away.` }
    },
    async remove(label = DEFAULT_LABEL) {
      checkLabel(label)
      const unloaded = await exec(LAUNCHCTL, ["bootout", `${domain()}/${label}`])
      const file = plistFor(label)
      const had = existsSync(file)
      rmSync(file, { force: true })
      return had || unloaded.code === 0
    },
    async status(label = DEFAULT_LABEL) {
      checkLabel(label)
      const file = plistFor(label)
      if (!existsSync(file)) return { installed: false, where: null }
      const r = await exec(LAUNCHCTL, ["print", `${domain()}/${label}`])
      return { installed: r.code === 0, where: file }
    },
  }
}

// Linux: a systemd user timer.

/**
 * @param {import("./secrets.js").Exec} exec
 * @param {string} homeDir
 * @returns {Scheduler}
 */
function systemdScheduler(exec, homeDir) {
  const dir = join(homeDir, ".config", "systemd", "user")
  const filesFor = (label) => ({ service: join(dir, `${label}.service`), timer: join(dir, `${label}.timer`) })
  const removeFiles = (files) => {
    rmSync(files.service, { force: true })
    rmSync(files.timer, { force: true })
  }
  return {
    async install(job) {
      const j = normalizeJob(job, posix)
      const units = systemdUnits(j)
      const files = filesFor(j.label)
      // systemd makes the log file but not its folder.
      mkdirSync(dirname(j.logFile), { recursive: true, mode: 0o700 })
      mkdirSync(dir, { recursive: true })
      writePrivate(files.service, units.service)
      writePrivate(files.timer, units.timer)
      const reload = await exec(SYSTEMCTL, ["--user", "daemon-reload"])
      if (reload.code !== 0) {
        removeFiles(files)
        const why = reload.code === 127 ? "systemctl was not found, so this system has no systemd to run the job" : toolError("systemd for your user did not answer", "systemctl", reload).message
        throw new Error(`${why}. A cron line does the same; add it with crontab -e:\n${cronLine(j)}`)
      }
      const enable = await exec(SYSTEMCTL, ["--user", "enable", "--now", `${j.label}.timer`])
      if (enable.code !== 0) {
        removeFiles(files)
        await exec(SYSTEMCTL, ["--user", "daemon-reload"])
        throw toolError("systemd did not start the timer", "systemctl", enable)
      }
      return {
        where: files.timer,
        how: `systemd starts it ${everyText(j.everyMinutes)} while you are logged in; to keep it going after you log out, run: loginctl enable-linger`,
      }
    },
    async remove(label = DEFAULT_LABEL) {
      checkLabel(label)
      const files = filesFor(label)
      const had = existsSync(files.service) || existsSync(files.timer)
      const disabled = await exec(SYSTEMCTL, ["--user", "disable", "--now", `${label}.timer`])
      removeFiles(files)
      if (had) await exec(SYSTEMCTL, ["--user", "daemon-reload"])
      return had || disabled.code === 0
    },
    async status(label = DEFAULT_LABEL) {
      checkLabel(label)
      const files = filesFor(label)
      if (!existsSync(files.timer)) return { installed: false, where: null }
      const r = await exec(SYSTEMCTL, ["--user", "is-active", `${label}.timer`])
      return { installed: r.code === 0, where: files.timer }
    },
  }
}

// Windows: Task Scheduler.

/**
 * @param {import("./secrets.js").Exec} exec
 * @returns {Scheduler}
 */
function taskScheduler(exec, writeFile = writeFileSync) {
  // The full path, so a schtasks.exe earlier on PATH is never picked up.
  const schtasks = win32.join(process.env.SystemRoot || "C:\\Windows", "System32", "schtasks.exe")
  return {
    async install(job) {
      const j = normalizeJob(job, win32)
      // cmd.exe cannot add to a file in a folder that does not exist, and then the program does not run at all.
      mkdirSync(dirname(j.logFile), { recursive: true })
      let args
      try {
        args = schtasksArguments(j)
      } catch (err) {
        if (!/at most \d+/.test(String(err?.message))) throw err
        // The command is too long for Task Scheduler: it goes into a small file beside the log, and the task runs that file.
        const wrapper = windowsWrapper(j)
        writeFile(wrapper.file, wrapper.content)
        args = wrapper.args
      }
      const r = await exec(schtasks, args)
      if (r.code !== 0) throw toolError("Task Scheduler did not make the task", "schtasks", r)
      return { where: taskName(j.label), how: `Task Scheduler starts it ${everyText(j.everyMinutes)} while you are signed in to Windows.` }
    },
    async remove(label = DEFAULT_LABEL) {
      checkLabel(label)
      return (await exec(schtasks, ["/Delete", "/F", "/TN", taskName(label)])).code === 0
    },
    async status(label = DEFAULT_LABEL) {
      checkLabel(label)
      const r = await exec(schtasks, ["/Query", "/TN", taskName(label)])
      return r.code === 0 ? { installed: true, where: taskName(label) } : { installed: false, where: null }
    },
  }
}
