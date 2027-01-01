---
name: automation-design
description: >-
  Design a safe automation for a repeated task: trigger, steps, errors, approvals. Use when someone wants to automate an internal process.
metadata:
  category: Async Culture & Ops
---

# Automation design

1. Write the process as it happens today, step by step, with volume, time per case and exceptions. Watch a real case if you can.
2. Ask whether the process is needed at all. Removing a step beats automating it.
3. Split the steps: rules a machine can follow, judgement for a person, and steps that cannot be undone.
4. Design:
   - **Trigger** and how duplicates are ignored (running twice must do no harm)
   - **Steps** with input, output and owner
   - **Approval** before anything is sent, paid, deleted or published
   - **Failure:** retries, where failed cases go, who hears about it
   - **Access:** the least rights it can work with; secrets in a vault, never in the script
   - **Record:** what is logged, and for how long
5. Start beside the manual process and compare results for a week before switching.

Estimate the benefit honestly: time saved per month minus upkeep. Deliver the design, a test list and a way to switch it off.
