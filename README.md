# AI Data Removal

A free command line tool that asks B2B contact databases and data vendors (Apollo.io, ZoomInfo, Lusha, the vendors behind them, 263 companies in all) to delete your personal data.
It writes one request per company, sends it from **your own mailbox in your own name**, and helps you fill in the web forms of companies that only take a form.
It keeps a log on your computer, so you can stop at any time and continue later.

Blits.ai maintains the list of companies and the tool. Nothing goes through Blits.ai: no data, no mail, no telemetry.

Prefer to write to one company by hand? [blits.ai/ai-data-removal](https://www.blits.ai/ai-data-removal) has a page per company with its privacy address or removal form and a request text to copy, and the same list as [open data](https://www.blits.ai/ai-data-removal/open-data).

## What it does not do

- It does not send anything without your confirmation. Every sending step is a dry run until you say yes.
- It does not press the final submit button of a web form, and it never solves, bypasses or works around a captcha or any other bot check. You look over each form, pass any check yourself, and press the button yourself.
- It does not read the replies and sends no reminders (version 1). Answers arrive in your own inbox.
- It does not store your mail password or an API key. It does not send your details to Blits.ai or to anyone except the companies you write to.
- It gives no legal advice and no guarantee of what a company does with your request.

## Quick start

You need [Node.js](https://nodejs.org) 20 or newer. Open a terminal and run:

```sh
npx github:blits-ai/ai-data-removal
```

Or download it first and run it from the folder:

```sh
git clone https://github.com/blits-ai/ai-data-removal.git
cd ai-data-removal
npm install
npx ai-data-removal
```

Without a command, the tool takes you through every step: your details, a preview, sending the mails, and the web forms. You can also run each step on its own, as below.

## The steps

### 1. Your details: `setup`

```sh
npx ai-data-removal setup
```

The tool asks your first and last name, the email address or addresses to remove, the country you live in, and the countries you work in (optional). Some forms ask for a LinkedIn profile link, a company or a phone number; those are optional too.

The details are saved in `~/.ai-data-removal/profile.json`, a file only your user can read.

### 2. Preview: `preview`

```sh
npx ai-data-removal preview
```

A dry run. It shows how many mails and forms your details lead to, and writes every mail to `~/.ai-data-removal/preview/`:

- `mails.txt`: every mail as plain text, to read in any editor;
- one `.eml` file per mail, which your mail program opens as the mail itself (Outlook on Windows opens it as a draft you could send by hand);
- `forms.txt`: the web forms.

Which text a company gets:

- **The GDPR text** when you live in the EU, the EEA or the UK, or the company is established there. It asks for erasure under Article 17, objects to direct marketing under Article 21, asks where the data came from (Article 15), asks the company to tell the customers and suppliers it shared your data with (Article 19), and reminds it of the one month it has to act (Article 12).
- **The plain text** otherwise. It asks the same things without citing a law.

A company whose data covers only some countries gets a request only when you live or work in one of them.

### 3. Send the mails: `send`

```sh
npx ai-data-removal send
```

The tool sends one mail to each company that takes requests by mail, from your own mailbox over SMTP:

1. It asks which mailbox you send from and which provider it is with (Gmail or Google Workspace, Outlook.com, Microsoft 365, Yahoo, iCloud, Fastmail, or another server you name). These settings are saved without the password.
2. It asks for the **app password** of that mailbox (typing is hidden), or reads it from the environment variable `AI_DATA_REMOVAL_SMTP_PASSWORD`. The password stays in memory and is never written anywhere.
3. It checks the login, offers to send a **test mail to yourself** first, and asks for your yes before the first request goes out.
4. It sends one mail every 30 to 60 seconds, at most 100 in 24 hours, so your mail provider does not see a burst. Change this with `--min-delay`, `--max-delay` and `--per-day`.

Every mail is logged in `~/.ai-data-removal/sent.jsonl` with the time and its Message-ID the moment it goes out. You can stop with Ctrl+C at any time; the next `send` skips what was already sent. When your mail provider says you sent too much, the tool stops and tells you to continue tomorrow.

When an error happens, the tool says in plain words what it means and what to do: a wrong app password, SMTP switched off for your account, a sending limit, a refused address.

### 4. The web forms: `forms`

```sh
npx ai-data-removal forms
```

Fifteen companies in the list take requests only through a web form. For each one your details lead to, the tool:

1. opens the form in a visible browser window on your computer (your installed Google Chrome or Microsoft Edge, with an empty profile; Chrome shows a bar saying it is controlled by automated software);
2. fills it in, but only while the page is on the company's own website as listed in the provider list:
   - with a **tested recipe** when the list has one (8 forms were tested against the live form, without submitting);
   - otherwise, if you chose to use AI, with a field mapping proposed by the model (see below);
   - otherwise, or when either does not fit the page, not at all;
3. prints every value you still have to enter, each with its label (name, email, country, the request text), so you can copy it;
4. waits while **you** look over the form, change what you want, pass any captcha yourself, and press the page's own button;
5. asks whether it went through, and logs your answer in `~/.ai-data-removal/forms.jsonl`.

If the page moves to another website, the tool says so and fills in nothing there. If no browser can be started, the tool prints the address and your values, and you fill in the form in your own browser.

Many companies that take mail also have a form. The mail is enough; `forms --include-both` also offers those forms.

### 5. Status: `status`

```sh
npx ai-data-removal status
```

What was sent and when, the day each GDPR answer is due, the forms you sent, what was refused, and what is still to do.

The tool does not read replies. **Answers arrive in your own inbox.** Under the GDPR a company has one month to act on your request (Article 12(3)); it may extend that by two more months if it tells you why. Some companies first mail you a link to confirm the request: open it, or the request does not go ahead.

## App passwords

Most mail providers do not let a program log in with your normal password. You make an **app password** for this tool instead, and you can delete it again when you are done.

**Gmail and Google Workspace.** Turn on two step verification for your Google Account, then make an app password at [myaccount.google.com/apppasswords](https://myaccount.google.com/apppasswords). Google's help: [Sign in with app passwords](https://support.google.com/accounts/answer/185833). A Workspace administrator can switch app passwords off.

**Microsoft.**
- Outlook.com, Hotmail and Live: Microsoft's help is [How to get and use app passwords](https://support.microsoft.com/en-us/account-billing/how-to-get-and-use-app-passwords-5896ed9b-4263-e681-128a-a6f2979a7944). Be aware that Microsoft has switched off password login for SMTP on many personal accounts, app passwords included. If the tool reports error 5.7.139, your account cannot send this way: use another mailbox, or send the `.eml` files from the preview yourself.
- Microsoft 365 (work or school): see [Manage app passwords for a work or school account](https://support.microsoft.com/en-us/account-billing/manage-app-passwords-for-two-step-verification-d6dc8c6d-4bf7-4851-ad95-6d07799387e9). Your administrator must also switch on Authenticated SMTP for your mailbox ([Microsoft's instructions](https://learn.microsoft.com/en-us/exchange/clients-and-mobile-in-exchange-online/authenticated-client-smtp-submission)). Microsoft switches it off by default for existing tenants from the end of December 2026.

**Others.** [Yahoo](https://help.yahoo.com/kb/SLN15241.html), [iCloud](https://support.apple.com/en-us/102654) and [Fastmail](https://www.fastmail.help/hc/en-us/articles/360058752854) all use app passwords too. For another provider, choose "Another provider" and give its SMTP server and port.

## Optional: AI for forms without a recipe

For a form without a tested recipe, an AI model can say which field is which. This is optional, uses **your own OpenAI API key**, and only runs when you say yes.

**The model never receives your details.** It receives:

1. the form's own description, read from the page: the labels, field names, types, the options of lists and radio buttons, and which fields are required. No value anybody typed is read;
2. the **names** of the values the tool can fill in: `first_name`, `last_name`, `full_name`, `email`, `company`, `country_name`, `country_code`, `linkedin_url`, `phone`, `request_text`. The same list for everybody.

It answers, field by field, which name goes where, or which of the form's own options to choose (for example "Delete my data"). The tool checks that answer against a fixed schema, fills in your values on your computer, and shows you what it filled before you submit. As a second safeguard, the tool removes your name, addresses, phone number, LinkedIn link and company from the description if a page happens to show them.

The key is read from the `OPENAI_API_KEY` environment variable or asked at the prompt (hidden), and never saved. The default model is `gpt-6-luna`; choose another with `--model` or `AI_DATA_REMOVAL_MODEL`. Use `--no-ai` to switch the question off. The request goes straight from your computer to `api.openai.com` with `store: false`.

## Your files, and how to delete them

Everything the tool keeps is in one folder: `~/.ai-data-removal/` (on Windows `C:\Users\<you>\.ai-data-removal\`). Choose another folder with `--home <folder>` or the `AI_DATA_REMOVAL_HOME` environment variable.

| File | What it holds |
| --- | --- |
| `profile.json` | your details and your mailbox settings, never a password or key |
| `sent.jsonl` | one line per mail sent: company, address, time, Message-ID |
| `forms.jsonl` | one line per form: company, your answer, time |
| `preview/` | the mails of the last preview |
| `providers.json` | a newer provider list, only after `update-data` |

To delete everything, delete the folder:

```sh
rm -rf ~/.ai-data-removal
```

On Windows, in Command Prompt: `rmdir /s %USERPROFILE%\.ai-data-removal`. Also delete the app password at your mail provider when you no longer need it. The mails you sent stay in the Sent folder of your mailbox.

## Network calls

The tool makes no network call except:

- SMTP to your own mail provider, when you send;
- the web forms you open in the browser window;
- the optional OpenAI call, only with your key and your yes;
- `update-data`, only when you run it: it downloads the latest list from `https://raw.githubusercontent.com/blits-ai/ai-data-removal/main/data/providers.json`.

No analytics, no update checks, nothing to Blits.ai.

## Commands

```text
ai-data-removal                 guided run: details, preview, send, forms, status
ai-data-removal setup           your details
ai-data-removal list            the companies (--channel mail|form|both, --country NL, --search text, --mine, --json)
ai-data-removal preview         dry run, writes every mail to read (--out <folder>)
ai-data-removal send            the mails (--preset, --host, --port, --user, --from, --min-delay, --max-delay,
                                --per-day, --test-mail, --dry-run, --yes, --only slug,slug, --retry-refused)
ai-data-removal forms           the web forms (--include-both, --again, --only slug,slug, --browser chrome|msedge,
                                --model, --no-ai)
ai-data-removal status          what went out and what is still to do
ai-data-removal update-data     download the latest provider list
```

`--help` shows every option.

## A wrong address, or a company that is missing

The list of companies is [`data/providers.json`](data/providers.json). Each entry gives the address or form where the company takes privacy requests, with a link to the company's own page that says so.

- To report a wrong or bounced address, or a form that moved, [open an issue](https://github.com/blits-ai/ai-data-removal/issues) with the company's name and the link to its page that shows the right address.
- To add a company or fix an entry yourself, open a pull request against `data/providers.json`. [CONTRIBUTING.md](CONTRIBUTING.md) explains how an entry is checked.

## Legal note

You send these requests yourself, in your own name, from your own mailbox. Blits.ai receives none of your details or mails, is not your representative, and does not act for you. This tool and its texts are not legal advice. Blits.ai gives no guarantee that a company answers, deletes your data, or keeps it deleted, and no guarantee that the provider list is complete or current.

## License

The code is under the [MIT License](LICENSE). The provider list in [`data/`](data/) is under [CC BY 4.0](data/LICENSE): when you reuse it, credit it as "AI Data Removal provider registry by Blits.ai".
