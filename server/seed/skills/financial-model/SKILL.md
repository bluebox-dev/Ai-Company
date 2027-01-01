---
name: financial-model
description: >-
  Build a clear, checkable financial model or forecast in a spreadsheet: revenue, costs, cash, scenarios. Use for budgets, forecasts, business cases, pricing or investment decisions.
metadata:
  category: Finance
  since: 3
---

# Financial model

## Layout
- **Inputs** on one sheet: every assumption once, with its unit, source and date. Inputs in blue, formulas in black.
- **Calculations** refer only to inputs or earlier rows. No numbers typed inside formulas.
- **Outputs**: income statement, cash flow and the few figures the decision needs.
- One period per column (month or quarter), the same on every sheet. State the currency and whether figures include tax.

## Build
1. Start from what drives the business: volumes × prices, people × cost, not last year + x%.
2. Separate one-off from recurring, and cash from accounting timing (payment terms, deposits, depreciation).
3. Make scenarios with the same model: base, low and high, each with its inputs written down. Show which two or three inputs move the result most.
4. Write the model as an `.xlsx` (the computer's ONLYOFFICE opens it) or as a script that produces it, so the numbers can be rebuilt.

## Check
- Totals tie: balance sheet balances, cash at the end of one period is the start of the next.
- Signs and units are right; a period sum equals the yearly figure.
- Recalculate one output by hand.
- Compare the first periods with actual figures where they exist.

## Report
The answer and its range first, then the main assumptions, the sensitivity, and the risks. Say plainly that a forecast is not a promise. Decisions about money are for the people responsible: you prepare them.
