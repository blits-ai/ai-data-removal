/**
 * The command line: parse the arguments and run a command.
 */

import { readFileSync } from "node:fs"
import { join } from "node:path"
import { parseArgs } from "node:util"
import { autopilotCommand } from "./commands/autopilot.js"
import { UserError } from "./commands/common.js"
import { formsCommand } from "./commands/forms.js"
import { guidedCommand } from "./commands/guided.js"
import { handledCommand } from "./commands/handled.js"
import { listCommand } from "./commands/list.js"
import { previewCommand } from "./commands/preview.js"
import { sendCommand } from "./commands/send.js"
import { setupCommand } from "./commands/setup.js"
import { statusCommand } from "./commands/status.js"
import { updateDataCommand } from "./commands/update-data.js"
import { PACKAGE_ROOT, homeFiles, resolveHome } from "./paths.js"
import { InputEndedError, createPrompter } from "./prompt.js"

const COMMANDS = {
  autopilot: autopilotCommand,
  setup: setupCommand,
  list: listCommand,
  preview: previewCommand,
  send: sendCommand,
  forms: formsCommand,
  status: statusCommand,
  handled: handledCommand,
  "update-data": updateDataCommand,
}

const OPTIONS = {
  home: { type: "string" },
  help: { type: "boolean", short: "h" },
  version: { type: "boolean", short: "v" },
  // list
  channel: { type: "string" },
  country: { type: "string" },
  search: { type: "string" },
  mine: { type: "boolean" },
  json: { type: "boolean" },
  // preview
  out: { type: "string" },
  // send
  preset: { type: "string" },
  host: { type: "string" },
  port: { type: "string" },
  secure: { type: "boolean" },
  user: { type: "string" },
  from: { type: "string" },
  "min-delay": { type: "string" },
  "max-delay": { type: "string" },
  "per-day": { type: "string" },
  "test-mail": { type: "boolean" },
  "dry-run": { type: "boolean" },
  yes: { type: "boolean" },
  "retry-refused": { type: "boolean" },
  only: { type: "string" },
  // forms
  "include-both": { type: "boolean" },
  again: { type: "boolean" },
  browser: { type: "string" },
  model: { type: "string" },
  "no-ai": { type: "boolean" },
  // autopilot
  once: { type: "boolean" },
  install: { type: "boolean" },
  uninstall: { type: "boolean" },
  every: { type: "string" },
  "no-forms": { type: "boolean" },
  "no-replies": { type: "boolean" },
  headed: { type: "boolean" },
  // handled
  closed: { type: "boolean" },
}

export const HELP = `ai-data-removal: ask B2B contact databases and data vendors to delete your personal data,
from your own mailbox and in your own name. Nothing goes through Blits.ai.

Usage: ai-data-removal [command] [options]

Without a command, a guided run takes you through every step.

Commands:
  autopilot      the tool does it all: sends the requests, reads the answers in your mailbox,
                 answers standard questions, opens confirmation links, sends the web forms it can
                   --install (go on by itself in the background)  --uninstall  --every 60 (minutes)
                   --once  --yes  --no-forms  --no-replies  --no-ai  --headed
                   --dry-run (read the answers and say what the tool would do, nothing more)
  setup          your name, the addresses to remove, your country (saved on this computer)
  list           the providers and how each is reached
                   --channel mail|form|both  --country XX  --search text  --mine  --json
  preview        dry run: counts, and every mail as an .eml file to read. Sends nothing.
                   --out <folder>
  send           one mail per provider from your own mailbox over SMTP, paced and resumable
                   --preset gmail|outlook|microsoft365|yahoo|icloud|fastmail|custom
                   --host --port --secure --user --from
                   --min-delay 30 --max-delay 60 --per-day 100 (seconds, mails)
                   --test-mail  --dry-run  --yes  --only slug,slug  --retry-refused
  forms          the providers that only take a web form, in a visible browser window
                   --include-both  --again  --only slug,slug  --browser chrome|msedge
                   --model gpt-6-luna  --no-ai
  status         what went out, when, and what is still to do
  handled        tell the tool what you did yourself, so status no longer lists it as left for you
                   --only slug,slug  --closed (they removed your data or hold none)
  update-data    download the latest provider list from GitHub

Options for every command:
  --home <folder>   where the local files are (default ~/.ai-data-removal, or AI_DATA_REMOVAL_HOME)
  -h, --help        this help
  -v, --version     the version

Environment:
  AI_DATA_REMOVAL_SMTP_PASSWORD   the app password of your mailbox (otherwise asked, hidden)
  OPENAI_API_KEY                  your OpenAI key, for the optional AI step (forms and answers)
  AI_DATA_REMOVAL_MODEL           the AI model (default gpt-6-luna)
`

function version() {
  return JSON.parse(readFileSync(join(PACKAGE_ROOT, "package.json"), "utf8")).version
}

/**
 * @param {string[]} argv the arguments after the program name
 * @param {{ io?: import("./prompt.js").Prompter, env?: Record<string, string | undefined>, seams?: Record<string, any>, now?: () => Date }} [inject]
 * @returns {Promise<number>} the exit code
 */
export async function main(argv, inject = {}) {
  let parsed
  try {
    parsed = parseArgs({ args: argv, options: OPTIONS, allowPositionals: true, strict: true })
  } catch (err) {
    process.stderr.write(`${err.message}\nRun "ai-data-removal --help" for the options.\n`)
    return 2
  }
  const { values: flags, positionals } = parsed
  if (flags.help) {
    process.stdout.write(HELP)
    return 0
  }
  if (flags.version) {
    process.stdout.write(`${version()}\n`)
    return 0
  }
  const name = positionals[0]
  if (positionals.length > 1) {
    process.stderr.write(`Unexpected argument: ${positionals[1]}\n`)
    return 2
  }
  const command = name ? COMMANDS[name] : guidedCommand
  if (!command) {
    process.stderr.write(`Unknown command: ${name}\nRun "ai-data-removal --help" for the commands.\n`)
    return 2
  }

  const io = inject.io ?? createPrompter()
  const ctx = {
    io,
    files: homeFiles(resolveHome(flags.home)),
    flags,
    env: inject.env ?? process.env,
    now: inject.now ?? (() => new Date()),
    seams: inject.seams ?? {},
  }
  try {
    await command(ctx)
    return 0
  } catch (err) {
    if (err instanceof UserError || err instanceof InputEndedError) {
      io.say(err.message)
      return 1
    }
    io.say(`Something went wrong: ${err?.message ?? err}`)
    if (process.env.AI_DATA_REMOVAL_DEBUG) io.say(String(err?.stack ?? ""))
    return 1
  } finally {
    if (!inject.io) io.close()
  }
}
