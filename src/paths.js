/**
 * Where the tool keeps its local files. Everything stays on this computer.
 *
 *   ~/.ai-data-removal/            (or --home <dir>, or AI_DATA_REMOVAL_HOME)
 *     profile.json                 your details and mailbox settings, never a password or key
 *     sent.jsonl                   one line per mail sent, with time and Message-ID
 *     forms.jsonl                  one line per form, with your answer whether it went through
 *     preview/                     the mails of the last preview as .eml files
 *     providers.json               a newer provider list, only after `update-data`
 */

import { mkdirSync } from "node:fs"
import { homedir } from "node:os"
import { join, resolve } from "node:path"
import { fileURLToPath } from "node:url"

/** The folder of this package (the one holding package.json). */
export const PACKAGE_ROOT = fileURLToPath(new URL("..", import.meta.url))

/** The provider list that ships with the tool. */
export const BUNDLED_PROVIDERS = join(PACKAGE_ROOT, "data", "providers.json")

/** The schema of the provider list. */
export const PROVIDERS_SCHEMA = join(PACKAGE_ROOT, "data", "providers.schema.json")

/**
 * The local folder: the --home flag, else AI_DATA_REMOVAL_HOME, else
 * ~/.ai-data-removal.
 * @param {string | undefined} flag
 */
export function resolveHome(flag) {
  const chosen = flag || process.env.AI_DATA_REMOVAL_HOME || join(homedir(), ".ai-data-removal")
  return resolve(chosen)
}

/**
 * The files inside the local folder.
 * @param {string} home
 */
export function homeFiles(home) {
  return {
    home,
    profile: join(home, "profile.json"),
    sentLog: join(home, "sent.jsonl"),
    formsLog: join(home, "forms.jsonl"),
    previewDir: join(home, "preview"),
    providers: join(home, "providers.json"),
  }
}

/** Make the local folder, readable by this user only. */
export function ensureHome(home) {
  mkdirSync(home, { recursive: true, mode: 0o700 })
}
