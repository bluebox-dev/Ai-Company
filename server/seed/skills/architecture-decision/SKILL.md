---
name: architecture-decision
description: >-
  Compare technical options and record the choice as an architecture decision record (ADR). Use for questions such as which technology, pattern or boundary to choose.
metadata:
  category: Tech & Engineering
---

# Architecture decision

1. Write the problem without naming a solution. List the forces: load, data, team skills, cost, deadlines, rules, what exists today.
2. Put numbers on the requirements that decide: requests per second, data size, latency, availability, retention. Mark estimates as estimates.
3. Compare two or three real options, including "change nothing". For each: how it meets the forces, what it costs to run, how it fails, how hard it is to leave.
4. Recommend one. Say what would have to be true for another option to win.
5. Name the riskiest assumption and the cheapest experiment that tests it.

Save as `adr-NNN-short-title.md`:

```
# NNN. Title
Status: proposed | accepted | superseded by NNN     Date:
## Context
## Options considered
## Decision
## Consequences (good, bad, follow-up work)
## How we will know it was wrong
```
Keep it to two pages. Diagrams in Mermaid, with a sentence under each that says what to notice.
