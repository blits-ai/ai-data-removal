/**
 * SMTP: the mailbox presets, the transport, and plain explanations of the
 * errors people run into. The password is passed in by the caller and kept in
 * memory only; nothing here writes it anywhere.
 */

import nodemailer from "nodemailer"

/**
 * @typedef {Object} SmtpPreset
 * @property {string} label
 * @property {string} host
 * @property {number} port
 * @property {boolean} secure  TLS from the start (465) instead of STARTTLS (587)
 * @property {string} help     where to make an app password
 * @property {string} [note]
 */

/** @type {Record<string, SmtpPreset>} */
export const SMTP_PRESETS = Object.freeze({
  gmail: {
    label: "Gmail or Google Workspace",
    host: "smtp.gmail.com",
    port: 465,
    secure: true,
    help: "https://support.google.com/accounts/answer/185833",
    note: "Needs two step verification and an app password (myaccount.google.com/apppasswords). A Google Workspace administrator can switch app passwords off.",
  },
  outlook: {
    label: "Outlook.com or Hotmail",
    host: "smtp-mail.outlook.com",
    port: 587,
    secure: false,
    help: "https://support.microsoft.com/en-us/account-billing/how-to-get-and-use-app-passwords-5896ed9b-4263-e681-128a-a6f2979a7944",
    note: "Microsoft has switched off password sign in for SMTP on many Outlook.com accounts, app passwords included. If the test fails with 5.7.139, use the preview files or another mailbox.",
  },
  microsoft365: {
    label: "Microsoft 365 (work or school)",
    host: "smtp.office365.com",
    port: 587,
    secure: false,
    help: "https://support.microsoft.com/en-us/account-billing/manage-app-passwords-for-two-step-verification-d6dc8c6d-4bf7-4851-ad95-6d07799387e9",
    note: "Needs Authenticated SMTP switched on for your mailbox by an administrator. From the end of December 2026 Microsoft switches it off by default.",
  },
  yahoo: {
    label: "Yahoo Mail",
    host: "smtp.mail.yahoo.com",
    port: 465,
    secure: true,
    help: "https://help.yahoo.com/kb/SLN15241.html",
    note: "Needs an app password from the Yahoo account security page.",
  },
  icloud: {
    label: "iCloud Mail",
    host: "smtp.mail.me.com",
    port: 587,
    secure: false,
    help: "https://support.apple.com/en-us/102654",
    note: "Needs an app specific password from account.apple.com. The login is your iCloud Mail address.",
  },
  fastmail: {
    label: "Fastmail",
    host: "smtp.fastmail.com",
    port: 465,
    secure: true,
    help: "https://www.fastmail.help/hc/en-us/articles/360058752854",
    note: "Needs an app password with SMTP access from Settings, Privacy and Security.",
  },
  custom: {
    label: "Another provider (you give the server and port)",
    host: "",
    port: 587,
    secure: false,
    help: "",
  },
})

/**
 * The preset that fits an address, or null.
 * @param {string} address
 */
export function guessPreset(address) {
  const domain = String(address ?? "").split("@").pop()?.toLowerCase() ?? ""
  if (["gmail.com", "googlemail.com"].includes(domain)) return "gmail"
  if (["outlook.com", "hotmail.com", "live.com", "msn.com"].includes(domain) || /^(outlook|hotmail|live)\.[a-z.]+$/.test(domain)) return "outlook"
  if (/^(yahoo|ymail|rocketmail)\.[a-z.]+$/.test(domain)) return "yahoo"
  if (["icloud.com", "me.com", "mac.com"].includes(domain)) return "icloud"
  if (["fastmail.com", "fastmail.fm"].includes(domain)) return "fastmail"
  return null
}

/**
 * nodemailer transport options for the mailbox settings and the password.
 * @param {import("../profile.js").MailSettings} settings
 * @param {string} password
 * @param {Record<string, unknown>} [extra] only the tests pass this (a local server without TLS)
 */
export function transportOptions(settings, password, extra = {}) {
  return {
    host: settings.host,
    port: settings.port,
    secure: settings.secure,
    requireTLS: !settings.secure,
    auth: { user: settings.user, pass: password },
    connectionTimeout: 30_000,
    greetingTimeout: 30_000,
    socketTimeout: 60_000,
    ...extra,
  }
}

/**
 * @param {import("../profile.js").MailSettings} settings
 * @param {string} password
 * @param {Record<string, unknown>} [extra]
 */
