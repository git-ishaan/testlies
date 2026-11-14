# Security policy

## Reporting a vulnerability

Please **do not** open a public issue. Use GitHub's private vulnerability reporting: on the repository, go to **Security → Report a vulnerability**. You'll get a reply within a week.

## Scope

testlies runs your own test suite many times, in temporary copies of your project. It makes no network requests (the GitHub Action also calls the GitHub REST API to post its comment). It reads `.env` files only to redact their values from the fix prompt, and never copies them into the temporary folders.

Especially welcome: any way a run could change the original working tree, git state or node_modules; leave temporary copies behind; or put secrets into a report, card or prompt.

## Supported versions

Security fixes are released for the latest minor version.
