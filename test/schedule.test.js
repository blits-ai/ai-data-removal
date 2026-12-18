// The background job: the launchd plist, the systemd units, the schtasks
// command, and install, remove and status per system. launchctl, systemctl
// and schtasks are fakes that record their calls, and every file lands in a
// temporary home; no test loads a real job.

import assert from "node:assert/strict"
import { existsSync, readFileSync, statSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"
import { createScheduler, cronLine, DEFAULT_LABEL, launchdPlist, schtasksArguments, systemdUnits, windowsWrapper } from "../src/schedule.js"
import { tempHome } from "./support/helpers.js"

const JOB = Object.freeze({
  programArguments: ["/Users/some one/.nvm/versions/node/v24/bin/node", "/opt/a&b <c>/cli.js", "autopilot", 'say "hi" \\ 50% $HOME'],
  everyMinutes: 30,
  logFile: "/Users/some one/.ai-data-removal/auto & pilot.log",
  env: { PATH: "/usr/local/bin:/usr/bin:/bin", AI_DATA_REMOVAL_HOME: "/Users/some one/<home> & 'x'" },
})

/** Record every call and answer with `answer(call)`, or a plain success. */
function recorder(answer = () => undefined) {
  const calls = []
  const exec = async (file, args, options = {}) => {
    calls.push({ file, args: [...args], input: options.input })
    return { code: 0, stdout: "", stderr: "", ...(await answer({ file, args })) }
  }
  return { calls, exec }
}

/** A job whose files stay inside the temporary home. */
function localJob(home, extra = {}) {
  return { programArguments: ["/usr/local/bin/node", "/opt/ai-data-removal/bin/ai-data-removal.js", "autopilot"], everyMinutes: 15, logFile: join(home, "logs", "autopilot.log"), env: { PATH: "/usr/bin:/bin" }, ...extra }
}

/** Messages follow the writing rules. */
function assertPlain(message) {
  assert.doesNotMatch(message, /[–—]| - /)
  assert.doesNotMatch(message, /\bBlits\b(?!\.ai)/)
}

// The words of a systemd command line, read the way systemd reads them:
// quotes with backslash escapes, then %% and $$ back to one character.
function systemdWords(line) {
  const words = []
  const re = /"((?:[^"\\]|\\.)*)"|(\S+)/g
  for (const m of line.matchAll(re)) words.push((m[1] !== undefined ? m[1].replace(/\\(.)/g, "$1") : m[2]).replace(/%%/g, "%").replace(/\$\$/g, "$"))
  return words
}

// The arguments of a Windows command line as a C program reads them.
function msvcrtWords(line) {
  const words = []
  let word = ""
  let inQuotes = false
  let started = false
  for (let i = 0; i < line.length; i++) {
    const c = line[i]
    if (c === "\\") {
      let n = 0
      while (line[i] === "\\") (n++, i++)
      if (line[i] === '"') {
        word += "\\".repeat(Math.floor(n / 2))
        if (n % 2) word += '"'
        else (inQuotes = !inQuotes)
      } else {
        word += "\\".repeat(n)
        i--
      }
      started = true
    } else if (c === '"') {
      inQuotes = !inQuotes
      started = true
    } else if (/\s/.test(c) && !inQuotes) {
      if (started) words.push(word)
      word = ""
      started = false
    } else {
      word += c
      started = true
    }
  }
  if (started) words.push(word)
  return words
}

