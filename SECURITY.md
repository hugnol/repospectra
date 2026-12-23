# Security Policy

## Supported versions

Security fixes are applied to `main` and the latest release on the `0.2.x`
line.

| Version   | Supported          |
| --------- | ------------------ |
| `0.2.x`   | :white_check_mark: |
| `< 0.2.0` | :x:                |

## Reporting a vulnerability

Please report security issues privately through GitHub's private vulnerability
reporting. Use the **Security** tab of the repository and choose **Report a
vulnerability**, or open the direct form:

<https://github.com/hugnol/repospectra/security/advisories/new>

Do **not** open public issues, discussions, or pull requests for suspected
vulnerabilities. Do not disclose the issue publicly until it has been reviewed
and a fix or mitigation has been coordinated.

### What to include

- Affected version or commit (for example `repospectra --version`) and
  installation method.
- A minimal reproduction: fixture structure or commands needed to trigger the
  issue, and the observed vs. expected behavior.
- Impact assessment: what could be exposed, modified, or bypassed, and under
  what conditions.
- Affected command and ecosystem/detector (for example `scan`, `init`,
  `validate`, Node, Java/Kotlin Spring, Python, Go, Rust, Helm, or docs).
- Sanitized output or logs demonstrating the issue.

## Scope and security notes

- **Offline and non-executing:** `repospectra` statically scans repository
  files. It does not execute scanned repository code, package managers, build
  tools, or scripts, and does not access the network.
- **Deny-list:** secret-bearing files (such as `.env*` other than
  `.env.example`/`.env.schema`, credentials/secrets, keys, and certificates) are
  deny-listed and are never read by the scanner. A bug that causes a deny-listed
  file to be read or included is in scope.
- **Best-effort redaction:** redaction of detected secret-like values in
  configuration and documentation is deterministic best-effort. It reduces
  accidental leakage of known patterns but is not a guarantee against novel,
  obfuscated, or unusual formats. Review generated manifests before sharing
  them.
- **Leak audit:** `repospectra validate <file> --audit` reuses the redactor's
  token patterns to report suspected leaks as JSON paths and rule IDs only
  (never values), exiting `1` on findings. It is signature-based best effort —
  no entropy heuristics, no free-text interpretation — and does not replace
  manual review.
- **Protect your data:** never attach real `.env` files, credentials, secrets,
  private keys, tokens, or unscoped proprietary manifests to a report. Scan and
  share only repositories you are authorized to share, and sanitize manifests,
  outputs, and logs before attaching them.
- **No email contact:** vulnerability reports are accepted only through GitHub
  private vulnerability reporting; no email security contact is provided.
