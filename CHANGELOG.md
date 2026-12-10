# Changelog

## 1.0.1 (2026-12-10)

- Fixed: on Node 24 and newer the tool stopped with "readline was closed" when the answers came from a pipe or a file instead of the keyboard.
- The tests now also run on Node 24 and 26.
- `LICENSE` holds the plain MIT text, so GitHub shows the licence; the note on the provider list (CC BY 4.0) stays in the README and in `data/LICENSE`.

## 1.0.0 (2026-12-10)

The first release.

- Guided run and the commands `setup`, `list`, `preview`, `send`, `forms`, `status` and `update-data`.
- Request texts 1.0, in the first person: the GDPR text (Articles 17, 21, 15, 19 and 12) and the plain text.
- Sending from your own mailbox over SMTP, with presets for Gmail and Google Workspace, Outlook.com, Microsoft 365, Yahoo, iCloud and Fastmail; paced (30 to 60 seconds between mails, at most 100 per 24 hours by default) and resumable from a local log.
- Web forms in a visible browser (your installed Chrome or Edge): filled by a tested recipe, by an optional AI field mapping with your own OpenAI key, or by hand with the values printed. The tool never submits a form and never touches a captcha.
- The provider registry `data/providers.json` with 263 providers, its JSON schema and `npm run validate-data`.
