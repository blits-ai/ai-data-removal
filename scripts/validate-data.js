#!/usr/bin/env node
/**
 * Check data/providers.json (or the file given as the first argument) against
 * data/providers.schema.json and the rules in src/registry.js.
 * Exits with 1 when there is an error. Warnings are printed and do not fail.
 *
 *   npm run validate-data
 *   node scripts/validate-data.js path/to/providers.json
 */

import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import { BUNDLED_PROVIDERS } from "../src/paths.js"
import { checkRegistry } from "../src/registry.js"

const file = resolve(process.argv[2] ?? BUNDLED_PROVIDERS)
let data
try {
  data = JSON.parse(readFileSync(file, "utf8"))
} catch (err) {
  console.error(`${file} could not be read as JSON: ${err.message}`)
  process.exit(1)
}

const { errors, warnings } = checkRegistry(data)
for (const w of warnings) console.log(`warning: ${w}`)
for (const e of errors) console.error(`error: ${e}`)

const providers = Array.isArray(data.providers) ? data.providers : []
const count = (fn) => providers.filter(fn).length
console.log(
  `${file}: ${providers.length} providers (${count((p) => p.channel === "mail")} mail, ${count((p) => p.channel === "both")} both, ${count((p) => p.channel === "form")} form only, ${count((p) => p.formRecipe)} with a tested form recipe); ${errors.length} errors, ${warnings.length} warnings`,
)
process.exit(errors.length > 0 ? 1 : 0)
