// A local SMTP server on 127.0.0.1 for the tests. Mail sent to it goes
// nowhere: it is kept in memory so a test can read it.

import { SMTPServer } from "smtp-server"

/**
 * @param {{ password?: string, rejectRecipients?: string[], failData?: string }} [options]
 */
export async function startFakeSmtp(options = {}) {
  const messages = []
  let connections = 0
  const server = new SMTPServer({
    secure: false,
    disabledCommands: ["STARTTLS"],
    allowInsecureAuth: true,
    authMethods: ["PLAIN", "LOGIN"],
    logger: false,
    onConnect(_session, cb) {
      connections++
      cb()
    },
    onAuth(auth, _session, cb) {
      if (auth.password === (options.password ?? "app-password")) return cb(null, { user: auth.username })
      const err = new Error("5.7.8 Username and Password not accepted")
      err.responseCode = 535
      return cb(err)
    },
    onRcptTo(address, _session, cb) {
      if ((options.rejectRecipients ?? []).includes(address.address)) {
        const err = new Error("5.1.1 The email account that you tried to reach does not exist")
        err.responseCode = 550
        return cb(err)
      }
      cb()
    },
    onData(stream, session, cb) {
      const chunks = []
      stream.on("data", (c) => chunks.push(c))
      stream.on("end", () => {
        if (options.failData) {
          const err = new Error(options.failData)
          err.responseCode = 550
          return cb(err)
        }
        messages.push({
          from: session.envelope.mailFrom.address,
          to: session.envelope.rcptTo.map((r) => r.address),
          raw: Buffer.concat(chunks).toString("utf8"),
        })
        cb()
      })
    },
  })
  await new Promise((resolve, reject) => {
    server.once("error", reject)
    server.listen(0, "127.0.0.1", resolve)
  })
  const port = server.server.address().port
  return {
    port,
    messages,
    connections: () => connections,
    /** Mailbox settings pointing at this server. */
    settings: (from = "alex.examplestone@example.com") => ({ preset: "custom", host: "127.0.0.1", port, secure: false, user: from, from }),
    close: () => new Promise((resolve) => server.close(resolve)),
  }
}

/** A nodemailer transport factory for a server without TLS (tests only). */
export async function plainTransportFactory() {
  const { createTransport } = await import("../../src/mail/smtp.js")
  return (settings, password) => createTransport(settings, password, { ignoreTLS: true, requireTLS: false })
}

/** Decode a quoted printable body enough to search it. */
export function decodeQp(raw) {
  return raw.replace(/=\r?\n/g, "").replace(/=([0-9A-F]{2})/g, (_m, hex) => String.fromCharCode(Number.parseInt(hex, 16)))
}
