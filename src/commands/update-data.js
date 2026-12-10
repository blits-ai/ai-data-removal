/**
 * `update-data`: fetch the latest provider list from the project's GitHub
 * repository, check it, and save it in the local folder. The only network
 * call of the tool besides SMTP, the forms you open and the optional OpenAI
 * call, and it only happens when you run this command.
 */

import { writeFileSync } from "node:fs"
import { ensureHome } from "../paths.js"
import { checkRegistry, loadRegistry } from "../registry.js"
import { UserError } from "./common.js"

export const DATA_URL = "https://raw.githubusercontent.com/blits-ai/ai-data-removal/main/data/providers.json"

/**
 * @param {import("./common.js").CommandContext} ctx
 */
export async function updateDataCommand(ctx) {
  const { io, files } = ctx
  const fetchImpl = ctx.seams?.fetch ?? globalThis.fetch
  io.say(`Fetching ${DATA_URL}`)
  let text
  try {
    const res = await fetchImpl(DATA_URL, { signal: AbortSignal.timeout(30_000) })
    if (!res.ok) throw new UserError(`The download failed with status ${res.status}.`)
    text = await res.text()
  } catch (err) {
    if (err instanceof UserError) throw err
    throw new UserError("The list could not be downloaded. Check the internet connection and try again.")
  }
  let data
  try {
    data = JSON.parse(text)
  } catch {
    throw new UserError("The downloaded file is not valid JSON; nothing was changed.")
  }
  const { errors } = checkRegistry(data)
  if (errors.length > 0) throw new UserError(`The downloaded list did not pass the checks, so nothing was changed: ${errors.slice(0, 3).join("; ")}`)

  const current = loadRegistry({ localFile: files.providers }).registry
  if (data.updated < current.updated) {
    io.say(`The downloaded list (${data.updated}) is older than the one in use (${current.updated}); nothing was changed.`)
    return { changed: false }
  }
  ensureHome(files.home)
  writeFileSync(files.providers, `${JSON.stringify(data, null, 2)}\n`, { mode: 0o600 })
  io.say(`Saved the list of ${data.updated} with ${data.providers.length} providers in ${files.providers}.`)
  return { changed: true }
}
