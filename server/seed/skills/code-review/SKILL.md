---
name: code-review
description: >-
  Review a diff or pull request for correctness, security and maintainability. Use before merging code or when asked whether a change is safe.
metadata:
  category: Tech & Engineering
---

# Code review

1. Read the description and the tests first: what should change, and what must not.
2. Read the whole diff once, then the code around it. Follow changed functions to their callers.
3. Check in this order:
   - **Correctness:** edge values, empty and huge input, errors, concurrency, time zones, retries, partial failure.
   - **Security:** untrusted input reaching SQL, shell, HTML, paths or URLs; missing authorisation; secrets in code or logs.
   - **Data:** migrations that lock or lose data, backwards compatibility, rollback.
   - **Tests:** would they fail if the change were wrong? Run them if you can.
   - **Maintainability:** names, duplication, dead code, surprising behaviour.
4. Prove a suspected bug: give the input and the wrong result. If you cannot, ask it as a question.

Report findings ordered by severity, each with `file:line`, the failure in one or two sentences, and a fix. Separate "must fix" from "consider". If nothing is wrong, say what you checked and stop. Do not pad a review with style remarks a formatter would catch.
