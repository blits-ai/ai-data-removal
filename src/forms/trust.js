/**
 * The trusted domain rule: on which pages the tool may fill in a provider's
 * form.
 *
 * Each provider in data/providers.json lists its `trustedDomains`. The tool
 * fills in a page only when the page's address is on the provider's own
 * ground:
 *
 *   - its host is one of the trusted domains or a subdomain of one, and that
 *     host is not a shared form host; or
 *   - it is on a shared form host AND matches a trusted entry with a path
 *     ("tally.so/r/abc123" covers https://tally.so/r/abc123 and below it,
 *     nothing else on tally.so).
 *
 * A shared form host is a service many companies use for their forms and
 * privacy portals (Tally, Google Forms, OneTrust and the like). A bare entry
 * of one of those never counts, because a page there can belong to anybody.
 */

/** Hosts that many companies share for forms and privacy portals. */
export const SHARED_FORM_HOSTS = Object.freeze([
  "tally.so",
  "forms.gle",
  "docs.google.com",
  "app.prighter.com",
  "app.termly.io",
  "privacyportal.onetrust.com",
  "privacyportal-uk.onetrust.com",
  "privacyportal-eu.onetrust.com",
  "privacyportal-de.onetrust.com",
  "dsar.cptn.co",
  "dsr.trustsuperset.com",
  "edpo.com",
  "submit-irm.trustarc.eu",
  "portal.usepylon.com",
  "www.vismasignforms.com",
])

function normHost(host) {
  return String(host ?? "").trim().toLowerCase().replace(/\.$/, "")
}

/** True for a shared form host or a subdomain of one. */
export function isSharedHost(host) {
  const h = normHost(host)
  return SHARED_FORM_HOSTS.some((s) => h === s || h.endsWith(`.${s}`))
}

/**
 * True when `host` is one of `domains` or a subdomain of one (no shared host
 * rule). Used for the recipe's own host check.
 */
export function hostMatchesDomains(host, domains) {
  const h = normHost(host)
  return domains.some((raw) => {
    const d = normHost(raw).replace(/^\*\./, "")
    return d.length > 0 && !d.includes("/") && (h === d || h.endsWith(`.${d}`))
  })
}

/**
 * True when `domain` is one of `trusted` or a subdomain of one. An entry with
 * a path is never a domain, and a shared host is never trusted as a domain.
 */
export function domainIsTrusted(domain, trusted) {
  const d = normHost(domain)
  if (!d || isSharedHost(d)) return false
  return trusted.some((t) => {
    const td = normHost(t)
    return td !== "" && !td.includes("/") && (d === td || d.endsWith(`.${td}`))
  })
}

/**
 * True when a page address is on the provider's own ground (see the header).
 * Only https counts.
 * @param {string | URL} address
 * @param {readonly string[]} trusted
 */
export function urlIsTrusted(address, trusted) {
  let url
  try {
    url = address instanceof URL ? address : new URL(String(address))
  } catch {
    return false
  }
  if (url.protocol !== "https:") return false
  const host = normHost(url.hostname)
  if (domainIsTrusted(host, trusted)) return true
  const path = url.pathname.replace(/\/+$/, "").toLowerCase()
  return trusted.some((t) => {
    const entry = String(t).trim().toLowerCase()
    const slash = entry.indexOf("/")
    if (slash <= 0) return false
    const entryHost = entry.slice(0, slash)
    const entryPath = entry.slice(slash).replace(/\/+$/, "")
    if (host !== entryHost || !entryPath) return false
    return path === entryPath || path.startsWith(`${entryPath}/`)
  })
}
