# Security

## Reporting a problem
Please do not open a public issue for a security problem. Use **Security > Report a vulnerability** on the [repository page](https://github.com/kepak1/intelligent-label-printing/security/advisories/new) instead: only the maintainer can see it. Please do not attach real shipping labels, they contain personal data.

Fixes are made for the latest version only.

## Checking a download
The installers are not signed with a paid certificate, so the system may show a warning. Each release has a `SHA256SUMS` file, and the files carry a GitHub attestation which proves that they were built from this repository:

```bash
gh attestation verify LabelPrintingHelper-macOS.pkg --repo kepak1/intelligent-label-printing
```
