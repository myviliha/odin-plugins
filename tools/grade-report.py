#!/usr/bin/env python3
"""The shares of one or more grade-links.mjs results: python3 tools/grade-report.py <name>=<result.json> ..."""
import json
import sys

ORDER = ["certain", "inferred", "guessed", "external", "value", "local", "unknown"]

for arg in sys.argv[1:]:
    name, path = arg.split("=", 1)
    table = json.loads(open(path).readline())
    total = sum(r["sites"] for r in table.values())
    calls = f"{name}: {total} places"
    print(calls)
    for k in ORDER:
        r = table.get(k)
        if not r:
            continue
        share = 100 * r["sites"] / total
        if r["right"] + r["wrong"]:
            graded = r["right"] + r["wrong"]
            print(f"  {k:9} {r['sites']:7} ({share:5.1f}%)  right {100 * r['right'] / graded:6.2f}% of {graded}, ungraded {r['ungraded']}")
        else:
            graded = r["in_repo"] + r["outside"]
            missed = f"{100 * r['in_repo'] / graded:5.1f}% of {graded} graded have a definition here" if graded else ""
            print(f"  {k:9} {r['sites']:7} ({share:5.1f}%)  {missed}, ungraded {r['ungraded']}")
