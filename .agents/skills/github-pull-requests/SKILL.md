---
name: github-pull-requests
description: Format for writing GitHub pull requests in this repository. Use when creating or updating a PR title or body. Covers the title prefix convention and the terse body structure.
---

# GitHub Pull Requests

## Title

- Prefix is exactly one of `Feature`, `Bugfix`, or `Chore`, followed by a
  colon and a space.
- Summary is lowercase, imperative, and no longer than one line — what the
  PR does, not how.

Examples:

```
Feature: session-level skill activation
Bugfix: keep loading flag alive across queued turns
Chore: bump ink to 8.2
```

## Body

Short and terse. One paragraph describing what was introduced — no
checklists, no screenshots, no restating the title.

Optionally, if the change has implications for other features, add one
`Why` line explaining the impact.
