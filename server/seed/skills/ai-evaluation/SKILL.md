---
name: ai-evaluation
description: >-
  Design prompts, agents and evaluations for AI features and measure them. Use when building or judging anything that uses a language model.
metadata:
  category: Tech & Engineering
---

# AI evaluation

1. Define the task with ten real inputs and the output an expert would accept for each. If experts disagree, settle that first.
2. Build the simplest version: a clear prompt with the role, the input, the rules, the output format and one or two examples. Add retrieval, tools or more agents only when a measured failure calls for it.
3. Make a test set of 30 to 100 cases: common, rare, adversarial, empty, other languages. Keep some hidden from the person tuning the prompt.
4. Score with code where possible (exact match, schema, citation present). Use a model as judge only with a written rubric, and check it against human scores on a sample.
5. Change one thing at a time. Record version, score, cost and latency.

| Version | Change | Pass rate (n) | Worst failure | Cost per case | p95 latency |
|---|---|---|---|---|---|

6. Before release: prompt injection through documents and tool results, personal data, what happens when the model is down, and how a person can correct it.

Report pass rates with the number of cases. Three good examples are a demo, not an evaluation.
