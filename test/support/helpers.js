// Shared test helpers: a scripted prompter, a temporary home, a sample person
// and sample providers. Every value here is reserved for examples: the domains
// are example.com, example.org and example.net (RFC 2606) and the phone number
// is in the range kept for drama (+44 7700 900000 to 900999).

import { mkdirSync, mkdtempSync, rmSync } from "node:fs"
import { join } from "node:path"
import { Readable, Writable } from "node:stream"
import { fileURLToPath } from "node:url"
import { homeFiles } from "../../src/paths.js"
import { createPrompter } from "../../src/prompt.js"

export const ROOT = fileURLToPath(new URL("../..", import.meta.url))
/** The repository's own ignored temporary folder (see .gitignore). */
export const TMP_ROOT = join(ROOT, ".tmp", "tests")

/** A prompter that reads the given answers and records everything it prints. */
export function scriptedIo(answers = []) {
  const chunks = []
  const output = new Writable({
    write(chunk, _enc, cb) {
      chunks.push(String(chunk))
      cb()
    },
  })
  const input = Readable.from([answers.length ? `${answers.join("\n")}\n` : ""])
  const io = createPrompter({ input, output })
  return { io, text: () => chunks.join("") }
}

/** A fresh local folder inside .tmp/tests, removed after the test. */
export function tempHome(t) {
  mkdirSync(TMP_ROOT, { recursive: true })
  const dir = mkdtempSync(join(TMP_ROOT, "home-"))
  t?.after(() => rmSync(dir, { recursive: true, force: true }))
  return homeFiles(dir)
}

/** @type {import("../../src/profile.js").Profile} */
export const PERSON = Object.freeze({
  version: 1,
  firstName: "Alex",
  lastName: "Examplestone",
  emails: ["alex.examplestone@example.com", "alex@example.org"],
  countryCode: "NL",
  workCountryCodes: ["DE"],
  linkedinUrl: "https://www.linkedin.com/in/alex-examplestone-synthetic",
  company: "Examplestone Widgets",
  position: null,
  phone: "+44 7700 900123",
  scopes: {},
  mail: null,
})

/** The same person living in the United States, with no optional details. */
export const US_PERSON = Object.freeze({
  ...PERSON,
  countryCode: "US",
  workCountryCodes: [],
  linkedinUrl: null,
  company: null,
  phone: null,
})

/** A provider entry with every field, for tests that need precise values. */
export function provider(overrides = {}) {
  return {
    slug: "example-data",
    name: "Example Data",
    seoName: "Example Data",
    legalEntity: "Example Data Inc.",
    countryCode: "US",
    group: "contact_database",
    tier: null,
    namedBy: [],
    channel: "mail",
    privacyEmail: "privacy@example.net",
    privacyEmailSourceUrl: "https://example.net/privacy",
    formUrl: null,
    formSourceUrl: null,
    subjectPrefix: null,
    confirmationMode: "none",
    hasCaptcha: false,
    euRepresentative: null,
    ukRepresentative: null,
    holdsOwnDatabase: "yes",
    dataSources: [],
    comesBack: [],
    regions: [],
    trustedDomains: ["example.net"],
    formRecipe: null,
    formRecipeNote: null,
    checkedOn: "2026-12-08",
    ...overrides,
  }
}

/** Every string value of the person that must never leave the computer for the AI. */
export function personSecrets(person, requestText) {
  return [
    person.firstName,
    person.lastName,
    `${person.firstName} ${person.lastName}`,
    ...person.emails,
    person.linkedinUrl,
    person.company,
    person.phone,
    "+447700900123",
    ...(requestText ? [requestText.slice(0, 60), "I make this request myself"] : []),
  ].filter(Boolean)
}