test("the launchd plist escapes XML and holds the interval, the log and the environment", () => {
  const xml = launchdPlist(JOB)
  assert.match(xml, /^<\?xml version="1\.0" encoding="UTF-8"\?>\n<!DOCTYPE plist/)
  assert.match(xml, /<key>Label<\/key>\n {2}<string>ai\.blits\.ai-data-removal<\/string>/)
  assert.ok(xml.includes("<string>/Users/some one/.nvm/versions/node/v24/bin/node</string>"))
  assert.ok(xml.includes("<string>/opt/a&amp;b &lt;c&gt;/cli.js</string>"))
  assert.ok(xml.includes("<string>say &quot;hi&quot; \\ 50% $HOME</string>"))
  assert.match(xml, /<key>StartInterval<\/key>\n {2}<integer>1800<\/integer>/)
  assert.match(xml, /<key>RunAtLoad<\/key>\n {2}<true\/>/)
  assert.match(xml, /<key>StandardOutPath<\/key>\n {2}<string>\/Users\/some one\/\.ai-data-removal\/auto &amp; pilot\.log<\/string>/)
  assert.match(xml, /<key>StandardErrorPath<\/key>\n {2}<string>\/Users\/some one\/\.ai-data-removal\/auto &amp; pilot\.log<\/string>/)
  assert.match(xml, /<key>PATH<\/key>\n {4}<string>\/usr\/local\/bin:\/usr\/bin:\/bin<\/string>/)
  assert.ok(xml.includes("<string>/Users/some one/&lt;home&gt; &amp; &apos;x&apos;</string>"))
  assert.match(xml, /<key>ProcessType<\/key>\n {2}<string>Background<\/string>/)
  // Every & left in the text starts an entity.
  assert.doesNotMatch(xml, /&(?!amp;|lt;|gt;|quot;|apos;)/)
  // The arguments come in order.
  const args = [...xml.split("<key>ProgramArguments</key>")[1].split("</array>")[0].matchAll(/<string>(.*)<\/string>/g)].map((m) => m[1])
  assert.equal(args.length, 4)
})

test("the systemd units quote ExecStart and Environment so systemd reads the same arguments back", () => {
  const { service, timer } = systemdUnits(JOB)
  const lines = service.split("\n")
  assert.ok(lines.includes("Type=oneshot"))
  const exec = lines.find((l) => l.startsWith("ExecStart="))
  assert.equal(exec, 'ExecStart="/Users/some one/.nvm/versions/node/v24/bin/node" "/opt/a&b <c>/cli.js" "autopilot" "say \\"hi\\" \\\\ 50%% $$HOME"')
  assert.deepEqual(systemdWords(exec.slice("ExecStart=".length)), JOB.programArguments)
  const env = lines.filter((l) => l.startsWith("Environment="))
  assert.deepEqual(env, ['Environment="PATH=/usr/local/bin:/usr/bin:/bin"', "Environment=\"AI_DATA_REMOVAL_HOME=/Users/some one/<home> & 'x'\""])
  assert.ok(lines.includes("StandardOutput=append:/Users/some one/.ai-data-removal/auto & pilot.log"))
  assert.ok(lines.includes("StandardError=append:/Users/some one/.ai-data-removal/auto & pilot.log"))
  assert.match(systemdUnits({ ...JOB, logFile: "/var/tmp/100%.log" }).service, /^StandardOutput=append:\/var\/tmp\/100%%\.log$/m)

  const t = timer.split("\n")
  for (const line of ["[Timer]", "OnBootSec=2min", "OnUnitActiveSec=30min", "Persistent=true", "[Install]", "WantedBy=timers.target"]) assert.ok(t.includes(line), line)
  assert.ok(systemdUnits({ ...JOB, everyMinutes: 240 }).timer.includes("OnUnitActiveSec=240min"))
})

