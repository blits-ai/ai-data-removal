// The optional AI step: the request shape, the privacy guarantee, and the
// validation of the model's answer. The OpenAI API is mocked: no test here
// makes a network call.

import assert from "node:assert/strict"
import { test } from "node:test"
import { createAiProvider, proposeMapping, resolveModel } from "../src/ai/index.js"
import { MAPPING_SCHEMA, PROFILE_FIELD_NAMES, matchOption, sanitizeDescription, validateMapping } from "../src/ai/mapping.js"
import { AiError, OPENAI_CHAT_URL, OPENAI_DEFAULT_MODEL, buildOpenAiRequest } from "../src/ai/openai.js"
import { formFieldValues } from "../src/forms/recipe.js"
import { renderRequest } from "../src/mail/build.js"
import { PERSON, personSecrets, provider } from "./support/helpers.js"

const REQUEST_TEXT = renderRequest(PERSON, provider(), "gdpr").body
const VALUES = formFieldValues(PERSON, REQUEST_TEXT)

/** A form description as the page gives it, with page text that happens to echo the person. */
const DESCRIPTION = {
  pageTitle: "Privacy request",
  heading: "Hello Alex Examplestone, tell us what you want",
  fields: [
    { id: "f1", kind: "text", label: "Full name", name: "fullname", placeholder: "e.g. Alex Examplestone", required: true, maxLength: null, options: [] },
    { id: "f2", kind: "email", label: "Email address", name: "mail", placeholder: "alex.examplestone@example.com", required: true, maxLength: null, options: [] },
    {
      id: "f3",
      kind: "radio",
      label: "What would you like us to do?",
      name: "request",
      placeholder: "",
      required: false,
      maxLength: null,
      options: [
        { value: "access", label: "Send me a copy of my data" },
        { value: "erase", label: "Delete my data" },
      ],
    },
    {
      id: "f4",
      kind: "select",
      label: "Country of residence",
      name: "where",
      placeholder: "",
      required: false,
      maxLength: null,
      options: [
        { value: "", label: "Please choose" },
        { value: "nl", label: "Netherlands" },
      ],
    },
    { id: "f5", kind: "textarea", label: "Tell us more", name: "details", placeholder: "", required: false, maxLength: null, options: [] },
    { id: "f6", kind: "checkbox", label: "I am the person this request is about", name: "own", placeholder: "", required: true, maxLength: null, options: [] },
    { id: "f7", kind: "text", label: "Company (Examplestone Widgets?)", name: "org", placeholder: "+44 7700 900123", required: false, maxLength: null, options: [] },
  ],
}

const GOOD_ANSWER = {
  fields: [
    { field_id: "f1", action: "fill", profile_field: "full_name", option_value: null },
    { field_id: "f2", action: "fill", profile_field: "email", option_value: null },
    { field_id: "f3", action: "choose", profile_field: null, option_value: "erase" },
    { field_id: "f4", action: "choose", profile_field: "country_name", option_value: null },
    { field_id: "f5", action: "fill", profile_field: "request_text", option_value: null },
    { field_id: "f6", action: "check", profile_field: null, option_value: null },
    { field_id: "f7", action: "leave_empty", profile_field: null, option_value: null },
  ],
}

function assertNoSecrets(text) {
  for (const secret of personSecrets(PERSON, REQUEST_TEXT)) {
    assert.ok(!text.toLowerCase().includes(secret.toLowerCase()), `the request must not contain "${secret}"`)
  }
}

test("the description is scrubbed of anything of the person before it leaves", () => {
  const clean = sanitizeDescription(DESCRIPTION, VALUES, PERSON.emails)
  const text = JSON.stringify(clean)
  assertNoSecrets(text)
  assert.ok(text.includes("[removed]"))
  assert.equal(clean.fields[3].options[1].label, "Netherlands", "country options stay")
  assert.equal(clean.fields[0].label, "Full name")
})

test("PRIVACY: the outgoing OpenAI request holds the form and the field names, never a profile value", () => {
  const form = sanitizeDescription(DESCRIPTION, VALUES, PERSON.emails)
  const { url, body } = buildOpenAiRequest({ model: OPENAI_DEFAULT_MODEL, form, profileFields: PROFILE_FIELD_NAMES })
  assert.equal(url, OPENAI_CHAT_URL)
  const sent = JSON.stringify(body)
  assertNoSecrets(sent)
  for (const name of PROFILE_FIELD_NAMES) assert.ok(sent.includes(`\\"${name}\\"`), `the field name ${name} is listed`)
  assert.ok(sent.includes("Delete my data"), "the form's own options are there")
  assert.equal(body.model, "gpt-6-luna")
  assert.equal(body.store, false)
  assert.equal(body.response_format.type, "json_schema")
  assert.equal(body.response_format.json_schema.strict, true)
  assert.deepEqual(body.response_format.json_schema.schema, MAPPING_SCHEMA)
  assert.equal("temperature" in body, false)
})

