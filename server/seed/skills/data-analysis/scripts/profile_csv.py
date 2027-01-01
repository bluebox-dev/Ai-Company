#!/usr/bin/env python3
"""Profile a CSV file with the standard library only.

Usage: python3 profile_csv.py FILE [--delimiter ,] [--encoding utf-8-sig]
Prints rows, duplicate rows and, per column: type, missing, distinct, range or most common values.
"""
import argparse
import csv
import sys
from collections import Counter
from datetime import datetime

MISSING = {"", "na", "n/a", "null", "none", "nan", "-"}
DATES = ("%Y-%m-%d", "%Y-%m-%dT%H:%M:%S", "%Y-%m-%d %H:%M:%S", "%d/%m/%Y", "%m/%d/%Y")


def as_number(text):
    try:
        return float(text.replace(",", "")) if text.count(",") != 1 or len(text.split(",")[1]) == 3 else None
    except ValueError:
        return None


def is_date(text):
    for fmt in DATES:
        try:
            datetime.strptime(text[:19], fmt)
            return True
        except ValueError:
            pass
    return False


def main():
    p = argparse.ArgumentParser(description="Profile a CSV file.")
    p.add_argument("file")
    p.add_argument("--delimiter")
    p.add_argument("--encoding", default="utf-8-sig")
    a = p.parse_args()
    with open(a.file, newline="", encoding=a.encoding, errors="replace") as f:
        sample = f.read(65536)
        f.seek(0)
        try:
            delimiter = a.delimiter or csv.Sniffer().sniff(sample, ",;\t|").delimiter
        except csv.Error:
            delimiter = ","
        rows = csv.reader(f, delimiter=delimiter)
        header = next(rows, None)
        if not header:
            sys.exit("The file is empty.")
        columns = [{"missing": 0, "numbers": [], "dates": 0, "values": Counter(), "filled": 0} for _ in header]
        seen, duplicates, total, ragged = set(), 0, 0, 0
        for row in rows:
            total += 1
            ragged += len(row) != len(header)
            key = hash(tuple(row))
            duplicates += key in seen
            seen.add(key)
            for c, value in zip(columns, row + [""] * (len(header) - len(row))):
                value = value.strip()
                if value.lower() in MISSING:
                    c["missing"] += 1
                    continue
                c["filled"] += 1
                if len(c["values"]) < 100_000 or value in c["values"]:
                    c["values"][value] += 1
                number = as_number(value)
                if number is not None:
                    c["numbers"].append(number)
                elif is_date(value):
                    c["dates"] += 1
    print(f"{total} rows, {len(header)} columns, delimiter {delimiter!r}, {duplicates} duplicate rows, {ragged} rows with a wrong number of fields\n")
    for name, c in zip(header, columns):
        filled = c["filled"] or 1
        share = len(c["numbers"]) / filled
        kind = "number" if share > 0.95 else "date" if c["dates"] / filled > 0.95 else "mixed number/text" if share > 0.2 else "text"
        line = f"{name or '(no name)'}: {kind}, missing {c['missing']} ({c['missing'] / max(total, 1):.1%}), distinct {len(c['values'])}"
        if kind == "number":
            n = sorted(c["numbers"])
            line += f", min {n[0]:g}, median {n[len(n) // 2]:g}, mean {sum(n) / len(n):g}, max {n[-1]:g}"
        elif c["values"]:
            line += ", most common " + ", ".join(f"{v[:30]!r} x{k}" for v, k in c["values"].most_common(3))
        print(line)


if __name__ == "__main__":
    main()
