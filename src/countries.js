/**
 * Countries: ISO 3166-1 alpha-2 codes, their English names, and the countries
 * where the GDPR or the UK GDPR applies.
 */

/** Every country code the tool accepts (ISO 3166-1 alpha-2, plus XK for Kosovo). */
export const COUNTRY_CODES = Object.freeze([
  "AD", "AE", "AF", "AG", "AI", "AL", "AM", "AO", "AQ", "AR", "AS", "AT", "AU", "AW", "AX", "AZ",
  "BA", "BB", "BD", "BE", "BF", "BG", "BH", "BI", "BJ", "BL", "BM", "BN", "BO", "BQ", "BR", "BS",
  "BT", "BV", "BW", "BY", "BZ", "CA", "CC", "CD", "CF", "CG", "CH", "CI", "CK", "CL", "CM", "CN",
  "CO", "CR", "CU", "CV", "CW", "CX", "CY", "CZ", "DE", "DJ", "DK", "DM", "DO", "DZ", "EC", "EE",
  "EG", "EH", "ER", "ES", "ET", "FI", "FJ", "FK", "FM", "FO", "FR", "GA", "GB", "GD", "GE", "GF",
  "GG", "GH", "GI", "GL", "GM", "GN", "GP", "GQ", "GR", "GS", "GT", "GU", "GW", "GY", "HK", "HM",
  "HN", "HR", "HT", "HU", "ID", "IE", "IL", "IM", "IN", "IO", "IQ", "IR", "IS", "IT", "JE", "JM",
  "JO", "JP", "KE", "KG", "KH", "KI", "KM", "KN", "KP", "KR", "KW", "KY", "KZ", "LA", "LB", "LC",
  "LI", "LK", "LR", "LS", "LT", "LU", "LV", "LY", "MA", "MC", "MD", "ME", "MF", "MG", "MH", "MK",
  "ML", "MM", "MN", "MO", "MP", "MQ", "MR", "MS", "MT", "MU", "MV", "MW", "MX", "MY", "MZ", "NA",
  "NC", "NE", "NF", "NG", "NI", "NL", "NO", "NP", "NR", "NU", "NZ", "OM", "PA", "PE", "PF", "PG",
  "PH", "PK", "PL", "PM", "PN", "PR", "PS", "PT", "PW", "PY", "QA", "RE", "RO", "RS", "RU", "RW",
  "SA", "SB", "SC", "SD", "SE", "SG", "SH", "SI", "SJ", "SK", "SL", "SM", "SN", "SO", "SR", "SS",
  "ST", "SV", "SX", "SY", "SZ", "TC", "TD", "TF", "TG", "TH", "TJ", "TK", "TL", "TM", "TN", "TO",
  "TR", "TT", "TV", "TW", "TZ", "UA", "UG", "UM", "US", "UY", "UZ", "VA", "VC", "VE", "VG", "VI",
  "VN", "VU", "WF", "WS", "XK", "YE", "YT", "ZA", "ZM", "ZW",
])

const CODE_SET = new Set(COUNTRY_CODES)

/**
 * The EU 27, the EEA three and the UK (the UK is GB). A request is a GDPR
 * request when the person lives in one of these or the provider is
 * established in one (see ./jurisdiction.js).
 */
export const GDPR_COUNTRY_CODES = Object.freeze([
  "AT", "BE", "BG", "HR", "CY", "CZ", "DK", "EE", "FI", "FR", "DE", "GR", "HU", "IE",
  "IT", "LV", "LT", "LU", "MT", "NL", "PL", "PT", "RO", "SK", "SI", "ES", "SE",
  "IS", "LI", "NO",
  "GB",
])

let displayNames = null

/** The English name of a country code, or the code itself when Intl has no name. */
export function countryName(code) {
  const c = String(code ?? "").trim().toUpperCase()
  if (!c) return ""
  try {
    displayNames ??= new Intl.DisplayNames(["en"], { type: "region" })
    return displayNames.of(c) ?? c
  } catch {
    return c
  }
}

/** True for a known country code (any case). */
export function isCountryCode(value) {
  return CODE_SET.has(String(value ?? "").trim().toUpperCase())
}

const ALIASES = new Map([
  ["UK", "GB"],
  ["ENGLAND", "GB"],
  ["SCOTLAND", "GB"],
  ["WALES", "GB"],
  ["NORTHERN IRELAND", "GB"],
  ["GREAT BRITAIN", "GB"],
  ["USA", "US"],
  ["UNITED STATES OF AMERICA", "US"],
  ["AMERICA", "US"],
  ["HOLLAND", "NL"],
  ["THE NETHERLANDS", "NL"],
  ["UAE", "AE"],
])

/**
 * A country typed by a person, as a code: "NL", "nl", "Netherlands" and
 * "the netherlands" all give "NL". Null when nothing matches.
 */
export function parseCountry(input) {
  const raw = String(input ?? "").trim()
  if (!raw) return null
  const upper = raw.toUpperCase()
  if (CODE_SET.has(upper)) return upper
  if (ALIASES.has(upper)) return ALIASES.get(upper)
  const wanted = upper.replace(/\s+/g, " ")
  for (const code of COUNTRY_CODES) {
    if (countryName(code).toUpperCase() === wanted) return code
  }
  return null
}

/** True for a country of the EU, the EEA or the UK. */
export function inGdprArea(code) {
  const c = String(code ?? "").trim().toUpperCase()
  return c !== "" && GDPR_COUNTRY_CODES.includes(c)
}
