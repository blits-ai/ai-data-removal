/**
 * OpenAI, with the person's own API key, over plain fetch.
 *
 * One endpoint: Chat Completions with structured output (a JSON schema in
 * strict mode), so the answer always has the shape of MAPPING_SCHEMA. No
 * temperature (the GPT 6 models take only the default), a low reasoning
 * effort, and `store: false`.
 *
 * The key is passed in by the caller (from OPENAI_API_KEY or a hidden prompt)
 * and only ever goes into the Authorization header of this one request.
 */

import { CLASSIFY_PROMPT, CLASSIFY_SCHEMA } from "../inbox/classify.js"
import { MAPPING_SCHEMA } from "./mapping.js"

export const OPENAI_CHAT_URL = "https://api.openai.com/v1/chat/completions"
export const OPENAI_DEFAULT_MODEL = "gpt-6-luna"

const SYSTEM_PROMPT = [
  "You help a person fill in a company's web form that asks the company to delete their personal data.",
  "You see the form's fields (labels, names, types, options, required flags) and the names of the values a tool on the person's computer holds. You never see those values, and you must not ask for them.",
  "",
  "Answer with one entry per form field:",
  "fill: a text field gets the value named in profile_field.",
  "choose: a dropdown or radio group gets either one of that field's own options, given exactly as its value in option_value (for example the option that asks to delete or erase data, or to opt out), or the person's own country named in profile_field (country_name or country_code) with option_value null.",
  "check: tick a checkbox. Only for a box the form requires to confirm that the person makes the request about their own data, or that they read the privacy notice. Never tick a box for a newsletter, marketing or being contacted.",
  "leave_empty: everything else, every field you are not sure of, captcha fields, and fields that look like traps for bots.",
  "",
  "Use request_text for the largest free text field that asks for details, a message or the reason for the request. Use email for an email field, full_name for a single name field, first_name and last_name for separate name fields.",
  "When the form asks what kind of request it is, choose deletion or erasure; when there is no such option, choose opt out or do not sell.",
  "Every field_id must come from the form. Set profile_field and option_value to null where they do not apply.",
].join("\n")

/**
 * The request for one form.
 *
 * PRIVACY: this is the only place the request body is built, and it holds
 * the form description (the page's own words) and the list of profile field
 * NAMES, nothing else. No name, address, phone number, LinkedIn link,
 * company or request text of the person is ever put in it.
 * test/ai.test.js inspects the body for that.
 *
 * @param {{ model: string, form: import("./mapping.js").FormDescription, profileFields: readonly string[] }} input
 */
export function buildOpenAiRequest({ model, form, profileFields }) {
  return {
    url: OPENAI_CHAT_URL,
    body: {
      model,
      store: false,
      reasoning_effort: "low",
      messages: [
        { role: "system", content: SYSTEM_PROMPT },
        { role: "user", content: JSON.stringify({ form, profile_fields: profileFields }) },
      ],
      response_format: {
        type: "json_schema",
        json_schema: { name: "form_field_mapping", strict: true, schema: MAPPING_SCHEMA },
      },
    },
  }
}

/**
 * The request for one answer of a provider (see ../inbox/classify.js, which
 * builds the input with the person's own details replaced by markers).
 * @param {{ model: string, input: unknown }} options
 */
export function buildClassifyRequest({ model, input }) {
  return {
    url: OPENAI_CHAT_URL,
    body: {
      model,
      store: false,
      reasoning_effort: "low",
      messages: [
        { role: "system", content: CLASSIFY_PROMPT },
        { role: "user", content: JSON.stringify(input) },
      ],
      response_format: {
        type: "json_schema",
        json_schema: { name: "reply_classification", strict: true, schema: CLASSIFY_SCHEMA },
      },
    },
  }
}

export class AiError extends Error {
  constructor(message) {
    super(message)
    this.name = "AiError"
  }
}

function explainStatus(status, detail) {
  if (status === 401) return "OpenAI refused the API key. Check the key, or leave AI out."
  if (status === 403) return "This API key may not use the model. Choose another model with --model."
  if (status === 404) return "The model is not available to this API key. Choose another model with --model or AI_DATA_REMOVAL_MODEL."
  if (status === 429) return "OpenAI says the key is over its rate limit or out of credit."
  if (status >= 500) return "OpenAI had a server problem. Try again later."
  return `OpenAI answered with status ${status}${detail ? `: ${detail}` : ""}`
}

/**
 * @param {{ apiKey: string, model?: string, fetchImpl?: typeof fetch, timeoutMs?: number }} options
 * @returns {import("./index.js").AiProvider}
 */
export function createOpenAiProvider(options) {
  const apiKey = String(options.apiKey ?? "").trim()
  if (!apiKey) throw new AiError("No OpenAI API key was given.")
  const model = options.model || OPENAI_DEFAULT_MODEL
  const fetchImpl = options.fetchImpl ?? globalThis.fetch
  const timeoutMs = options.timeoutMs ?? 90_000

  /** One request, one JSON answer. */
  async function post({ url, body }, what) {
    let res
    try {
      res = await fetchImpl(url, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${apiKey}` },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(timeoutMs),
      })
    } catch (err) {
      throw new AiError(`OpenAI could not be reached (${err?.name === "TimeoutError" ? "no answer in time" : "network error"}).`)
    }
    const text = await res.text()
    let json = null
    try {
      json = JSON.parse(text)
    } catch {
      json = null
    }
    if (!res.ok) throw new AiError(explainStatus(res.status, json?.error?.message ? String(json.error.message).slice(0, 200) : ""))
    const message = json?.choices?.[0]?.message
    if (message?.refusal) throw new AiError(`The model declined to ${what}.`)
    const content = message?.content
    if (typeof content !== "string") throw new AiError("OpenAI sent an answer without content.")
    try {
      return JSON.parse(content)
    } catch {
      throw new AiError("OpenAI sent an answer that is not JSON.")
    }
  }

  return {
    name: "openai",
    model,
    async proposeFieldMapping({ form, profileFields }) {
      return await post(buildOpenAiRequest({ model, form, profileFields }), "map this form")
    },
    async classifyReply(input) {
      return await post(buildClassifyRequest({ model, input }), "read this answer")
    },
  }
}
