/**
 * The optional AI step, behind one small interface so another provider can be
 * added later. Only OpenAI is implemented.
 *
 * An AI provider has one job: given a form description and the list of
 * profile field NAMES, propose which name or which of the form's own options
 * goes into each field. It never receives the person's details (see
 * ./mapping.js for the full privacy design).
 *
 * To add a provider: write ./<name>.js with a create function that returns an
 * AiProvider, and add it to AI_PROVIDERS. The key always comes from the
 * environment or a hidden prompt, never from disk.
 */

import { PROFILE_FIELD_NAMES, validateMapping } from "./mapping.js"
import { OPENAI_DEFAULT_MODEL, createOpenAiProvider } from "./openai.js"

/**
 * @typedef {Object} AiProvider
 * @property {string} name
 * @property {string} model
 * @property {(input: { form: import("./mapping.js").FormDescription, profileFields: readonly string[] }) => Promise<unknown>} proposeFieldMapping
 *   returns the model's raw answer; the caller validates it
 * @property {(input: unknown) => Promise<unknown>} [classifyReply]
 *   says what kind of answer a provider sent (see ../inbox/classify.js); the caller validates it
 */

export const AI_PROVIDERS = Object.freeze({
  openai: {
    label: "OpenAI",
    keyEnv: "OPENAI_API_KEY",
    defaultModel: OPENAI_DEFAULT_MODEL,
    create: createOpenAiProvider,
  },
})

/**
 * The model to use: the --model flag, else AI_DATA_REMOVAL_MODEL, else the
 * provider's default.
 * @param {string | undefined} flag
 * @param {string} [providerName]
 */
export function resolveModel(flag, providerName = "openai") {
  return flag || process.env.AI_DATA_REMOVAL_MODEL || AI_PROVIDERS[providerName].defaultModel
}

/**
 * @param {string} providerName
 * @param {{ apiKey: string, model?: string, fetchImpl?: typeof fetch }} options
 * @returns {AiProvider}
 */
export function createAiProvider(providerName, options) {
  const entry = AI_PROVIDERS[providerName]
  if (!entry) throw new Error(`Unknown AI provider ${providerName}`)
  return entry.create(options)
}

/**
 * Ask the provider for a mapping and validate it.
 * @param {AiProvider} provider
 * @param {import("./mapping.js").FormDescription} form a description already passed through sanitizeDescription
 */
export async function proposeMapping(provider, form) {
  const raw = await provider.proposeFieldMapping({ form, profileFields: PROFILE_FIELD_NAMES })
  return validateMapping(raw, form)
}
