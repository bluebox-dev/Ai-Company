---
name: release-runbook
description: >-
  Write a deployment checklist, rollback plan or incident runbook. Use when preparing a release or documenting how to operate a service.
metadata:
  category: Tech & Engineering
---

# Release and runbook

## Before a release
- What changes for users, and who has been told
- Migrations: order, duration, locking, and whether old code runs against the new schema
- Configuration and secrets in place in every environment
- Monitoring that will show trouble, with its normal values
- Rollback: exact commands, how long it takes, and what cannot be undone

Release in steps (one host, a few users, everyone) with a check and a stop rule between steps.

## Runbook entry
```
# Symptom (what the alert or user says)
Impact:
First checks (commands, expected output):
Likely causes, most common first -> fix for each:
Escalate to: ... when: ...
Last tested on:
```
Write commands that can be pasted, with placeholders in CAPITALS. Mark every command that changes or deletes something. A runbook nobody has tried is a draft: say so.
