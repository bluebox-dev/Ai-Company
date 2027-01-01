---
name: reconciliation
description: >-
  Match two sets of transactions, such as bank statement against ledger or invoices against payments, and list what does not match. Use for bank, account, supplier or intercompany reconciliations.
metadata:
  category: Finance
  since: 3
---

# Reconciliation

1. **Get both sides** as CSV files for the same period and account. Write down the opening and closing balance of each side.
2. **Match** with the bundled script, which needs only Python 3:
   `python3 <base directory>/scripts/reconcile.py bank.csv ledger.csv --days 3`
   It matches on amount, then on the nearest date within the window and on similar references, and writes `matched.csv`, `only_in_a.csv` and `only_in_b.csv`. Use `--a-date`, `--a-amount`, `--a-ref` (and the same with `b`) when the column names differ, The decimal mark is guessed from each amount; give `--decimal ,` when a figure such as 1.200 means one thousand two hundred.
3. **Explain** each unmatched item: timing (in transit, cheque not cashed), missing entry, duplicate, wrong amount, or unknown. Group the items by reason.
4. **Prove** the reconciliation: opening balance + movements = closing balance on each side, and the difference between the sides equals the sum of the explained items. If it does not, you are not finished.
5. **Propose** corrections as a list for a person to post. Never post, pay or delete anything yourself.

## Report
The two closing balances, the difference, the explained items by reason with totals, and what is left unexplained. Items older than 30 days come first.
