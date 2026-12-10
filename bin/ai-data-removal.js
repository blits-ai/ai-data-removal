#!/usr/bin/env node
// Written so that an old Node can parse it and say what is needed.
var major = Number(String(process.versions.node).split(".")[0])
if (!(major >= 20)) {
  process.stderr.write("AI Data Removal needs Node.js 20 or newer. You have " + process.versions.node + ". Get it from https://nodejs.org\n")
  process.exit(1)
}
import("../src/cli.js").then(
  function (cli) {
    return cli.main(process.argv.slice(2)).then(function (code) {
      process.exitCode = code
    })
  },
  function (err) {
    process.stderr.write(String((err && err.stack) || err) + "\n")
    process.exit(1)
  },
)
