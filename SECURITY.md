# Security Policy

## Supported Versions

`agent-wisdom` is published to npm from a single maintained release line. Security fixes land on the latest published release; please upgrade to it before reporting, in case the issue is already fixed.

| Version                  | Supported          |
| ------------------------ | ------------------ |
| Latest published release | :white_check_mark: |
| Any earlier release      | :x:                |

## Reporting a Vulnerability

**Please do not report security vulnerabilities through public GitHub issues, discussions, or pull requests.** Disclosing a vulnerability in the open puts other users at risk before a fix is available.

Instead, report it privately through GitHub's security advisory flow:

- Open the repository's
  [**Security** tab → **Report a vulnerability**](https://github.com/jeanibarz/agent-wisdom/security/advisories/new),
  which starts a private advisory visible only to you and the maintainer.

Please include enough detail to reproduce the issue — affected version, a description of the problem, and steps or a proof of concept if you have one.

## What is in scope

`agent-wisdom` reads a local directory of files and prints text. It runs no server and makes no network call. Its one write path, `wisdom apply`, writes a value or technique entry with an approval record, never the core layer, and runs `git` (without a shell) when the store is a git repository. Reports we are most interested in include:

- a crafted entry, path or symlink that makes `wisdom` read or write outside the store directory, write into `core/`, execute something, or crash in a way that blocks an agent's work;
- a way to change an entry through `wisdom apply` without a valid approval record, or without its line in `approvals.jsonl`;
- a way to change `core/` that the pinned core fingerprint (`WISDOM_CORE_FINGERPRINT`) does not detect;
- a problem in the published package's contents or release workflow;
- a vulnerability in the `yaml` dependency that is reachable through an entry file.

Entry text is data: it is printed to an agent's context and never interpreted by the tool. A malicious entry in a store you control is out of scope, but note that an agent will read what `wisdom lookup` returns, so keep the store as trusted as the instructions you give your agents. The approval record is checked for shape, not for truth: whoever can run `wisdom apply` can write an approval, so keep the review that produces approvals outside the agents being reviewed, and pin the core fingerprint where those agents cannot change it.

## What to Expect

This is a small, single-maintainer open-source project, so responses are best-effort rather than bound by a formal SLA:

- We aim to acknowledge a report within about a week.
- If the report is accepted, we will work with you on a fix and coordinate a release; if it is declined, we will explain why.
- Please give us a reasonable chance to release a fix before any public disclosure.

Thank you for helping keep `agent-wisdom` and its users safe.
