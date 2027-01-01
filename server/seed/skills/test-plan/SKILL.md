---
name: test-plan
description: >-
  Design test cases and a risk-based test plan for a feature or release. Use when asked how to test something or to write test cases.
metadata:
  category: Tech & Engineering
---

# Test plan

1. List what the feature must do, must never do, and depends on. Ask for anything that cannot be tested as written.
2. Rank risks by damage times likelihood. Testing effort follows that ranking.
3. Derive cases for each rule: typical value, both sides of every boundary, empty, very large, wrong type, wrong order, twice at once, interrupted half way, no permission.
4. Choose the lowest level that can catch each failure: unit, then integration, then end to end. Keep end to end for the few journeys that must never break.
5. Say how each case knows it passed. "Works" is not an expected result.

| ID | Risk | Given | When | Then | Level |
|---|---|---|---|---|---|

End with: what is not covered and why, test data needed, environments, and the rule for "good enough to ship". When you run tests, report the command and its real output, including failures.
