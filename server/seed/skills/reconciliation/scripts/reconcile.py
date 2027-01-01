#!/usr/bin/env python3
"""Match two CSV files of transactions with the standard library only.

Usage: python3 reconcile.py A.csv B.csv [--days 3] [--a-date COL --a-amount COL --a-ref COL] [--b-... same]
                            [--decimal ,] [--a-decimal ,] [--out DIR]
Each row of A is matched to at most one row of B with the same amount (to the cent), the nearest date within
--days, and the most similar reference. Writes matched.csv, only_in_a.csv and only_in_b.csv, and prints totals.
Amounts may carry thousands separators, a currency sign, or a minus in brackets: (1,200.00).
"""
import argparse
import csv
import os
import re
import sys
from datetime import datetime
from decimal import Decimal, InvalidOperation
from difflib import SequenceMatcher

DATES = ("%Y-%m-%d", "%Y-%m-%d %H:%M:%S", "%Y-%m-%dT%H:%M:%S", "%d/%m/%Y", "%d-%m-%Y", "%d.%m.%Y", "%m/%d/%Y", "%Y/%m/%d")
GUESS = {"date": ("date", "posted", "booking", "transaction date", "value date", "วันที่"),
         "amount": ("amount", "value", "total", "sum", "จำนวนเงิน", "ยอด"),
         "ref": ("reference", "ref", "description", "memo", "details", "narrative", "รายการ")}


def parse_date(text):
    text = text.strip()
    for fmt in DATES:
        try:
            return datetime.strptime(text[:19], fmt).date()
        except ValueError:
            pass
    return None


def parse_amount(text, decimal):
    t = text.strip()
    negative = t.startswith("(") and t.endswith(")") or t.endswith("-") or t.startswith("-")
    if not decimal:  # the last separator followed by one or two digits at the end is the decimal mark
        m = re.search(r"([.,])\d{1,2}\)?-?$", t)
        decimal = m.group(1) if m else "."
    t = re.sub(r"[^0-9" + re.escape(decimal) + "]", "", t)
    if decimal != ".":
        t = t.replace(decimal, ".")
    try:
        value = Decimal(t)
    except InvalidOperation:
        return None
    return (-value if negative else value).quantize(Decimal("0.01"))


def column(headers, wanted, kind, side):
    if wanted:
        if wanted not in headers:
            sys.exit(f"{side}: no column named {wanted!r}. Columns: {', '.join(headers)}")
        return wanted
    for h in headers:
        if h.strip().lower() in GUESS[kind]:
            return h
    for h in headers:
        if any(g in h.strip().lower() for g in GUESS[kind]):
            return h
    if kind == "ref":
        return None
    sys.exit(f"{side}: cannot tell which column is the {kind}. Name it with --{side.lower()}-{kind}. Columns: {', '.join(headers)}")


def load(path, side, args):
    with open(path, newline="", encoding="utf-8-sig") as f:
        sample = f.read(4096)
        f.seek(0)
        try:
            dialect = csv.Sniffer().sniff(sample, delimiters=",;\t|")
        except csv.Error:
            dialect = csv.excel
        reader = csv.DictReader(f, dialect=dialect)
        headers = reader.fieldnames or []
        d = column(headers, getattr(args, f"{side.lower()}_date"), "date", side)
        a = column(headers, getattr(args, f"{side.lower()}_amount"), "amount", side)
        r = column(headers, getattr(args, f"{side.lower()}_ref"), "ref", side)
        rows, bad = [], 0
        for n, row in enumerate(reader, start=2):
            date, amount = parse_date(row.get(d) or ""), parse_amount(row.get(a) or "", getattr(args, f"{side.lower()}_decimal") or args.decimal)
            if date is None or amount is None:
                bad += 1
                continue
            rows.append({"line": n, "date": date, "amount": amount, "ref": (row.get(r) or "").strip() if r else "", "row": row})
        if bad:
            print(f"{side}: skipped {bad} row(s) without a readable date or amount; check them by hand.")
        return rows, headers


def similarity(x, y):
    x, y = x.lower(), y.lower()
    return SequenceMatcher(None, x, y).ratio() if x and y else 0.0


def write(path, rows, headers):
    with open(path, "w", newline="", encoding="utf-8") as f:
        w = csv.writer(f)
        w.writerow(["line"] + headers)
        for r in rows:
            w.writerow([r["line"]] + [r["row"].get(h, "") for h in headers])


def main():
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("a")
    p.add_argument("b")
    p.add_argument("--days", type=int, default=3, help="largest difference in days between matched rows")
    for side in ("a", "b"):
        for kind in ("date", "amount", "ref"):
            p.add_argument(f"--{side}-{kind}")
        p.add_argument(f"--{side}-decimal", choices=[".", ","])
    p.add_argument("--decimal", choices=[".", ","], help="decimal mark of both files; guessed per value if left out")
    p.add_argument("--out", default=".")
    args = p.parse_args()

    a_rows, a_headers = load(args.a, "A", args)
    b_rows, b_headers = load(args.b, "B", args)
    free = {}
    for i, r in enumerate(b_rows):
        free.setdefault(r["amount"], []).append(i)
    # Every possible pair, best first: the smallest gap in days, then the most similar reference.
    pairs = []
    for ai, r in enumerate(a_rows):
        for bi in free.get(r["amount"], []):
            gap = abs((b_rows[bi]["date"] - r["date"]).days)
            if gap <= args.days:
                pairs.append((gap, -similarity(r["ref"], b_rows[bi]["ref"]), ai, bi))
    pairs.sort()
    used, used_a, matched = set(), set(), []
    for gap, _, ai, bi in pairs:
        if ai in used_a or bi in used:
            continue
        used_a.add(ai)
        used.add(bi)
        matched.append((a_rows[ai], b_rows[bi], gap))
    matched.sort(key=lambda m: (m[0]["date"], m[0]["line"]))
    only_a = [r for i, r in enumerate(a_rows) if i not in used_a]
    only_b = [r for i, r in enumerate(b_rows) if i not in used]

    os.makedirs(args.out, exist_ok=True)
    with open(os.path.join(args.out, "matched.csv"), "w", newline="", encoding="utf-8") as f:
        w = csv.writer(f)
        w.writerow(["a_line", "b_line", "a_date", "b_date", "days_apart", "amount", "a_ref", "b_ref"])
        for x, y, gap in matched:
            w.writerow([x["line"], y["line"], x["date"], y["date"], gap, x["amount"], x["ref"], y["ref"]])
    write(os.path.join(args.out, "only_in_a.csv"), only_a, a_headers)
    write(os.path.join(args.out, "only_in_b.csv"), only_b, b_headers)

    total = lambda rows: sum((r["amount"] for r in rows), Decimal("0.00"))
    print(f"A: {len(a_rows)} rows, total {total(a_rows)}")
    print(f"B: {len(b_rows)} rows, total {total(b_rows)}")
    print(f"Matched: {len(matched)} pairs, total {total([x for x, _, _ in matched])}")
    print(f"Only in A: {len(only_a)} rows, total {total(only_a)}")
    print(f"Only in B: {len(only_b)} rows, total {total(only_b)}")
    print(f"Difference A - B: {total(a_rows) - total(b_rows)} = only in A - only in B: {total(only_a) - total(only_b)}")


if __name__ == "__main__":
    main()
