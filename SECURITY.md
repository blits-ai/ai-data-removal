# Security

## Reporting a problem

Please report a security problem privately by mail to **support@blits.ai**,
not in a public issue. Describe what you found, how to reproduce it, and which
version or commit you used. We confirm that we received it and tell you what we
do about it.

## What counts

This tool handles a person's details, their mail login and, optionally, their
OpenAI key. We especially want to hear about anything that could:

- send a person's details anywhere other than the providers they write to;
- put any profile value into the request to the AI model;
- write a password or API key to disk, a log or the terminal;
- send a mail or submit a form without the person's confirmation;
- fill in a form on a page outside the provider's trusted domains;
- let a crafted `providers.json` (for example through `update-data`) make the
  tool do any of the above.

A wrong address or an outdated form in the provider list is not a security
problem: please open an issue or a pull request for that (see
[CONTRIBUTING.md](CONTRIBUTING.md)).
