# AI Data Removal

A free command line tool that asks B2B contact databases and data vendors (Apollo.io, ZoomInfo, Lusha, the vendors behind them, 264 companies in all) to delete your personal data.
It writes one request per company and sends it from **your own mailbox in your own name**.
With one command, `autopilot`, it does the rest on its own too: it reads the answers in that mailbox, answers standard questions, opens confirmation links, fills in and sends the web forms it can, and goes on in the background until every company has answered.
It keeps a log on your computer, so you can stop at any time and continue later.

Blits.ai maintains the list of companies and the tool. Nothing goes through Blits.ai: no data, no mail, no telemetry.

Prefer to write to one company by hand? [blits.ai/ai-data-removal](https://www.blits.ai/ai-data-removal) has a page per company with its privacy address or removal form and a request text to copy, and the same list as [open data](https://www.blits.ai/ai-data-removal/open-data).

## What it does not do

- It does not send anything before you said yes. The step by step commands ask before every step; the autopilot asks once and then works on its own.
- It never solves, bypasses or works around a captcha or any other bot check. A form with a check that asks for an answer is never sent by the tool: the request goes by mail where the company takes mail, and otherwise that one form is left for you.
- It does not fill in or press anything on a page outside the company's own website as listed in the provider list.
- It does not write your own words: every mail it sends is one of the fixed texts in [`src/texts.js`](src/texts.js). No model writes a mail in your name.
- It does not keep your mail password or an API key in a file. Only when you say so, the autopilot keeps them in the credential store of your operating system (the Keychain on a Mac). It does not send your details to Blits.ai or to anyone except the companies you write to.
- It does not change your mailbox: it reads without marking a mail as read, and never moves or deletes one.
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

Without a command, the tool takes you through your details and a preview, and then offers to do everything else on its own (the autopilot). You can also run each step on its own, as below.

## The autopilot: the tool does it all

```sh
npx ai-data-removal autopilot --install
```

You type your app password once (hidden) and say yes once. From then on the tool works without you. One pass:

1. **Sends** the request mails that are still to go, paced, at most 100 in 24 hours. After a network hiccup it tries again (after 15 seconds, 1, 3 and 10 minutes) instead of stopping.
2. **Reads the answers** in the same mailbox over IMAP, read only. It first looks at the sender, subject and thread headers only, and opens just the mails that belong to a request: an answer in the thread of a request, a delivery failure for an address a request went to, or a mail from the domain of a company it wrote to. The rest of your mailbox is never opened.
3. **Acts on each answer:**

   | The company says | The tool |
   | --- | --- |
   | the address does not exist (a bounce) | marks the address, and uses the company's web form when it has one |
   | your data is removed, or we hold no data | closes the request |
   | we received your request | waits; when the answer also offers a form "if you wish", the tool sends that form as an extra |
   | confirm through this link | opens the link in the browser and presses the one confirm button, only when the page is on the company's own website |
   | use our web form | fills in and sends that form, at the address the answer itself names when that is on the company's own website; when it cannot (a captcha), answers with the fixed text that the request by mail stands |
   | prove who you are, or give more details | answers once with the fixed text that holds your details and says no identity document is needed for this |
   | shall we go ahead with the erasure? | answers once with the fixed yes, since the request already asked for it |
   | a secure message waits on our site | leaves it for you: the answer only opens on the company's own site, often after a consent screen the tool accepts for nobody |
   | send it from the address it is about, or confirm in a mail we send to your other address | leaves it for you, and names the addresses: the tool reads and sends from one mailbox |
   | we refuse, or anything unclear | leaves it for you, and says so in `status` |

   A company gets at most two follow ups, and never the same one twice. When a newer version of the tool reads answers better, it reads the answers of earlier passes again, and a changed meaning replaces the old one.
4. **Fills in and sends the web forms** of the companies that only take a form (see [the web forms](#4-the-web-forms-forms) for how a form is filled). A form is sent only when the page is on the company's own website, the fields were filled by a tested recipe, a checked AI mapping or the built in form reader, no captcha asks for an answer, and no required field is empty. The built in reader needs no key: it places your details by the form's own words (name, email, country, the kind of request), and only on a form that says it is for a privacy request. It never ticks a newsletter box and never presses a button that says "Subscribe", "Next" or "Get code". A form that takes just one email address is sent once for each of your addresses. When the address your request went to turns out dead and the list later names another one, the request goes out again.
5. **Writes down** what happened in `~/.ai-data-removal/`, and what, if anything, is left for you.

With `--install` the tool also plans a background job for your user (launchd on a Mac, a systemd user timer on Linux, Task Scheduler on Windows) that repeats the pass every hour, so the daily maximum, slow answers and late confirmation links need no attention. Change the pace with `--every 120` (minutes). For that the app password is kept in the credential store of your system: the Keychain on a Mac, the Secret Service (GNOME Keyring, KWallet) on Linux, a file encrypted for your Windows user (DPAPI) on Windows. It is never written to a file of the tool, a log or a command line.

```sh
npx ai-data-removal status                  # where things stand, and what is left for you
npx ai-data-removal autopilot               # one pass now, in the terminal
npx ai-data-removal autopilot --uninstall   # stop: removes the job, the kept password and the kept key
```

Other options: `--dry-run` (read the answers and say what the tool would do; nothing is sent, pressed or written down), `--no-forms` (leave the web forms alone), `--no-replies` (read the answers but send no follow up), `--no-ai` (rules only), `--headed` (show the browser window; it is hidden by default here), `--yes` (skip the one question).

**What the autopilot cannot do for you**

- A form with a captcha that asks for an answer. The tool never answers one.
- A confirmation mail that arrives in a mailbox the tool does not read. It reads the mailbox it sends from. A form sent for another address of yours may mail its confirmation link to that address.
- A company that only acts on a request sent from the address the data is about. Some look only at the address a mail comes from and answer "write to us from your other address". The tool tells you which companies, and for which addresses.
- A form the built in reader cannot place: one that needs a detail your profile does not have (a company, a LinkedIn link, the page about you), one that works in several steps or mails a code first, or one inside an embedded frame.
- Reading the answers in a Microsoft 365 mailbox: Microsoft accepts only its own sign in for IMAP there, which this tool does not support. Sending still works where your administrator allows it.
- A company that refuses, or asks for something no fixed text covers.

`status` lists each of these under "Left for you". When you have done one yourself, tell the tool, so it leaves the list:

```sh
npx ai-data-removal handled --only zoominfo            # done by hand, their answer follows
npx ai-data-removal handled --only zoominfo --closed   # they removed your data, or hold none
```

**With your own OpenAI key (optional)** the autopilot understands answers the built in rules cannot place, and can fill in forms the built in reader cannot read. Before an answer goes to the model, the tool swaps your name, addresses, phone number, LinkedIn link and company for placeholders, cuts off the quoted copy of your own request, and strips the query part off every link. What a company itself writes about you in its answer (for example another address it found) is not swapped, so leave the key out if you do not want an answer to reach OpenAI at all. The model only picks one of eleven fixed categories; it never writes a mail. Give the key in the `OPENAI_API_KEY` environment variable; with `--install` it is kept in the same credential store, because a background job does not see your terminal's environment.

## What to expect

What we learned from real runs of the tool:

- **It takes more than a day.** The tool sends at most 100 mails in 24 hours, and the list can lead to more than 200. The autopilot goes on by itself the next day, as long as your computer is on and awake: a sleeping computer sends nothing. `--per-day 200` sends more in one day. Check the limit of your mail provider first.
- **Answers differ a lot.** Some companies confirm within the hour that your data is removed or that they hold none. Others send a receipt first and take the month the GDPR gives them, or longer when they tell you why.
- **Some want a detail to find you**, such as the registration number of your company. Whether you give it is your choice. Some ask for a national identification number of their own country. If you do not have one, say so and ask them to search on your name and email addresses.
- **More than one email address means more confirmations.** Every request names all your addresses but goes out from one mailbox. A few companies mail a confirmation to each address, or only act on a request that comes from the address itself. Send that one from the other mailbox yourself.
- **Look in your spam folder too**, in every mailbox you entered. Confirmation mails can end up there.
- **A company can refuse**, for example on "legitimate grounds". The tool does not argue with it. Under the GDPR you can complain to the data protection authority of your country.

## The steps

### 1. Your details: `setup`

```sh
npx ai-data-removal setup
```

The tool asks your first and last name, the email address or addresses to remove, the country you live in, and the countries you work in (optional). Some forms ask for a LinkedIn profile link, a company or a phone number; those are optional too.

A few companies on the list hold data about a narrow group of people only, for example a business register that lists the directors and shareholders of companies in one country. When such a company covers a country you live or work in, `setup` tells you which people it holds and asks whether that is you. Without a yes it gets no request: it would only have to answer that it holds nothing about you. After a yes, `setup` asks your position at the company when that company needs it to find you. Your position goes to that company alone.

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

A company whose data covers only some countries gets a request only when you live or work in one of them. A company that holds a narrow group of people only gets a request only when you said in `setup` that the group fits you.

### 3. Send the mails: `send`

```sh
npx ai-data-removal send
```

The tool sends one mail to each company that takes requests by mail, from your own mailbox over SMTP:

1. It asks which mailbox you send from and which provider it is with (Gmail or Google Workspace, Outlook.com, Microsoft 365, Yahoo, iCloud, Fastmail, or another server you name). These settings are saved without the password.
2. It asks for the **app password** of that mailbox (typing is hidden), or reads it from the environment variable `AI_DATA_REMOVAL_SMTP_PASSWORD`. In this step the password stays in memory and is never written anywhere.
3. It checks the login, offers to send a **test mail to yourself** first, and asks for your yes before the first request goes out.
4. It sends one mail every 30 to 60 seconds, at most 100 in 24 hours, so your mail provider does not see a burst. Change this with `--min-delay`, `--max-delay` and `--per-day`.

Every mail is logged in `~/.ai-data-removal/sent.jsonl` with the time and its Message-ID the moment it goes out. You can stop with Ctrl+C at any time; the next `send` skips what was already sent. When the connection to the mail server drops, the tool waits and tries again, up to four times. When your mail provider says you sent too much, the tool stops and tells you to continue tomorrow. `status` shows why the last run stopped.

When an error happens, the tool says in plain words what it means and what to do: a wrong app password, SMTP switched off for your account, a sending limit, a refused address. You can paste the app password as the web page shows it, spaces included. When the mailbox refuses it, the autopilot asks again, up to three times.

### 4. The web forms: `forms`

```sh
npx ai-data-removal forms
```

Nineteen companies in the list take requests only through a web form. This step is the careful way: the tool fills the form in and **you** press the button. (The autopilot presses it for you, after the checks listed above.) For each form your details lead to, the tool:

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

What was sent and when, the day each GDPR answer is due, the forms that were sent, what was refused, what the companies answered (as far as the autopilot read it), why the last run stopped, and what is left for you.

Did you answer a company, confirm a mail or send a form yourself? `handled --only slug,slug` notes it, and `--closed` closes the request. It sends nothing; it only writes to the local logs.

Without the autopilot the tool does not read replies: **answers arrive in your own inbox.** Under the GDPR a company has one month to act on your request (Article 12(3)); it may extend that by two more months if it tells you why. Some companies first mail you a link to confirm the request: open it, or the request does not go ahead. The autopilot does this for you.

## App passwords

Most mail providers do not let a program log in with your normal password. You make an **app password** for this tool instead, and you can delete it again when you are done.

**Gmail and Google Workspace.** Turn on two step verification for your Google Account, then make an app password at [myaccount.google.com/apppasswords](https://myaccount.google.com/apppasswords). Google's help: [Sign in with app passwords](https://support.google.com/accounts/answer/185833). A Workspace administrator can switch app passwords off.

**Microsoft.**
- Outlook.com, Hotmail and Live: Microsoft's help is [How to get and use app passwords](https://support.microsoft.com/en-us/account-billing/how-to-get-and-use-app-passwords-5896ed9b-4263-e681-128a-a6f2979a7944). Be aware that Microsoft has switched off password login for SMTP on many personal accounts, app passwords included. If the tool reports error 5.7.139, your account cannot send this way: use another mailbox, or send the `.eml` files from the preview yourself.
- Microsoft 365 (work or school): see [Manage app passwords for a work or school account](https://support.microsoft.com/en-us/account-billing/manage-app-passwords-for-two-step-verification-d6dc8c6d-4bf7-4851-ad95-6d07799387e9). Your administrator must also switch on Authenticated SMTP for your mailbox ([Microsoft's instructions](https://learn.microsoft.com/en-us/exchange/clients-and-mobile-in-exchange-online/authenticated-client-smtp-submission)). Microsoft switches it off by default for existing tenants from the end of December 2026.

**Others.** [Yahoo](https://help.yahoo.com/kb/SLN15241.html), [iCloud](https://support.apple.com/en-us/102654) and [Fastmail](https://www.fastmail.help/hc/en-us/articles/360058752854) all use app passwords too. For another provider, choose "Another provider" and give its SMTP server and port.

## Optional: AI for forms without a recipe

For a form without a tested recipe, an AI model can say which field is which. This is optional, uses **your own OpenAI API key**, and in the `forms` step only runs when you say yes. (For what the model sees of an answer in your mailbox, see the autopilot above.)

**The model never receives your details.** It receives:

1. the form's own description, read from the page: the labels, field names, types, the options of lists and radio buttons, and which fields are required. No value anybody typed is read;
2. the **names** of the values the tool can fill in: `first_name`, `last_name`, `full_name`, `email`, `company`, `country_name`, `country_code`, `linkedin_url`, `phone`, `request_text`. The same list for everybody.

It answers, field by field, which name goes where, or which of the form's own options to choose (for example "Delete my data"). The tool checks that answer against a fixed schema and fills in your values on your computer. In the `forms` step it shows you what it filled before you submit. As a second safeguard, the tool removes your name, addresses, phone number, LinkedIn link and company from the description if a page happens to show them.

The key is read from the `OPENAI_API_KEY` environment variable or asked at the prompt (hidden), and never saved in a file. The default model is `gpt-6-luna`; choose another with `--model` or `AI_DATA_REMOVAL_MODEL`. Use `--no-ai` to switch the question off. The request goes straight from your computer to `api.openai.com` with `store: false`.

## Your files, and how to delete them

Everything the tool keeps is in one folder: `~/.ai-data-removal/` (on Windows `C:\Users\<you>\.ai-data-removal\`). Choose another folder with `--home <folder>` or the `AI_DATA_REMOVAL_HOME` environment variable.

| File | What it holds |
| --- | --- |
| `profile.json` | your details and your mailbox settings, never a password or key |
| `sent.jsonl` | one line per mail sent: company, address, time, Message-ID |
| `forms.jsonl` | one line per form: company, whether it was sent and by whom, time |
| `inbox.jsonl` | one line per answer the autopilot handled: company, sender, kind of answer, what the tool did. Never the text of a mail |
| `runs.jsonl` | one line per run: how many mails went out and why it stopped |
| `autopilot.json`, `autopilot.log` | the switch of the autopilot, and what the background runs printed |
| `preview/` | the mails of the last preview |
| `providers.json` | a newer provider list, only after `update-data` |

To delete everything, first stop the autopilot if you switched it on (this removes the background job and the kept password and key), then delete the folder:

```sh
npx ai-data-removal autopilot --uninstall
rm -rf ~/.ai-data-removal
```

On Windows, in Command Prompt: `rmdir /s %USERPROFILE%\.ai-data-removal`. Also delete the app password at your mail provider when you no longer need it. The mails you sent stay in the Sent folder of your mailbox.

## Network calls

The tool makes no network call except:

- SMTP to your own mail provider, when you send;
- IMAP to your own mail provider, read only, when the autopilot reads the answers;
- the web forms and confirmation links opened in the browser;
- the optional OpenAI call, only with your key;
- `update-data`, only when you run it: it downloads the latest list from `https://raw.githubusercontent.com/blits-ai/ai-data-removal/main/data/providers.json`.

No analytics, no update checks, nothing to Blits.ai.

## Commands

```text
ai-data-removal                 guided run: details, preview, then the autopilot or step by step
ai-data-removal autopilot       the tool does it all (--install, --uninstall, --every 60, --once, --yes,
                                --no-forms, --no-replies, --no-ai, --headed)
ai-data-removal setup           your details
ai-data-removal list            the companies (--channel mail|form|both, --country NL, --search text, --mine, --json)
ai-data-removal preview         dry run, writes every mail to read (--out <folder>)
ai-data-removal send            the mails (--preset, --host, --port, --user, --from, --min-delay, --max-delay,
                                --per-day, --test-mail, --dry-run, --yes, --only slug,slug, --retry-refused)
ai-data-removal forms           the web forms (--include-both, --again, --only slug,slug, --browser chrome|msedge,
                                --model, --no-ai)
ai-data-removal status          what went out and what is still to do
ai-data-removal handled         note what you did yourself (--only slug,slug, --closed)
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
