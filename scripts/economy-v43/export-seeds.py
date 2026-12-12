"""Export the per-seed balance and milestone tables from the simulator's JSON files."""
import csv
import json
from pathlib import Path
from statistics import median
from sys import argv

from simulate import OLD, PATH, PROFILES, V42, V43


def rows(root, samples, mode):
    results = []
    for coeff in ('original', 'candidate'):
        file = root / coeff / samples / (mode + '.json')
        raw = json.loads(file.read_text(encoding='utf-8'))
        results.append({777: raw} if mode == 'seed777' else raw['seeds'])
    original, candidate = results
    for seed, versions in original.items():
        assert versions[OLD] == candidate[seed][OLD] and versions[V42] == candidate[seed][V42]
        yield seed, OLD, versions[OLD]
        yield seed, V42, versions[V42]
        yield seed, 'v4.3-original', versions[V43]
        yield seed, 'v4.3-candidate', candidate[seed][V43]


def balance(root, writer):
    averages = ['adv', 'allAdv', 'advS', 'advB', 'advA'] + [
        group + style for group in PROFILES for style in ('', 'S', 'B', 'A', 'M', 'eq')
    ]
    writer.writerow(['sample', 'mode', 'seed', 'rules', *averages])
    for sample, modes in [('main', ('fixed', 'bare', 'rotate', 'stock', 'seed777')),
                          ('independent', ('fixed', 'bare'))]:
        for mode in modes:
            for seed, version, value in rows(root, sample, mode):
                writer.writerow([sample, mode, seed, version,
                                 *(round(value['avg'][key], 6) if key in value['avg'] else ''
                                   for key in averages)])


def growth(root, writer):
    writer.writerow(['days', 'seed', 'rules', 'activity', 'players', *(
        f'{goal}_{metric}' for goal in PATH for metric in ('first_week', 'reached', 'median_day_of_reached')
    )])
    for days, sample in [(60, 'main'), (150, 'extended')]:
        for seed, version, value in rows(root, sample, 'growth'):
            for group in PROFILES:
                goals = value['goals']
                fields = []
                for goal in PATH:
                    times = [t for t in goals[group + str(goal)] if t is not None]
                    fields.extend([sum(t <= 7 for t in times), len(times),
                                   round(median(times), 6) if times else ''])
                writer.writerow([days, seed, version, group, len(goals[group + str(PATH[0])]), *fields])


if __name__ == '__main__':
    root, destination = map(Path, argv[1:])
    for name, export in [('balance', balance), ('growth', growth)]:
        with (destination / ('seed-' + name + '.csv')).open('w', encoding='utf-8', newline='') as stream:
            export(root, csv.writer(stream, lineterminator='\n'))