test("the schtasks command goes through cmd.exe with Windows quoting and a log", () => {
  const job = {
    programArguments: ["C:\\Program Files\\nodejs\\node.exe", "C:\\Users\\someone\\AppData\\Roaming\\npm\\node_modules\\ai-data-removal\\bin\\ai-data-removal.js", "autopilot", "a&b", "C:\\dir with space\\"],
    everyMinutes: 20,
    logFile: "C:\\Users\\someone\\.ai-data-removal\\autopilot log.txt",
    env: { PATH: "C:\\ignored" },
  }
  const args = schtasksArguments(job)
  assert.deepEqual(args.slice(0, 9), ["/Create", "/F", "/SC", "MINUTE", "/MO", "20", "/TN", "AI Data Removal", "/TR"])
  const command = args[9]
  assert.equal(
    command,
    'cmd.exe /d /s /c ""C:\\Program Files\\nodejs\\node.exe" C:\\Users\\someone\\AppData\\Roaming\\npm\\node_modules\\ai-data-removal\\bin\\ai-data-removal.js autopilot "a&b" "C:\\dir with space\\\\" >> "C:\\Users\\someone\\.ai-data-removal\\autopilot log.txt" 2>&1"',
  )
  assert.ok(command.length <= 261)
  // What cmd runs after /s takes off the outer quotes, read the way node.exe reads it.
  const inner = command.slice('cmd.exe /d /s /c "'.length, -1)
  const [run, redirect] = inner.split(" >> ")
  assert.deepEqual(msvcrtWords(run), job.programArguments)
  assert.equal(redirect, '"C:\\Users\\someone\\.ai-data-removal\\autopilot log.txt" 2>&1')
  // The environment does not go into the task; Task Scheduler gives the person's own.
  assert.ok(!command.includes("ignored"))
  // Another label is its own task.
  assert.equal(schtasksArguments({ ...job, label: "ai.blits.test-job" })[7], "ai.blits.test-job")
})

test("schtasks: a double quote, a percent sign or a command over 261 characters is refused plainly", () => {
  const base = { programArguments: ["C:\\node.exe", "cli.js"], everyMinutes: 10, logFile: "C:\\log.txt" }
  for (const job of [
    { ...base, programArguments: ["C:\\node.exe", 'say "hi"'] },
    { ...base, programArguments: ["C:\\node.exe", "50%"] },
    { ...base, logFile: "C:\\%TEMP%\\log.txt" },
    { ...base, programArguments: ["C:\\node.exe", `C:\\${"long folder name\\".repeat(20)}cli.js`] },
  ]) {
    assert.throws(
      () => schtasksArguments(job),
      (err) => {
        assertPlain(err.message)
        return /double quote or a percent sign|at most 261/.test(err.message)
      },
    )
  }
  assert.throws(() => schtasksArguments({ ...base, programArguments: ["node.exe"] }), /full path/)
})

test("a job is checked before anything is written", () => {
  const bad = [
    { ...JOB, everyMinutes: 4 },
    { ...JOB, everyMinutes: 1440 },
    { ...JOB, everyMinutes: 7.5 },
    { ...JOB, everyMinutes: "30" },
    { ...JOB, programArguments: [] },
    { ...JOB, programArguments: ["node", "cli.js"] },
    { ...JOB, programArguments: ["/usr/bin/node", "two\nlines"] },
    { ...JOB, programArguments: ["/usr/bin/node", ""] },
    { ...JOB, logFile: "relative.log" },
    { ...JOB, logFile: "/tmp/a\nb.log" },
    { ...JOB, label: "../escape" },
    { ...JOB, label: "has space" },
    { ...JOB, env: { "BAD-NAME": "x" } },
    { ...JOB, env: { GOOD: "line\nbreak" } },
    { ...JOB, env: { GOOD: 1 } },
  ]
  for (const job of bad) {
    for (const build of [launchdPlist, systemdUnits, cronLine]) {
      assert.throws(
        () => build(job),
        (err) => {
          assertPlain(err.message)
          return true
        },
      )
    }
  }
  assert.ok(launchdPlist({ ...JOB, everyMinutes: 5 }))
  assert.ok(launchdPlist({ ...JOB, everyMinutes: 1439 }))
  assert.ok(launchdPlist({ ...JOB, env: undefined }).includes("<key>EnvironmentVariables</key>\n  <dict>\n  </dict>"))
})

