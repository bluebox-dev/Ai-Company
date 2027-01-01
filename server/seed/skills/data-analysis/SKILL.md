---
name: data-analysis
description: >-
  Profile, clean and analyse CSV or tabular data and report the result with its limits. Use when given a data file or asked what the numbers say.
metadata:
  category: Product & Design
---

# Data analysis

1. Restate the question and the decision behind it. Name the metric exactly: numerator, denominator, time window, exclusions.
2. Profile before analysing. For CSV files run the bundled script, which needs only Python 3:
   `python3 <base directory>/scripts/profile_csv.py data.csv`
   It prints rows, types, missing values, distinct counts, ranges and duplicate rows.
3. List data problems and what you did about each one. Never drop rows silently: report how many and why.
4. Do the arithmetic with code and keep the script next to the result, so that anyone can run it again.
5. Check the result another way: totals against a known figure, a small sample by hand, the same cut on another period.
6. Look for the ordinary explanations first: seasonality, a tracking change, a shift in mix, too few cases.

## Report
Answer first, in one sentence with the number and its period. Then one table or chart per point, then limits. Separate "the data shows" from "this may be because". Correlation is not a cause; say which test would settle it.
