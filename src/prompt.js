/**
 * Questions at the terminal, with node:readline only.
 *
 * One readline interface for the whole run, so typed ahead or piped answers
 * are never lost between two questions. Hidden input (the app password, the
 * API key) mutes the echo while you type; the answer is returned to the
 * caller and kept in memory only.
 *
 * Ctrl+C stops the tool at once. Every mail and form is logged the moment it
 * is done, so stopping never loses what already happened.
 */

import { createInterface } from "node:readline"
import { Writable } from "node:stream"

export class InputEndedError extends Error {
  constructor() {
    super("The input ended before every question was answered.")
    this.name = "InputEndedError"
  }
}

/**
 * A pasted password or key, as the service means it. Copying from a web page
 * can bring along characters nobody sees (a non breaking space, a zero width
 * space, the terminal's paste markers), and a login then fails on a password
 * that looks right. An app password shown as four groups of four letters is
 * the sixteen letters without the spaces.
 * @param {string | null | undefined} value
 * @returns {string}
 */
export function cleanPastedSecret(value) {
  const text = String(value ?? "")
    .replace(/\u001b\[20[01]~/g, "")
    .replace(/[\u0000-\u001f\u007f\u200b-\u200d\u2060\ufeff]/g, "")
    .replace(/[\u00a0\u1680\u2000-\u200a\u202f\u205f\u3000]/g, " ")
    .trim()
  return /^[a-z]{4}( +[a-z]{4}){3}$/i.test(text) ? text.replace(/ +/g, "") : text
}

/**
 * @typedef {Object} Prompter
 * @property {boolean} interactive   true at a terminal
 * @property {(text?: string) => void} say
 * @property {(question: string, options?: { defaultValue?: string }) => Promise<string>} ask
 * @property {(question: string) => Promise<string>} askHidden
 * @property {(question: string, defaultYes?: boolean) => Promise<boolean>} confirm
 * @property {(question: string, choices: Array<{ key: string, label: string }>, defaultKey?: string) => Promise<string>} choose
 * @property {() => void} close
 */

/**
 * @param {{ input?: NodeJS.ReadableStream & { isTTY?: boolean }, output?: NodeJS.WritableStream & { isTTY?: boolean }, onInterrupt?: () => void }} [options]
 * @returns {Prompter}
 */
export function createPrompter(options = {}) {
  const input = options.input ?? process.stdin
  const output = options.output ?? process.stdout
  const terminal = Boolean(input.isTTY && output.isTTY)
  let muted = false
  const sink = new Writable({
    write(chunk, _encoding, callback) {
      if (!muted) output.write(chunk)
      callback()
    },
  })
  // No history: the up arrow must never bring a typed password or key back on screen.
  const rl = createInterface({ input, output: sink, terminal, historySize: 0 })
  const waiting = []
  const buffered = []
  let closed = false

  rl.on("line", (line) => {
    const resolve = waiting.shift()
    if (resolve) resolve(line)
    else buffered.push(line)
  })
  rl.on("close", () => {
    closed = true
    while (waiting.length > 0) waiting.shift()(null)
  })
  rl.on("SIGINT", () => {
    muted = false
    output.write("\n")
    if (options.onInterrupt) options.onInterrupt()
    else {
      output.write("Stopped. What was already sent or answered is in the log; run the same command again to continue.\n")
      process.exit(130)
    }
  })

  /**
   * Shows the prompt. Piped input can end, and close the interface, while
   * answers are still buffered; newer Node versions then throw when a closed
   * interface is asked to prompt, so the text is written directly instead.
   * @param {string} text
   */
  function showPrompt(text) {
    if (closed || rl.closed) {
      sink.write(text)
      return
    }
    rl.setPrompt(text)
    rl.prompt()
  }

  /** @returns {Promise<string | null>} */
  function nextLine() {
    if (buffered.length > 0) return Promise.resolve(buffered.shift())
    if (closed) return Promise.resolve(null)
    return new Promise((resolve) => waiting.push(resolve))
  }

  async function ask(question, opts = {}) {
    const def = opts.defaultValue ?? ""
    showPrompt(`${question}${def ? ` [${def}]` : ""} `)
    const line = await nextLine()
    if (!terminal) output.write("\n")
    if (line === null) {
      if (opts.defaultValue !== undefined) return def
      throw new InputEndedError()
    }
    const answer = line.trim()
    return answer === "" ? def : answer
  }

  async function askHidden(question) {
    output.write(`${question} `)
    muted = true
    showPrompt("")
    const line = await nextLine()
    muted = false
    output.write("\n")
    if (line === null) throw new InputEndedError()
    return cleanPastedSecret(line)
  }

  async function confirm(question, defaultYes = false) {
    for (;;) {
      const answer = (await ask(`${question} (${defaultYes ? "Y/n" : "y/N"})`, { defaultValue: "" })).toLowerCase()
      if (answer === "") return defaultYes
      if (["y", "yes", "j", "ja"].includes(answer)) return true
      if (["n", "no", "nee"].includes(answer)) return false
      output.write("Please answer y or n.\n")
    }
  }

  async function choose(question, choices, defaultKey) {
    output.write(`${question}\n`)
    choices.forEach((c, i) => output.write(`  ${i + 1}. ${c.label}${c.key === defaultKey ? " (default)" : ""}\n`))
    for (;;) {
      const answer = (await ask("Your choice:", { defaultValue: defaultKey ?? undefined })).toLowerCase()
      const byNumber = Number.parseInt(answer, 10)
      if (String(byNumber) === answer && byNumber >= 1 && byNumber <= choices.length) return choices[byNumber - 1].key
      const byKey = choices.find((c) => c.key.toLowerCase() === answer)
      if (byKey) return byKey.key
      output.write(`Please type a number from 1 to ${choices.length}.\n`)
    }
  }

  return {
    interactive: terminal,
    say: (text = "") => output.write(`${text}\n`),
    ask,
    askHidden,
    confirm,
    choose,
    close: () => rl.close(),
  }
}
