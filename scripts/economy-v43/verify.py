"""对照编译后的游戏纯计算函数，原系数与候选分别输入，不覆盖游戏默认参数。"""
import json
import math
from pathlib import Path
import subprocess

import simulate as sim

FIELDS = ('inc8h', 'fine8h', 'income', 'rawFine', 'hostFine', 'hostReward', 'bountyFine',
          'reportFine', 'instantReward', 'poolBasis', 'poolCredit', 'failureFine',
          'successRate', 'failureRate', 'driftRate', 'informantFee', 'paidPoolBasis',
          'paidPoolCredit', 'valetFee')


def quote(row):
    style, price, prime, bps, elapsed, light, insured, drift_used = row
    v, model = sim.V43, (style, price)
    inc8h, fine8h, _ = sim.spec(v, model)
    start, full, _ = sim.limits(v, style, prime)
    income = sim.income(v, model, bps, elapsed)
    raw = sim.raw(v, model, elapsed)
    adjusted = sim.insured_fine(raw, fine8h, insured)
    host = sim.capped(v, adjusted, income, elapsed, True, light)
    paid = sim.capped(v, adjusted, income, elapsed, False, light)
    fine = sim.report_fine(v, model, bps, prime, elapsed, light, insured, False)
    rates = sim.rates(v, style, elapsed, start, full, light, drift_used)
    failure = max(720, sim.rounded_ratio(fine, 4)) if rates[1] else 0
    return [inc8h, fine8h, income, raw, host, math.floor(host * .85), paid, fine,
            *sim.v43_rewards(fine, elapsed, start, full), failure, *rates,
            *sim.v43_rewards(paid, elapsed, start, full, 3600), income * 12 // 100]


def verify(runtime_probe=Path(__file__).with_suffix('.cjs')):
    models = [*sim.CARS.values(), *((style, 250000) for style in sim.STYLES)]
    times = list(range(1440))
    observed_configs = []
    for candidate in (False, True):
        sim.configure(candidate)
        config = sim.CONFIG[sim.V43]
        coeff = {style: [config['k_inc'][style], config['k_risk'][style]] for style in sim.STYLES}
        rows = []
        for style, price in models:
            for prime in (False, True):
                start, full, radar = sim.limits(sim.V43, style, prime)
                for bps in ((11500, 14375, 14663) if prime else (10000, 12500, 12750)):
                    for light in (0, 1, 20, 30, 59, 60):
                        for insured in (False, True):
                            first = max(start, 360 if insured else 0)
                            elapsed_minutes = set(range(first, 481, 5))
                            elapsed_minutes.update((first, full - 1, full, radar, 479, 480, 481, 600, 719, 720, 721))
                            for elapsed in sorted(elapsed_minutes):
                                if elapsed >= first:
                                    rows.append([style, price, prime, bps, elapsed, light, insured, bps in (14663, 12750)])
        payload = json.dumps(dict(rows=rows, times=times, coefficients=coeff))
        response = subprocess.run(['node', str(runtime_probe)], text=True, input=payload,
                                  capture_output=True, check=True).stdout
        actual = json.loads(response)
        assert actual['lights'] == [sim.light(sim.V43, t) for t in times], 'daylightMinutes'
        assert len(actual['quotes']) == len(rows)
        for row, outputs in zip(rows, actual['quotes']):
            expected = quote(row)
            assert len(expected) == len(outputs) == len(FIELDS)
            for name, want, got in zip(FIELDS, expected, outputs):
                if isinstance(want, float):
                    assert math.isclose(want, got, abs_tol=1e-12), (name, row, want, got)
                else:
                    assert want == got, (name, row, want, got)
        if all(sim.CARS.get(i) == (style, price) and sim.spec(sim.V43, (style, price))[:2] == (inc, fine)
               for i, style, price, inc, fine in actual['catalog']):
            observed_configs.append('candidate' if candidate else 'original')
        assert len(actual['catalog']) == len(sim.CARS)
        print(('candidate' if candidate else 'original'), len(rows), 'quotes,', len(times), 'daylight minutes')
    assert len(observed_configs) == 1, ('catalog unrecognized', observed_configs)
    print('26 catalog entries match deployed-default mode:', observed_configs[0])


if __name__ == '__main__':
    import sys
    verify(*map(Path, sys.argv[1:]))