export function createTransport(settings, password, extra) {
  return nodemailer.createTransport(transportOptions(settings, password, extra))
}

/**
 * @typedef {Object} SmtpProblem
 * @property {"auth" | "smtp_off" | "rate_limit" | "sender_refused" | "recipient_refused" | "connection" | "other"} kind
 * @property {boolean} stopsRun  true when sending more now is pointless
 * @property {string} message    what happened, in plain words
 * @property {string} advice     what to do
 */

/**
 * Explain an SMTP error in plain words.
 * @param {any} err a nodemailer error
 * @param {string} [presetKey]
 * @returns {SmtpProblem}
 */
export function explainSmtpError(err, presetKey) {
  const code = String(err?.code ?? "")
  const responseCode = Number(err?.responseCode ?? 0)
  const text = `${err?.response ?? ""} ${err?.message ?? ""}`
  const preset = presetKey ? SMTP_PRESETS[presetKey] : undefined
  const help = preset?.help ? ` See ${preset.help}` : ""

  if (/5\.7\.139|SmtpClientAuthentication is disabled|basic authentication is disabled|5\.7\.3 Authentication unsuccessful/i.test(text)) {
    return {
      kind: "smtp_off",
      stopsRun: true,
      message: "Your mail provider has switched off sending with a password over SMTP for this account.",
      advice:
        "For Microsoft 365, an administrator can switch on Authenticated SMTP for your mailbox. For Outlook.com, Microsoft no longer allows it on many accounts. You can still read the preview files and send them from your mail program, or use another mailbox." +
        help,
    }
  }
  if (/Application-specific password required|5\.7\.9 Application/i.test(text)) {
    return {
      kind: "auth",
      stopsRun: true,
      message: "Your mail provider wants an app password, not your normal password.",
      advice: `Turn on two step verification, make an app password and use that.${help}`,
    }
  }
  if (code === "EAUTH" || responseCode === 535 || responseCode === 534 || /authentication failed|Username and Password not accepted|Invalid login/i.test(text)) {
    return {
      kind: "auth",
      stopsRun: true,
      message: "The mailbox refused the login: the user name or the app password is wrong.",
      advice: `Check the login name (usually your full address) and make a new app password; a normal password rarely works.${help}`,
    }
  }
  if (
    /Daily user sending (quota|limit) exceeded|5\.4\.5|sending limit|rate limit|too many (messages|mails|connections|login attempts)|SubmissionQuotaExceeded|4\.7\.0 Try again later|4\.3\.2|throttl|5\.7\.520|5\.7\.708/i.test(
      text,
    ) ||
    responseCode === 421 ||
    responseCode === 452 ||
    responseCode === 454
  ) {
    return {
      kind: "rate_limit",
      stopsRun: true,
      message: "Your mail provider says you are sending too much for now.",
      advice: "Stop for today and run send again tomorrow: the tool skips what already went out. You can lower --per-day or raise --min-delay.",
    }
  }
  if (/5\.7\.60|SendAsDenied|not (allowed|authorized) to send|sender address rejected|5\.7\.1 .*sender/i.test(text) || err?.command === "MAIL FROM") {
    return {
      kind: "sender_refused",
      stopsRun: true,
      message: "Your mail provider does not let this login send from this From address.",
      advice: "Use the address of the mailbox you log in to as the From address, or an alias your provider allows.",
    }
  }
  if (err?.command === "RCPT TO" || (responseCode >= 550 && responseCode <= 553) || /recipient|mailbox unavailable|user unknown|no such user/i.test(text)) {
    return {
      kind: "recipient_refused",
      stopsRun: false,
      message: "The provider's address was refused.",
      advice: "The address in the list may be out of date. Please report it (see the README); the tool skips it on the next run.",
    }
  }
  if (["ECONNECTION", "ETIMEDOUT", "ESOCKET", "EDNS", "ECONNREFUSED", "ENOTFOUND", "ECONNRESET", "ETLS"].includes(code)) {
    return {
      kind: "connection",
      stopsRun: true,
      message: "The tool could not reach the mail server.",
      advice: "Check the internet connection and the server and port. Some networks block ports 465 and 587; try another network.",
    }
  }
  return {
    kind: "other",
    stopsRun: true,
    message: `The mail server answered: ${String(err?.response ?? err?.message ?? err).slice(0, 300)}`,
    advice: "Run send again later; the tool skips what already went out.",
  }
}
