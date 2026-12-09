# Security policy

## What counts as a security issue here

- A pack that classes a dangerous tool (one that deletes, grants access, sends or pays) as `read` or `write`.
- A compiler that emits rules looser than the pack's profile.
- A CLI bug that writes rules other than those shown in the diff, or leaks secrets from your config files.

## Reporting

Please do not open a public issue. Report privately through GitHub's **Report a vulnerability** button on the Security tab of this repository. We aim to reply within 3 working days and to fix confirmed misclassifications within 7 days.

## Supported versions

Only the latest release receives fixes. Packs are versioned with the repository.
