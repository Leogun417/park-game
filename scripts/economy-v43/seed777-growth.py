#!/usr/bin/env python3
"""复跑留出种子 777 的 150 天成长曲线，输出可复核的首周/中位日 CSV。

用法：python3 scripts/economy-v43/seed777-growth.py [--output docs/economy-v43/seed777-growth.csv]
只跑积极组（growth 模式的 10 人），原系数与候选各一次。
"""
import argparse
import csv
import statistics
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import simulate  # noqa: E402

MILESTONES = [
    ('m02', '海鸥'), ('3', '第3名额'), ('m17', '海豚'), ('4', '第4名额'),
    ('m04', 'Model 3'), ('m07', '极氪001'), ('m13', '奥迪A6L'), ('m26', '奔驰大G'), ('m15', '幻影')
]


def run(candidate):
    simulate.configure(candidate)
    _, _, result = simulate.trial((777, 150, 'growth'))
    goals = result[simulate.V43]['goals']
    rows = []
    for key, name in MILESTONES:
        values = goals.get('H' + key, [])
        reached = [v for v in values if v <= 150]
        rows.append({
            'rule': 'v4.3-candidate' if candidate else 'v4.3-original',
            'activity': '积极',
            'milestone': name,
            'first_week_count': sum(1 for v in values if v <= 7),
            'players': len(values),
            'reached_count': len(reached),
            'median_day': f'{statistics.median(reached):.2f}' if reached else ''
        })
    return rows


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--output', default='docs/economy-v43/seed777-growth.csv')
    args = parser.parse_args()
    rows = run(False) + run(True)
    output = Path(args.output)
    output.parent.mkdir(parents=True, exist_ok=True)
    with output.open('w', encoding='utf-8-sig', newline='') as fh:
        writer = csv.DictWriter(fh, fieldnames=list(rows[0]), lineterminator='\n')
        writer.writeheader()
        writer.writerows(rows)
    print(f'wrote {output} ({len(rows)} rows)')


if __name__ == '__main__':
    main()