test("PRIVACY: the whole HTTP call, mocked, carries no profile value and the key only in the header", async () => {
  const calls = []
  const fetchImpl = async (url, init) => {
    calls.push({ url, init })
    return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify(GOOD_ANSWER) } }] }), { status: 200 })
  }
  const ai = createAiProvider("openai", { apiKey: "sk-test-not-a-real-key", fetchImpl })
  const mapping = await proposeMapping(ai, sanitizeDescription(DESCRIPTION, VALUES, PERSON.emails))
  assert.equal(calls.length, 1)
  assert.equal(calls[0].url, "https://api.openai.com/v1/chat/completions")
  assert.equal(calls[0].init.method, "POST")
  assert.equal(calls[0].init.headers.authorization, "Bearer sk-test-not-a-real-key")
  assertNoSecrets(calls[0].init.body)
  assert.ok(!calls[0].init.body.includes("sk-test-not-a-real-key"), "the key is not in the body")
  assert.equal(mapping.ok, true)
  assert.deepEqual(
    mapping.actions.map((a) => [a.fieldId, a.action, a.profileField, a.optionValue]),
    [
      ["f1", "fill", "full_name", null],
      ["f2", "fill", "email", null],
      ["f3", "choose", null, "erase"],
      ["f4", "choose", "country_name", null],
      ["f5", "fill", "request_text", null],
      ["f6", "check", null, null],
    ],
  )
  assert.equal(matchOption(DESCRIPTION.fields[3], VALUES.country_name).value, "nl")
})

test("an answer with the wrong shape is rejected whole", () => {
  assert.equal(validateMapping({ fields: [{ field_id: "f1", action: "type", profile_field: "email", option_value: null }] }, DESCRIPTION).ok, false)
  assert.equal(validateMapping({ fields: [{ field_id: "f1", action: "fill", profile_field: "password", option_value: null }] }, DESCRIPTION).ok, false)
  assert.equal(validateMapping({ fields: [{ field_id: "f1", action: "fill", profile_field: "email" }] }, DESCRIPTION).ok, false)
  assert.equal(validateMapping({ fields: [], extra: 1 }, DESCRIPTION).ok, false)
  assert.equal(validateMapping("not json", DESCRIPTION).ok, false)
})

test("entries that do not fit their field are dropped, the rest is used", () => {
  const result = validateMapping(
    {
      fields: [
        { field_id: "f9", action: "fill", profile_field: "email", option_value: null },
        { field_id: "f6", action: "fill", profile_field: "email", option_value: null },
        { field_id: "f3", action: "choose", profile_field: null, option_value: "sell-my-data" },
        { field_id: "f2", action: "check", profile_field: null, option_value: null },
        { field_id: "f4", action: "choose", profile_field: "email", option_value: null },
        { field_id: "f2", action: "fill", profile_field: "email", option_value: null },
        { field_id: "f2", action: "fill", profile_field: "full_name", option_value: null },
        { field_id: "f1", action: "fill", profile_field: null, option_value: null },
      ],
    },
    DESCRIPTION,
  )
  assert.equal(result.ok, true)
  assert.deepEqual(result.actions.map((a) => a.fieldId), ["f2"])
  assert.equal(result.dropped.length, 7)
  assert.ok(result.dropped.some((d) => d.reason.includes("no such field")))
  assert.ok(result.dropped.some((d) => d.reason.includes("not one of the field's own options")))
  assert.ok(result.dropped.some((d) => d.reason.includes("mapped twice")))
})

test("OpenAI errors become plain messages", async () => {
  const failing = (status, body) => async () => new Response(JSON.stringify(body), { status })
  const ask = (fetchImpl) => createAiProvider("openai", { apiKey: "sk-x", fetchImpl }).proposeFieldMapping({ form: DESCRIPTION, profileFields: PROFILE_FIELD_NAMES })
  await assert.rejects(ask(failing(401, { error: { message: "bad key" } })), (e) => e instanceof AiError && /refused the API key/.test(e.message))
  await assert.rejects(ask(failing(404, {})), /not available to this API key/)
  await assert.rejects(ask(failing(429, {})), /rate limit or out of credit/)
  await assert.rejects(ask(async () => new Response(JSON.stringify({ choices: [{ message: { refusal: "no" } }] }), { status: 200 })), /declined/)
  await assert.rejects(ask(async () => { throw new TypeError("fetch failed") }), /could not be reached/)
  assert.throws(() => createAiProvider("openai", { apiKey: "" }), /No OpenAI API key/)
})

test("the model comes from the flag, else the environment, else gpt-6-luna", () => {
  const saved = process.env.AI_DATA_REMOVAL_MODEL
  try {
    delete process.env.AI_DATA_REMOVAL_MODEL
    assert.equal(resolveModel(undefined), "gpt-6-luna")
    process.env.AI_DATA_REMOVAL_MODEL = "gpt-6-sol"
    assert.equal(resolveModel(undefined), "gpt-6-sol")
    assert.equal(resolveModel("gpt-6.1-terra"), "gpt-6.1-terra")
  } finally {
    if (saved === undefined) delete process.env.AI_DATA_REMOVAL_MODEL
    else process.env.AI_DATA_REMOVAL_MODEL = saved
  }
})