test("the cron line quotes for the shell and escapes the percent sign", () => {
  assert.equal(
    cronLine(JOB),
    "*/30 * * * * env 'PATH=/usr/local/bin:/usr/bin:/bin' 'AI_DATA_REMOVAL_HOME=/Users/some one/<home> & '\\''x'\\''' '/Users/some one/.nvm/versions/node/v24/bin/node' '/opt/a&b <c>/cli.js' 'autopilot' 'say \"hi\" \\ 50\\% $HOME' >> '/Users/some one/.ai-data-removal/auto & pilot.log' 2>&1",
  )
  assert.match(cronLine({ ...JOB, everyMinutes: 120, env: {} }), /^0 \*\/2 \* \* \* '\/Users/)
})

test("macOS: install writes a private plist in LaunchAgents, then boots out and bootstraps the job", async (t) => {
  const { home } = tempHome(t)
  const { calls, exec } = recorder()
  const scheduler = createScheduler({ platform: "darwin", exec, homeDir: home, uid: 501 })
  const job = localJob(home)
  const result = await scheduler.install(job)

  const plist = join(home, "Library", "LaunchAgents", `${DEFAULT_LABEL}.plist`)
  assert.equal(result.where, plist)
  assertPlain(result.how)
  assert.match(result.how, /every 15 minutes/)
  assert.equal(readFileSync(plist, "utf8"), launchdPlist(job))
  assert.equal(statSync(plist).mode & 0o777, 0o600)
  assert.ok(existsSync(join(home, "logs")), "the folder of the log is made")
  assert.deepEqual(
    calls.map((c) => [c.file, ...c.args]),
    [
      ["/bin/launchctl", "bootout", `gui/501/${DEFAULT_LABEL}`],
      ["/bin/launchctl", "bootstrap", "gui/501", plist],
    ],
  )

  assert.deepEqual(await scheduler.status(), { installed: true, where: plist })
  assert.deepEqual(calls.at(-1).args, ["print", `gui/501/${DEFAULT_LABEL}`])

  assert.equal(await scheduler.remove(), true)
  assert.deepEqual(calls.at(-1).args, ["bootout", `gui/501/${DEFAULT_LABEL}`])
  assert.equal(existsSync(plist), false)
  assert.deepEqual(await scheduler.status(), { installed: false, where: null })
})

test("macOS: a plist that launchd refuses is removed again, and a job not loaded shows as not installed", async (t) => {
  const { home } = tempHome(t)
  const refusing = recorder(({ args }) => (args[0] === "bootstrap" ? { code: 5, stderr: "Bootstrap failed: 5: Input/output error\n" } : args[0] === "bootout" ? { code: 3 } : {}))
  const scheduler = createScheduler({ platform: "darwin", exec: refusing.exec, homeDir: home, uid: 501 })
  await assert.rejects(scheduler.install(localJob(home, { label: "ai.blits.test-job" })), (err) => {
    assertPlain(err.message)
    assert.equal(err.message, "launchd did not load the job: launchctl stopped with exit code 5 and said: Bootstrap failed: 5: Input/output error")
    return true
  })
  const plist = join(home, "Library", "LaunchAgents", "ai.blits.test-job.plist")
  assert.equal(existsSync(plist), false)
  // Nothing there, nothing loaded: remove says so.
  assert.equal(await scheduler.remove("ai.blits.test-job"), false)

  const notLoaded = recorder(({ args }) => (args[0] === "print" ? { code: 113 } : {}))
  const second = createScheduler({ platform: "darwin", exec: notLoaded.exec, homeDir: home, uid: 501 })
  await second.install(localJob(home))
  const where = join(home, "Library", "LaunchAgents", `${DEFAULT_LABEL}.plist`)
  assert.deepEqual(await second.status(), { installed: false, where })

  // undefined would fall back to process.getuid(); null is how a caller says it has none.
  await assert.rejects(createScheduler({ platform: "darwin", exec: notLoaded.exec, homeDir: home, uid: null }).install(localJob(home, { label: "ai.blits.no-uid" })), /user id is unknown/)
  assert.equal(existsSync(join(home, "Library", "LaunchAgents", "ai.blits.no-uid.plist")), false)
  await assert.rejects(second.status("../../etc/passwd"), /job label/)
})

test("Linux: install writes the service and timer, reloads systemd and enables the timer", async (t) => {
  const { home } = tempHome(t)
  const { calls, exec } = recorder()
  const scheduler = createScheduler({ platform: "linux", exec, homeDir: home })
  const job = localJob(home)
  const result = await scheduler.install(job)

  const dir = join(home, ".config", "systemd", "user")
  const units = systemdUnits(job)
  assert.equal(result.where, join(dir, `${DEFAULT_LABEL}.timer`))
  assertPlain(result.how)
  assert.match(result.how, /every 15 minutes.*loginctl enable-linger/)
  assert.equal(readFileSync(join(dir, `${DEFAULT_LABEL}.service`), "utf8"), units.service)
  assert.equal(readFileSync(join(dir, `${DEFAULT_LABEL}.timer`), "utf8"), units.timer)
  assert.equal(statSync(join(dir, `${DEFAULT_LABEL}.service`)).mode & 0o777, 0o600)
  assert.deepEqual(
    calls.map((c) => [c.file, ...c.args]),
    [
      ["systemctl", "--user", "daemon-reload"],
      ["systemctl", "--user", "enable", "--now", `${DEFAULT_LABEL}.timer`],
    ],
  )

  assert.deepEqual(await scheduler.status(), { installed: true, where: result.where })
  assert.deepEqual(calls.at(-1).args, ["--user", "is-active", `${DEFAULT_LABEL}.timer`])

  const before = calls.length
  assert.equal(await scheduler.remove(), true)
  assert.deepEqual(
    calls.slice(before).map((c) => c.args),
    [
      ["--user", "disable", "--now", `${DEFAULT_LABEL}.timer`],
      ["--user", "daemon-reload"],
    ],
  )
  assert.equal(existsSync(join(dir, `${DEFAULT_LABEL}.service`)), false)
  assert.equal(existsSync(join(dir, `${DEFAULT_LABEL}.timer`)), false)
  assert.deepEqual(await scheduler.status(), { installed: false, where: null })
})

test("Linux: without systemctl the error gives a cron line instead, and no unit file stays behind", async (t) => {
  const { home } = tempHome(t)
  const missing = recorder(() => ({ code: 127, stderr: "spawn systemctl ENOENT" }))
  const job = localJob(home)
  await assert.rejects(createScheduler({ platform: "linux", exec: missing.exec, homeDir: home }).install(job), (err) => {
    assertPlain(err.message)
    assert.match(err.message, /^systemctl was not found/)
    assert.match(err.message, /cron line/)
    assert.ok(err.message.endsWith(`\n${cronLine(job)}`))
    return true
  })
  const dir = join(home, ".config", "systemd", "user")
  assert.equal(existsSync(join(dir, `${DEFAULT_LABEL}.service`)), false)
  assert.equal(existsSync(join(dir, `${DEFAULT_LABEL}.timer`)), false)

  // A user manager that does not answer (no session bus) gets the same advice.
  const noBus = recorder(() => ({ code: 1, stderr: "Failed to connect to bus: No medium found\n" }))
  await assert.rejects(createScheduler({ platform: "linux", exec: noBus.exec, homeDir: home }).install(job), /Failed to connect to bus.*\n\*\/15 \* \* \* \*/s)

  const noEnable = recorder(({ args }) => (args[1] === "enable" ? { code: 1, stderr: "Failed to enable unit\n" } : {}))
  await assert.rejects(createScheduler({ platform: "linux", exec: noEnable.exec, homeDir: home }).install(job), /did not start the timer: systemctl stopped with exit code 1 and said: Failed to enable unit/)
  assert.equal(existsSync(join(dir, `${DEFAULT_LABEL}.timer`)), false)
  assert.deepEqual(noEnable.calls.at(-1).args, ["--user", "daemon-reload"])
})

test("Windows: install, remove and status run schtasks with the task name", async (t) => {
  const { home } = tempHome(t)
  const { calls, exec } = recorder(({ args }) => (args[0] === "/Query" && calls.some((c) => c.args[0] === "/Delete") ? { code: 1, stderr: "ERROR: The system cannot find the file specified.\n" } : {}))
  const scheduler = createScheduler({ platform: "win32", exec })
  // The log path is a temporary folder, so the folder made for it stays inside the test home.
  const job = localJob(home, { programArguments: ["C:\\Program Files\\nodejs\\node.exe", "C:\\tools\\cli.js", "autopilot"] })
  const result = await scheduler.install(job)
  assert.deepEqual(result.where, "AI Data Removal")
  assertPlain(result.how)
  assert.match(result.how, /Task Scheduler starts it every 15 minutes/)
  assert.ok(existsSync(join(home, "logs")))
  assert.match(calls[0].file, /\\System32\\schtasks\.exe$/)
  assert.deepEqual(calls[0].args, schtasksArguments(job))

  assert.deepEqual(await scheduler.status(), { installed: true, where: "AI Data Removal" })
  assert.deepEqual(calls.at(-1).args, ["/Query", "/TN", "AI Data Removal"])
  assert.equal(await scheduler.remove(), true)
  assert.deepEqual(calls.at(-1).args, ["/Delete", "/F", "/TN", "AI Data Removal"])
  assert.deepEqual(await scheduler.status(), { installed: false, where: null })

  const refusing = recorder(() => ({ code: 1, stderr: "ERROR: Access is denied.\n" }))
  await assert.rejects(createScheduler({ platform: "win32", exec: refusing.exec }).install(job), (err) => {
    assertPlain(err.message)
    assert.equal(err.message, "Task Scheduler did not make the task: schtasks stopped with exit code 1 and said: ERROR: Access is denied.")
    return true
  })
  assert.equal(await createScheduler({ platform: "win32", exec: refusing.exec }).remove("ai.blits.test-job"), false)
})

test("Windows: a command too long for Task Scheduler goes into a small file beside the log, and the task runs that file", async (t) => {
  const { home } = tempHome(t)
  const { calls, exec } = recorder()
  const written = []
  const scheduler = createScheduler({ platform: "win32", exec, writeFile: (file, content) => written.push({ file, content }) })
  const longPath = `C:\\Users\\a person with quite a long name\\AppData\\Roaming\\npm\\node_modules\\${"deep folder\\".repeat(12)}bin\\ai-data-removal.js`
  const job = { programArguments: ["C:\\Program Files\\nodejs\\node.exe", longPath, "autopilot", "--once"], everyMinutes: 60, logFile: "C:\\Users\\someone\\.ai-data-removal\\autopilot.log" }
  assert.throws(() => schtasksArguments(job), /at most 261/)
  const wrapper = windowsWrapper(job)
  assert.equal(wrapper.file, "C:\\Users\\someone\\.ai-data-removal\\ai.blits.ai-data-removal.cmd")
  assert.equal(wrapper.content, `@echo off\r\n"C:\\Program Files\\nodejs\\node.exe" "${longPath}" autopilot --once >> C:\\Users\\someone\\.ai-data-removal\\autopilot.log 2>&1\r\n`)
  assert.equal(wrapper.args[9], "cmd.exe /d /c C:\\Users\\someone\\.ai-data-removal\\ai.blits.ai-data-removal.cmd")
  // The install falls back to the wrapper on its own. The log folder it makes is a relative name on this system, so run from the test home.
  const cwd = process.cwd()
  process.chdir(home)
  t.after(() => process.chdir(cwd))
  await scheduler.install(job)
  assert.deepEqual(written, [{ file: wrapper.file, content: wrapper.content }])
  assert.deepEqual(calls[0].args, wrapper.args)
  // A percent sign would be expanded inside a .cmd file too.
  assert.throws(() => windowsWrapper({ ...job, programArguments: ["C:\\node.exe", "50%"] }), /double quote or a percent sign/)
})

test("other systems: install says plainly that background runs are not supported", async (t) => {
  const { home } = tempHome(t)
  const { calls, exec } = recorder()
  const scheduler = createScheduler({ platform: "aix", exec, homeDir: home })
  await assert.rejects(scheduler.install(localJob(home)), (err) => {
    assertPlain(err.message)
    return /not supported on this system \(aix\)/.test(err.message)
  })
  assert.equal(await scheduler.remove(), false)
  assert.deepEqual(await scheduler.status(), { installed: false, where: null })
  assert.equal(calls.length, 0)
})
