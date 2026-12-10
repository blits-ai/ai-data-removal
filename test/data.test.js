// The provider list against its schema and rules, and what may be published.

import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"
import { checkRegistry, providersSchema } from "../src/registry.js"
import { validate } from "../src/schema.js"
import { ROOT } from "./support/helpers.js"

const DATA = JSON.parse(readFileSync(join(ROOT, "data", "providers.json"), "utf8"))

test("data/providers.json passes the schema and every rule", () => {
  assert.deepEqual(validate(providersSchema(), DATA), [])
  const { errors } = checkRegistry(DATA)
  assert.deepEqual(errors, [])
  assert.equal(DATA.schemaVersion, 1)
  assert.equal(DATA.providers.length, 263)
  const count = (fn) => DATA.providers.filter(fn).length
  assert.deepEqual(
    [count((p) => p.channel === "mail"), count((p) => p.channel === "both"), count((p) => p.channel === "form"), count((p) => p.formRecipe)],
    [117, 131, 15, 8],
  )
})

test("npm run validate-data exits 0", () => {
  const r = spawnSync(process.execPath, [join(ROOT, "scripts", "validate-data.js")], { encoding: "utf8" })
  assert.equal(r.status, 0, r.stderr)
  assert.match(r.stdout, /263 providers .* 0 errors/)
})

test("the checks catch a broken entry", () => {
  const broken = structuredClone(DATA)
  const p = broken.providers[0]
  broken.providers[1].slug = p.slug
  p.channel = "both"
  p.privacyEmail = "privacy@unrelated.example.net"
  const { errors } = checkRegistry(broken)
  assert.ok(errors.some((e) => e.includes("used twice")))
  assert.ok(errors.some((e) => e.includes("needs a formUrl")))
  assert.ok(errors.some((e) => e.includes("is not in trustedDomains")))

  const shape = structuredClone(DATA)
  delete shape.providers[0].checkedOn
  shape.providers[1].channel = "fax"
  shape.providers[2].extra = true
  const schemaErrors = validate(providersSchema(), shape)
  assert.ok(schemaErrors.some((e) => e.includes("misses checkedOn")))
  assert.ok(schemaErrors.some((e) => e.includes("channel: must be one of")))
  assert.ok(schemaErrors.some((e) => e.includes("unknown key extra")))
})

test("the recipe notes are plain, public sentences", () => {
  for (const p of DATA.providers.filter((x) => x.formRecipeNote)) {
    const note = p.formRecipeNote
    assert.match(note, /^Tested against the live form on 2026-12-09, never submitted/, p.slug)
    assert.doesNotMatch(note, /Blits|colleague|agent|Test recipe|case|queue|[–—]| - /i, p.slug)
    assert.equal(note.split(". ").length, 1, `${p.slug}: one sentence`)
  }
})

test("the list names no internal system and carries its source", () => {
  const text = JSON.stringify(DATA.providers)
  assert.doesNotMatch(text, /blits/i)
  assert.equal(DATA.source, "https://github.com/blits-ai/ai-data-removal")
  assert.equal(DATA.license, "CC BY 4.0")
})
