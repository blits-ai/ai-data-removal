/**
 * The local logs: one JSON object per line, appended after every mail and
 * every form, so a run that stops halfway loses nothing and a second run knows
 * what was done.
 */

import { appendFileSync, existsSync, readFileSync } from "node:fs"

/**
 * Append one entry.
 * @param {string} file
 * @param {Record<string, unknown>} entry
 */
export function appendEntry(file, entry) {
  appendFileSync(file, `${JSON.stringify(entry)}\n`, { encoding: "utf8", mode: 0o600 })
}

/**
 * Every entry of a log, oldest first. A line that is not JSON (a write cut
 * off by a crash) is skipped.
 * @param {string} file
 * @returns {Array<Record<string, any>>}
 */
export function readEntries(file) {
  if (!existsSync(file)) return []
  const out = []
  for (const line of readFileSync(file, "utf8").split("\n")) {
    const t = line.trim()
    if (!t) continue
    try {
      const value = JSON.parse(t)
      if (value && typeof value === "object" && !Array.isArray(value)) out.push(value)
    } catch {
      // A partial last line.
    }
  }
  return out
}

/**
 * The slugs whose mail went out (status "sent").
 * @param {Array<Record<string, any>>} entries
 */
export function sentSlugs(entries) {
  return new Set(entries.filter((e) => e.status === "sent" && !e.test && typeof e.slug === "string").map((e) => e.slug))
}

/**
 * The slugs whose last mail attempt was refused for good by the provider's
 * mail server, or came back as undeliverable (a wrong or closed address):
 * skipped until --retry-refused.
 * @param {Array<Record<string, any>>} entries
 */
export function refusedSlugs(entries) {
  const last = new Map()
  for (const e of entries) if (typeof e.slug === "string") last.set(e.slug, e)
  return new Set([...last.values()].filter((e) => e.status === "refused" || e.status === "bounced").map((e) => e.slug))
}

/**
 * How many mails went out in the 24 hours before `now`.
 * @param {Array<Record<string, any>>} entries
 * @param {Date} now
 */
export function sentInLastDay(entries, now) {
  const since = now.getTime() - 24 * 60 * 60 * 1000
  return entries.filter((e) => e.status === "sent" && Date.parse(e.at) > since && !e.test).length
}

/**
 * The last form answer per slug.
 * @param {Array<Record<string, any>>} entries
 * @returns {Map<string, Record<string, any>>}
 */
export function lastFormAnswers(entries) {
  const last = new Map()
  for (const e of entries) if (typeof e.slug === "string") last.set(e.slug, e)
  return last
}
