/**
 * A small JSON Schema validator for the parts of the standard this tool uses:
 * type, enum, const, properties, required, additionalProperties, items,
 * minItems, maxItems, uniqueItems, minLength, maxLength, pattern, minimum,
 * maximum, anyOf, oneOf, format (date, uri, email) and local $ref
 * ("#/$defs/name"). It checks data/providers.json and the answer of the AI
 * model, without a dependency.
 */

const FORMATS = {
  date: (v) => /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(`${v}T00:00:00Z`)),
  uri: (v) => {
    try {
      const u = new URL(v)
      return u.protocol === "https:" || u.protocol === "http:"
    } catch {
      return false
    }
  },
  email: (v) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v),
}

function typeOf(value) {
  if (value === null) return "null"
  if (Array.isArray(value)) return "array"
  if (typeof value === "number") return Number.isInteger(value) ? "integer" : "number"
  return typeof value
}

function typeMatches(value, type) {
  const actual = typeOf(value)
  if (type === "number") return actual === "number" || actual === "integer"
  return actual === type
}

function resolveRef(root, ref) {
  if (!ref.startsWith("#/")) throw new Error(`Only local references are supported: ${ref}`)
  let node = root
  for (const part of ref.slice(2).split("/")) {
    node = node?.[part.replace(/~1/g, "/").replace(/~0/g, "~")]
    if (node === undefined) throw new Error(`Unknown reference ${ref}`)
  }
  return node
}

/**
 * Validate `value` against `schema`.
 * @param {any} schema
 * @param {any} value
 * @returns {string[]} the problems, each with the path where it was found; empty when valid
 */
export function validate(schema, value) {
  const errors = []
  check(schema, schema, value, "$", errors)
  return errors
}

function check(root, schema, value, path, errors) {
  if (schema === true || schema === undefined) return
  if (schema === false) {
    errors.push(`${path}: is not allowed`)
    return
  }
  if (schema.$ref) {
    check(root, resolveRef(root, schema.$ref), value, path, errors)
    return
  }

  if (schema.type !== undefined) {
    const types = Array.isArray(schema.type) ? schema.type : [schema.type]
    if (!types.some((t) => typeMatches(value, t))) {
      errors.push(`${path}: must be ${types.join(" or ")}, not ${typeOf(value)}`)
      return
    }
  }
  if (schema.const !== undefined && JSON.stringify(value) !== JSON.stringify(schema.const)) {
    errors.push(`${path}: must be ${JSON.stringify(schema.const)}`)
  }
  if (schema.enum && !schema.enum.some((e) => JSON.stringify(e) === JSON.stringify(value))) {
    errors.push(`${path}: must be one of ${schema.enum.map((e) => JSON.stringify(e)).join(", ")}`)
  }

  if (typeof value === "string") {
    if (schema.minLength !== undefined && [...value].length < schema.minLength) errors.push(`${path}: is shorter than ${schema.minLength}`)
    if (schema.maxLength !== undefined && [...value].length > schema.maxLength) errors.push(`${path}: is longer than ${schema.maxLength}`)
    if (schema.pattern && !new RegExp(schema.pattern, "u").test(value)) errors.push(`${path}: does not match ${schema.pattern}`)
    if (schema.format && FORMATS[schema.format] && !FORMATS[schema.format](value)) errors.push(`${path}: is not a valid ${schema.format}`)
  }
  if (typeof value === "number") {
    if (schema.minimum !== undefined && value < schema.minimum) errors.push(`${path}: is below ${schema.minimum}`)
    if (schema.maximum !== undefined && value > schema.maximum) errors.push(`${path}: is above ${schema.maximum}`)
  }

  if (Array.isArray(value)) {
    if (schema.minItems !== undefined && value.length < schema.minItems) errors.push(`${path}: needs at least ${schema.minItems} items`)
    if (schema.maxItems !== undefined && value.length > schema.maxItems) errors.push(`${path}: holds more than ${schema.maxItems} items`)
    if (schema.uniqueItems) {
      const seen = new Set()
      for (const item of value) {
        const key = JSON.stringify(item)
        if (seen.has(key)) {
          errors.push(`${path}: holds ${key} twice`)
          break
        }
        seen.add(key)
      }
    }
    if (schema.items) value.forEach((item, i) => check(root, schema.items, item, `${path}[${i}]`, errors))
  }

  if (value !== null && typeof value === "object" && !Array.isArray(value)) {
    for (const key of schema.required ?? []) {
      if (!(key in value)) errors.push(`${path}: misses ${key}`)
    }
    const props = schema.properties ?? {}
    for (const [key, v] of Object.entries(value)) {
      if (key in props) check(root, props[key], v, `${path}.${key}`, errors)
      else if (schema.additionalProperties === false) errors.push(`${path}: has an unknown key ${key}`)
      else if (schema.additionalProperties && typeof schema.additionalProperties === "object") {
        check(root, schema.additionalProperties, v, `${path}.${key}`, errors)
      }
    }
  }

  if (schema.anyOf) {
    const ok = schema.anyOf.some((s) => {
      const sub = []
      check(root, s, value, path, sub)
      return sub.length === 0
    })
    if (!ok) errors.push(`${path}: matches none of the allowed shapes`)
  }
  if (schema.oneOf) {
    const results = schema.oneOf.map((s) => {
      const sub = []
      check(root, s, value, path, sub)
      return sub
    })
    const passing = results.filter((r) => r.length === 0).length
    if (passing !== 1) {
      // Report the closest shape's problems: they say what is wrong far better than "none matched".
      const closest = results.reduce((a, b) => (b.length < a.length ? b : a))
      errors.push(passing === 0 ? `${path}: matches none of the allowed shapes (${closest.slice(0, 2).join("; ")})` : `${path}: matches more than one shape`)
    }
  }
}
