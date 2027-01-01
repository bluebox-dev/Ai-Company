---
name: debugging
description: >-
  Find the root cause of a bug, error message or failing test step by step. Use when something is broken and the reason is not known.
metadata:
  category: Tech & Engineering
---

# Debugging

1. **Reproduce it.** Get the exact error, input, version and time. Reduce it to the smallest case that still fails. No reproduction: add logging where the facts are missing and say so.
2. **Say what you know.** Separate observed facts from guesses.
3. **Bisect.** Halve the search space with each check: which layer, which commit, which input. One change at a time.
4. **Form one hypothesis** that explains every fact, including the odd ones. Predict what you will see if it is right, then test the prediction.
5. **Fix the cause, not the symptom.** A retry, a wider timeout or a null check needs a reason.
6. **Prove it.** The failing case passes, the rest still passes, and a test now guards it.

Report: cause, evidence, fix, and how you verified it. If you ran out of time, report what is ruled out and the next check.
