---
name: decision-log
description: >-
  Keep a short trail of decisions and evidence so that a person can review work later. Use for long, unattended or shared work, and whenever somebody will ask "why did you do it this way?".
metadata:
  category: Foundations
  foundation: true
---

# Decision log

Log what shaped the result: a choice between ways, an assumption, a piece finished and how it was checked, something dropped and why. Not every action.

**In a project** use the team tool, action `log`: one or two sentences with the decision and the reason. Everyone on the project and the person can read it.

**Anywhere else** keep `decisions.md` next to the work, and add rows at the bottom:

```
| When | Decision | Why | Evidence | Outcome |
| --- | --- | --- | --- | --- |
| 2026-05-04 09:20 | Counted returns in the month they arrived, not the month of sale | Finance does it this way, see policy.md section 3 | policy.md, returns.csv | open: ask Finance about March |
```

Rules

- Write it when you decide, in the words you would use to a colleague.
- Evidence is a place: a file, a line, a link, a command. Not a description.
- Never rewrite history. A wrong decision gets a new row that says so.
- At the end, read the log against what you really did. Add what is missing, then point to the rows the person should look at first.
