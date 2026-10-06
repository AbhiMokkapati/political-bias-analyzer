"""Evaluate the political-relevance filter against a hand-labelled CSV.

Usage (from the repo root):
    python analyzer/tools/evaluate_relevance.py analyzer/eval/labeling_sample.csv [--show-errors]

Reads `your_label` when filled in, otherwise `claude_label`. Ground truth is
"political" for left/center/right/unclear and "not political" for not_political.
Recall matters more than precision here: dropping a political article loses data,
keeping a non-political one only costs a little compute.
"""
import csv
import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(__file__), '..'))
from relevance import assess_relevance  # noqa: E402


def main():
    path = sys.argv[1]
    show_errors = '--show-errors' in sys.argv
    rows = list(csv.DictReader(open(path, encoding='utf-8-sig', newline='')))
    tp = fp = tn = fn = 0
    errors = []
    for r in rows:
        label = (r.get('your_label') or '').strip() or r['claude_label']
        truth = label != 'not_political'
        result = assess_relevance(r['title'], r['snippet'])
        pred = result['political']
        if truth and pred: tp += 1
        elif truth and not pred: fn += 1; errors.append(('MISSED political', r, label, result))
        elif not truth and pred: fp += 1; errors.append(('KEPT non-political', r, label, result))
        else: tn += 1
    n = len(rows)
    recall = tp / (tp + fn) if tp + fn else float('nan')
    precision = tp / (tp + fp) if tp + fp else float('nan')
    print(f'n={n}  political={tp + fn}  not_political={tn + fp}')
    print(f'kept political (recall): {tp}/{tp + fn} = {recall:.0%}   dropped non-political: {tn}/{tn + fp} = {tn / (tn + fp):.0%}   precision of "political": {precision:.0%}')
    print(f'confusion: TP={tp} FN={fn} FP={fp} TN={tn}')
    if show_errors:
        for kind, r, label, result in errors:
            print(f"\n{kind} | label={label} score={result['score']} terms={result['terms']}\n  [{r['row']}] {r['source']}: {r['title'][:110]}")


if __name__ == '__main__':
    main()
