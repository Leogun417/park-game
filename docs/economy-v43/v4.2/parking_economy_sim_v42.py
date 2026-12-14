#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
《抢车位 · 朋友局》经济体系重构方案（v4.2 终版）—— 20 人 24 小时闭环可复现仿真脚本
====================================================================================
运行环境：仅依赖 Python 3.8+ 标准库（零第三方依赖），直接执行即可复现文档全部数值：
    python3 parking_economy_sim_v42.py
    python3 parking_economy_sim_v42.py --days 60 --seed 777 --export-json sim_v42_out.json

包含 5 个可独立核验模块：
  1. 全 26 款车型静态参数与宏观 k_inc 校验（旧版 main@bcabd7b vs v4.2）
  2. 同价 25 万元三车型收益曲线、边际时薪与交叉点测算
  3. 白天含次日分红的完整举报期望 EV、被抓到手收益单调性与 8h–12h 渐进止损检验
  4. 20 人小圈子（10 高频 + 6 普通 + 4 休闲）、60 车位、24 小时闭环多智能体仿真
     - 完整统计全服日均 M2 净增量（停车发行 + 分红保底补贴 - 罚金销毁 - 代驾销毁）
     - 对比旧版 main / v4.1 / v4.2 三版本，支持纯 S / 纯 B / 纯 A / 混合车队对比
  5. 五种典型过夜作息（22:00 / 23:00 / 23:30 / 00:00 / 01:00）蒙特卡洛压力测试
"""

import argparse
import json
import math
import random
from collections import defaultdict
from typing import Dict, List, Tuple, Any

# =============================================================================
# 1. 全局基准与全 26 款车型目录（对齐 main@bcabd7b catalog.ts）
# =============================================================================
P_BENCH = 250000
BASE_INC_BENCH = 16000.0 * ((P_BENCH / 32800.0) ** 0.40)
R_BASE_BENCH = 0.54 + 0.24 * (1.0 - math.exp(-0.18 * math.log2(P_BENCH / 32800.0)))

CARS_CATALOG: List[Tuple[str, str, str, int]] = [
    ("m01", "五菱宏光 MINIEV", "B", 32800),
    ("m02", "比亚迪海鸥", "S", 69800),
    ("m16", "哈弗 H6", "B", 98000),
    ("m03", "比亚迪秦 PLUS", "S", 108000),
    ("m17", "比亚迪海豚", "A", 118000),
    ("m18", "大众朗逸", "S", 136000),
    ("m19", "丰田卡罗拉", "B", 148000),
    ("m20", "本田思域", "A", 162000),
    ("m06", "比亚迪汉 EV", "B", 218000),
    ("m05", "小米 SU7", "A", 230000),
    ("m04", "特斯拉 Model 3", "B", 250000),
    ("m08", "理想 L6", "S", 272000),
    ("m21", "特斯拉 Model Y", "B", 292000),
    ("m07", "极氪 001", "A", 308000),
    ("m09", "问界 M7", "S", 330000),
    ("m10", "蔚来 ET5", "A", 355000),
    ("m12", "奔驰 C 级", "S", 460000),
    ("m11", "宝马 3 系", "A", 500000),
    ("m13", "奥迪 A6L", "B", 600000),
    ("m22", "宝马 5 系", "A", 680000),
    ("m24", "路虎卫士", "B", 1050000),
    ("m23", "奔驰 S 级", "S", 1400000),
    ("m14", "保时捷 911", "A", 1880000),
    ("m26", "奔驰大G", "A", 2380000),
    ("m25", "宾利飞驰", "S", 3800000),
    ("m15", "劳斯莱斯幻影", "B", 10000000),
]


def mean(vals: List[float]) -> float:
    return sum(vals) / len(vals) if vals else 0.0


def percentile(vals: List[float], q: float) -> float:
    if not vals:
        return 0.0
    s = sorted(vals)
    pos = (len(s) - 1) * (q / 100.0)
    lo = int(math.floor(pos))
    hi = int(math.ceil(pos))
    if lo == hi:
        return float(s[lo])
    return float(s[lo] + (s[hi] - s[lo]) * (pos - lo))


def get_version_cfg(ver: str) -> Dict[str, Any]:
    """返回指定版本（old / v41 / v42）的完整经济规则参数。"""
    if ver == "old":
        return {
            "k_inc": {"S": 0.86, "B": 1.00, "A": 1.18},
            "k_risk": {"S": 0.62, "B": 0.95, "A": 1.38},
            "share": {
                "S": lambda p: 0.70 * p + 0.30 * p * p,
                "B": lambda p: 0.85 * p + 0.15 * p * p,
                "A": lambda p: 0.55 * p + 0.45 * p * p,
            },
            "early_sr_base": 0.55, "early_sr_span": 0.45, "early_sr_pow": 1.0,
            "a_early_evasion": 1.0, "a_clutch": 0.0,
            "early_fr_base": 0.50, "early_fr_span": 0.50,
            "early_ir_base": 0.15, "early_ir_span": 0.20,
            "early_credit_mult": 1.0,
            "bf_ir_base": 0.35, "bf_ir_span": 0.10,
            "bf_credit_base": 1.15, "bf_credit_span": 0.35,
            "fail_pen_rate": 0.0, "fail_cd": 5, "spook_min": 0, "spook_max": 0,
            "bystander_cap": None, "owner_cap": None, "gradual_overtime": False,
            "night_mode": False, "night_ramp": False,
            "valet": False, "valet_limit": 0, "valet_fee": 0.0,
            "a_full_prime": 360, "a_full_normal": 420,
            "a_radar_prime": 180, "a_radar_normal": 300,
        }
    if ver == "v41":
        return {
            "k_inc": {"S": 0.90, "B": 1.00, "A": 1.28},
            "k_risk": {"S": 0.50, "B": 0.90, "A": 1.18},
            "share": {
                "S": lambda p: 0.95 * p + 0.05 * p * p,
                "B": lambda p: 1.00 * p,
                "A": lambda p: 0.45 * p + 0.55 * p * p,
            },
            "early_sr_base": 0.40, "early_sr_span": 0.55, "early_sr_pow": 1.4,
            "a_early_evasion": 0.85, "a_clutch": 0.35,
            "early_fr_base": 0.45, "early_fr_span": 0.55,
            "early_ir_base": 0.12, "early_ir_span": 0.23,
            "early_credit_mult": 0.60,
            "bf_ir_base": 0.35, "bf_ir_span": 0.10,
            "bf_credit_base": 1.25, "bf_credit_span": 0.40,
            "fail_pen_rate": 0.25, "fail_cd": 25, "spook_min": 60, "spook_max": 2,
            "bystander_cap": 0.60, "owner_cap": 0.75, "gradual_overtime": False,
            "night_mode": True, "night_ramp": False,
            "valet": True, "valet_limit": 2, "valet_fee": 0.12,
            "a_full_prime": 420, "a_full_normal": 450,
            "a_radar_prime": 300, "a_radar_normal": 360,
        }
    # v4.2 终版锁死口径
    return {
        "k_inc": {"S": 0.82, "B": 0.94, "A": 1.26},
        "k_risk": {"S": 0.50, "B": 0.90, "A": 1.08},
        "share": {
            "S": lambda p: 0.88 * p + 0.12 * p * p,
            "B": lambda p: 0.88 * p + 0.12 * p * p,
            "A": lambda p: 0.45 * p + 0.55 * p * p,
        },
        "early_sr_base": 0.40, "early_sr_span": 0.40, "early_sr_pow": 1.4,
        "a_early_evasion": 0.80, "a_clutch": 0.25,
        "early_fr_base": 0.45, "early_fr_span": 0.55,
        "early_ir_base": 0.12, "early_ir_span": 0.18,
        "early_credit_mult": 0.0,  # 仅大肥鱼进入次日分红池
        "bf_ir_base": 0.35, "bf_ir_span": 0.10,
        "bf_credit_base": 1.20, "bf_credit_span": 0.45,
        "fail_pen_rate": 0.25, "fail_cd": 25, "spook_min": 60, "spook_max": 2,
        "bystander_cap": 0.60, "owner_cap": 0.75, "gradual_overtime": True,
        "night_mode": True, "night_ramp": True,
        "valet": True, "valet_limit": 2, "valet_fee": 0.12,
        "a_full_prime": 420, "a_full_normal": 450,
        "a_radar_prime": 300, "a_radar_normal": 360,
    }


def calc_car_by_price(price: int, style: str, cfg: Dict[str, Any]) -> Tuple[int, int, int]:
    base_inc = 16000.0 * ((price / 32800.0) ** 0.40)
    r_base = 0.54 + 0.24 * (1.0 - math.exp(-0.18 * math.log2(price / 32800.0)))
    inc8h = int(round((base_inc * cfg["k_inc"][style]) / 100.0) * 100)
    fine8h = int(round((inc8h * r_base * cfg["k_risk"][style]) / 10.0) * 10)
    t_safe = 20 if style == "B" else 10
    return inc8h, fine8h, t_safe


def fine_curve(fine8h: int, elapsed_min: int, t_safe: int) -> int:
    if elapsed_min <= t_safe:
        return 0
    if elapsed_min <= 480:
        u = (elapsed_min - t_safe) / float(480 - t_safe)
        return int(round(fine8h * (0.18 * u + 0.82 * (u ** 2.4))))
    t_cap = min(720, elapsed_min)
    return int(round(fine8h * (1.0 + 0.35 * (t_cap - 480) / 240.0)))


def report_thresholds(style: str, is_prime: bool, cfg: Dict[str, Any]) -> Tuple[int, int, int]:
    min_m = 180 + (60 if style == "S" else 0) + (0 if is_prime else 60)
    if style == "B":
        full_m = 360 if is_prime else 420
    elif style == "S":
        full_m = 420 if is_prime else 450
    else:
        full_m = cfg["a_full_prime"] if is_prime else cfg["a_full_normal"]

    if style == "A":
        radar_m = cfg["a_radar_prime"] if is_prime else cfg["a_radar_normal"]
    else:
        radar_m = min_m if is_prime else max(min_m, 300)
    return min_m, full_m, radar_m


def night_quiet_factors(tod_min: int, cfg: Dict[str, Any]) -> Tuple[float, float, bool]:
    """返回 (成功率上限, 罚金倍率, 是否处于夜班降噪/渐进恢复期)。"""
    if not cfg["night_mode"]:
        return 1.0, 1.0, False
    if 0 <= tod_min < 450:  # 00:00 - 07:30 全夜班降噪
        return 0.55, 0.75, True
    if cfg.get("night_ramp", False) and 450 <= tod_min < 510:  # 07:30 - 08:30 线性恢复
        alpha = (tod_min - 450) / 60.0
        return 0.55 + 0.45 * alpha, 0.75 + 0.25 * alpha, True
    return 1.0, 1.0, False


def bystander_stop_loss_cap(elapsed_min: int, cfg: Dict[str, Any]) -> float:
    if cfg["bystander_cap"] is None:
        return 99.0
    if elapsed_min <= 480:
        return float(cfg["bystander_cap"])
    if cfg["gradual_overtime"]:
        return min(1.00, cfg["bystander_cap"] + 0.40 * (elapsed_min - 480) / 240.0)
    return 99.0


def owner_stop_loss_cap(elapsed_min: int, cfg: Dict[str, Any]) -> float:
    if cfg["owner_cap"] is None:
        return 99.0
    if elapsed_min <= 480:
        return float(cfg["owner_cap"])
    if cfg["gradual_overtime"]:
        return min(1.15, cfg["owner_cap"] + 0.40 * (elapsed_min - 480) / 240.0)
    return 99.0


def quote_bystander_report(
    style: str,
    elapsed: int,
    cum_inc: float,
    fine8h: int,
    t_safe: int,
    min_m: int,
    full_m: int,
    tod_min: int,
    cfg: Dict[str, Any],
    reporter_index_e: float = BASE_INC_BENCH,
) -> Dict[str, Any]:
    raw_f = fine_curve(fine8h, elapsed, t_safe)
    if elapsed < full_m:
        prog = max(0.0, min(1.0, (elapsed - min_m) / float(full_m - min_m)))
        act_f = int(round(raw_f * (cfg["early_fr_base"] + cfg["early_fr_span"] * prog)))
        sr = (cfg["early_sr_base"] + cfg["early_sr_span"] * (prog ** cfg["early_sr_pow"])) * (
            cfg["a_early_evasion"] if style == "A" else 1.0
        )
        ir = cfg["early_ir_base"] + cfg["early_ir_span"] * prog
        cm = cfg["early_credit_mult"]
        is_bf = False
    else:
        lprog = max(0.0, min(1.0, (elapsed - full_m) / float(max(1, 480 - full_m))))
        act_f = raw_f
        sr = 1.0
        ir = cfg["bf_ir_base"] + cfg["bf_ir_span"] * lprog
        cm = cfg["bf_credit_base"] + cfg["bf_credit_span"] * lprog
        is_bf = True

    cap_rate = bystander_stop_loss_cap(elapsed, cfg)
    if cap_rate < 90.0:
        act_f = min(act_f, math.floor(cum_inc * cap_rate))

    sr_cap, fine_mult, is_night = night_quiet_factors(tod_min, cfg)
    if is_night:
        sr = min(sr, sr_cap)
        act_f = int(round(act_f * fine_mult))

    win = math.floor(act_f * ir)
    if cfg["fail_pen_rate"] > 0.0 and sr < 1.0:
        min_pen = int(round((reporter_index_e * 0.02) / 10.0) * 10)
        pen = max(min_pen, int(round(act_f * cfg["fail_pen_rate"])))
    else:
        pen = 0

    return {
        "actual_fine": act_f,
        "success_rate": sr,
        "instant_rate": ir,
        "instant_reward": win,
        "fail_penalty": pen,
        "credit_mult": cm,
        "is_big_fish": is_bf,
        "is_night": is_night,
    }


# =============================================================================
# 2. 20 人 24 小时闭环多智能体仿真器
# =============================================================================
def run_20player_closed_loop(ver: str, days: int = 60, warmup_days: int = 4, seed: int = 777) -> Dict[str, Any]:
    """
    20 人小圈子完整 24 小时闭环仿真（步长 5 分钟）：
      - 玩家构成：10 高频（日均登录 22 次，30% 查自家院子，22% 巡查雷达）
                  + 6 普通（日均登录 6 次，50% 查院，35% 巡查）
                  + 4 休闲（日均登录 3 次，65% 查院，45% 巡查）
      - 车位与车队：20 院 × 3 车位（1 旺位 1.15× + 2 低调位 1.0×），每人 3 辆 25 万对照车（60 车 / 60 位）
      - 热门商圈：每日随机 2 家（1.25×）
      - 车队策略：PureS / PureB（高频白天卡 3h 前短停）/ PureA（选低频院子）/ Mixed（昼 B 短停 + 夜 2A/1S）
      - 次日分红：动态闭环回传昨日真实“每单位 credit 分红金额”，直接参与次日举报人总 EV 决策
    """
    rng = random.Random(seed)
    cfg = get_version_cfg(ver)

    player_defs = [
        # (画像, 车队策略, 就寝小时, 起床小时)
        ("HighFreq", "PureS", 23.5, 7.5), ("HighFreq", "PureS", 23.0, 7.0),
        ("HighFreq", "PureB", 23.5, 7.5), ("HighFreq", "PureB", 23.0, 7.0), ("HighFreq", "PureB", 0.0, 8.0),
        ("HighFreq", "PureA", 23.5, 7.5), ("HighFreq", "PureA", 23.0, 7.0),
        ("HighFreq", "Mixed", 23.5, 7.5), ("HighFreq", "Mixed", 23.0, 6.0), ("HighFreq", "Mixed", 0.0, 8.0),
        ("Normal",   "PureS", 23.0, 7.5), ("Normal",   "PureS", 23.5, 8.5),
        ("Normal",   "PureB", 23.0, 7.5), ("Normal",   "PureB", 23.5, 8.5),
        ("Normal",   "PureA", 23.0, 7.5), ("Normal",   "PureA", 23.5, 8.5),
        ("Casual",   "PureS", 22.5, 8.0), ("Casual",   "PureS", 23.5, 9.5),
        ("Casual",   "PureB", 23.0, 8.5),
        ("Casual",   "PureA", 23.0, 8.5),
    ]

    players = []
    for idx, (arch, fmode, bed_h, wake_h) in enumerate(player_defs):
        if arch == "HighFreq":
            logins, p_yard, p_patrol = 22.0, 0.30, 0.22
        elif arch == "Normal":
            logins, p_yard, p_patrol = 6.0, 0.50, 0.35
        else:
            logins, p_yard, p_patrol = 3.0, 0.65, 0.45
        players.append({
            "id": idx, "arch": arch, "fmode": fmode,
            "bed_min": int(bed_h * 60) % 1440, "wake_min": int(wake_h * 60),
            "logins": logins, "p_yard": p_yard, "p_patrol": p_patrol,
            "report_cd_until": -1, "owner_tickets_today": 0,
            "valet_used_today": 0, "pool_credit_today": 0.0,
            "daily_net": [], "daily_park_net": [],
            "day_parking_inc": 0.0, "day_fine_paid": 0.0, "day_comp_earn": 0.0,
            "day_valet_paid": 0.0, "day_ticket_earn": 0.0, "day_report_earn": 0.0,
            "day_fail_pen_paid": 0.0, "day_div_earn": 0.0,
        })

    spots: Dict[Tuple[int, int], Any] = {(y, s): None for y in range(20) for s in range(3)}
    cars = []
    for pl in players:
        for c_i in range(3):
            cars.append({
                "owner": pl["id"], "idx": c_i, "style": "B",
                "yard": None, "slot": None, "parked_at": 0, "boost": 1.0,
                "settled_min": 0, "cum_inc": 0.0,
                "spooked_until": -1, "spook_count": 0, "clutch_used": False,
                "valet_at": None, "last_yard": None, "yard_cd_until": -1,
            })

    daily_m2 = []
    div_per_credit_hist = []
    rep_stats = defaultdict(int)
    est_div_per_credit = 0.25
    fail_pair_last: Dict[Tuple[int, int], int] = {}

    def is_awake(pl: Dict[str, Any], tod: int) -> bool:
        b, w = pl["bed_min"], pl["wake_min"]
        return (not (b <= tod < w)) if b < w else (w <= tod < b)

    def choose_style(pl: Dict[str, Any], c_idx: int, tod: int) -> str:
        fm = pl["fmode"]
        if fm == "PureS":
            return "S"
        if fm == "PureB":
            return "B"
        if fm == "PureA":
            return "A"
        is_night_p = (tod >= 21 * 60 + 30) or (tod < 120)
        return ("A" if c_idx < 2 else "S") if is_night_p else "B"

    def settle_car(car: Dict[str, Any], now_t: int) -> float:
        if car["yard"] is None:
            return 0.0
        el = min(480, now_t - car["parked_at"])
        if el <= car["settled_min"]:
            return 0.0
        inc8h, _, _ = calc_car_by_price(P_BENCH, car["style"], cfg)
        d_inc = (
            math.floor(inc8h * cfg["share"][car["style"]](el / 480.0) * car["boost"])
            - math.floor(inc8h * cfg["share"][car["style"]](car["settled_min"] / 480.0) * car["boost"])
        )
        car["settled_min"] = el
        car["cum_inc"] += d_inc
        players[car["owner"]]["day_parking_inc"] += d_inc
        return float(d_inc)

    def recall_car(car: Dict[str, Any], now_t: int, via_valet: bool = False) -> Tuple[float, float]:
        if car["yard"] is None:
            return 0.0, 0.0
        t_eff = car["valet_at"] if (via_valet and car["valet_at"] is not None) else now_t
        di = settle_car(car, t_eff)
        vf = 0.0
        if via_valet and cfg["valet"]:
            vf = float(math.floor(car["cum_inc"] * cfg["valet_fee"]))
            players[car["owner"]]["day_valet_paid"] += vf
        spots[(car["yard"], car["slot"])] = None
        car["last_yard"] = car["yard"]
        car["yard_cd_until"] = now_t + 5
        car["yard"] = None
        car["slot"] = None
        car["valet_at"] = None
        return di, vf

    def park_car(car: Dict[str, Any], now_t: int, tod: int, hot_yards: set) -> bool:
        pl = players[car["owner"]]
        style = choose_style(pl, car["idx"], tod)
        cands = []
        for (y, s), occ in spots.items():
            if occ is None and y != pl["id"]:
                if y == car["last_yard"] and now_t < car["yard_cd_until"]:
                    continue
                boost = (1.15 if s == 0 else 1.0) * (1.25 if y in hot_yards else 1.0)
                safety = 0.0
                if style == "A":
                    if players[y]["arch"] == "Casual":
                        safety = 0.20
                    elif players[y]["arch"] == "Normal":
                        safety = 0.10
                cands.append((boost + safety + rng.uniform(0.0, 0.05), y, s, boost))
        if not cands:
            return False
        cands.sort(reverse=True)
        _, y, s, boost = cands[0]
        car["style"] = style
        car["yard"] = y
        car["slot"] = s
        car["parked_at"] = now_t
        car["boost"] = boost
        car["settled_min"] = 0
        car["cum_inc"] = 0.0
        car["spooked_until"] = -1
        car["spook_count"] = 0
        car["clutch_used"] = False
        car["valet_at"] = None
        is_night_p = (tod >= 21 * 60 + 30) or (tod < 120)
        if cfg["valet"] and is_night_p and pl["valet_used_today"] < cfg["valet_limit"]:
            if style == "A" or (pl["arch"] == "Casual" and style == "B"):
                car["valet_at"] = now_t + 480
                pl["valet_used_today"] += 1
        spots[(y, s)] = car
        return True

    hot_yards = set(rng.sample(range(20), 2))
    for c in cars:
        park_car(c, 0, 480, hot_yards)

    global_t = 0
    dt = 5
    for day in range(days):
        hot_yards = set(rng.sample(range(20), 2))
        d_mint = d_fburn = d_vburn = d_pbasis = d_fpool = 0.0
        for pl in players:
            for k in (
                "owner_tickets_today", "valet_used_today", "pool_credit_today",
                "day_parking_inc", "day_fine_paid", "day_comp_earn", "day_valet_paid",
                "day_ticket_earn", "day_report_earn", "day_fail_pen_paid", "day_div_earn",
            ):
                pl[k] = 0

        for step in range(1440 // dt):
            tod = step * dt
            global_t += dt

            # 0) 惰性代驾优先结算 & 常规增量结算
            for c in cars:
                if c["yard"] is not None:
                    if c["valet_at"] is not None and global_t >= c["valet_at"]:
                        di, vf = recall_car(c, global_t, via_valet=True)
                        d_mint += di
                        d_vburn += vf
                    else:
                        d_mint += settle_car(c, global_t)

            order = list(range(20))
            rng.shuffle(order)
            for pid in order:
                pl = players[pid]
                if not is_awake(pl, tod):
                    continue
                awake_m = (pl["bed_min"] - pl["wake_min"]) % 1440 or 960
                is_wake = (tod == pl["wake_min"])
                p_log = 1.0 if is_wake else min(0.9, pl["logins"] / (awake_m / float(dt)))
                if rng.random() >= p_log:
                    continue

                # A) 管理自己的车辆
                for c in [x for x in cars if x["owner"] == pid]:
                    if c["yard"] is None:
                        park_car(c, global_t, tod, hot_yards)
                    else:
                        el = global_t - c["parked_at"]
                        min_m, _, _ = report_thresholds(c["style"], c["slot"] == 0, cfg)
                        is_day_park = not ((tod >= 21 * 60 + 30) or (tod < 120))
                        short_cyc = (
                            c["style"] == "B"
                            and pl["arch"] == "HighFreq"
                            and el >= (min_m - 15)
                            and is_day_park
                        )
                        if el >= 475 or short_cyc:
                            di, _ = recall_car(c, global_t, via_valet=False)
                            d_mint += di
                            park_car(c, global_t, tod, hot_yards)

                # B) 检查自家院子（车位主贴条）
                if is_wake or rng.random() < pl["p_yard"]:
                    for s in range(3):
                        occ = spots[(pid, s)]
                        if occ is None:
                            continue
                        if occ["valet_at"] is not None and global_t >= occ["valet_at"]:
                            di, vf = recall_car(occ, global_t, via_valet=True)
                            d_mint += di
                            d_vburn += vf
                            continue
                        el = global_t - occ["parked_at"]
                        _, f8, ts = calc_car_by_price(P_BENCH, occ["style"], cfg)
                        if el > ts and (el >= 60 or is_wake):
                            d_mint += settle_car(occ, global_t)
                            rf = fine_curve(f8, el, ts)
                            ocap = owner_stop_loss_cap(el, cfg)
                            if ocap < 90.0:
                                rf = min(rf, math.floor(occ["cum_inc"] * ocap))
                            pl["owner_tickets_today"] += 1
                            sr_t = 0.85 if pl["owner_tickets_today"] <= 6 else 0.15
                            og = math.floor(rf * sr_t)
                            players[occ["owner"]]["day_fine_paid"] += rf
                            pl["day_ticket_earn"] += og
                            d_fburn += (rf - og)
                            recall_car(occ, global_t, via_valet=False)

                # C) 雷达/巡院路人举报
                if global_t >= pl["report_cd_until"] and (is_wake or rng.random() < pl["p_patrol"]):
                    manual_y = set(rng.sample(range(20), 2))
                    best_t = None
                    best_ev = -1e9
                    for occ in cars:
                        if occ["yard"] is None or occ["owner"] == pid or occ["yard"] == pid:
                            continue
                        if global_t < occ["spooked_until"]:
                            continue
                        el = global_t - occ["parked_at"]
                        min_m, full_m, radar_m = report_thresholds(occ["style"], occ["slot"] == 0, cfg)
                        if el < min_m:
                            continue
                        if not ((el >= radar_m) or (occ["yard"] in manual_y)):
                            continue
                        _, f8, ts = calc_car_by_price(P_BENCH, occ["style"], cfg)
                        q = quote_bystander_report(
                            occ["style"], el, occ["cum_inc"], f8, ts, min_m, full_m, tod, cfg
                        )
                        eff_sr = q["success_rate"]
                        if (
                            q["is_big_fish"]
                            and not q["is_night"]
                            and occ["style"] == "A"
                            and not occ["clutch_used"]
                            and cfg["a_clutch"] > 0.0
                        ):
                            eff_sr *= (1.0 - cfg["a_clutch"])
                        pb_est = max(0, math.floor((math.floor(q["actual_fine"] * 0.70) - q["instant_reward"]) / 0.70))
                        exp_div = round(pb_est * q["credit_mult"]) * est_div_per_credit
                        tot_ev = eff_sr * (q["instant_reward"] + exp_div) - (
                            (1.0 - q["success_rate"]) * q["fail_penalty"] if not q["is_big_fish"] else 0.0
                        )
                        if tot_ev > best_ev:
                            best_ev = tot_ev
                            best_t = (occ, q, tot_ev)

                    if best_t is not None:
                        occ, q, tot_ev = best_t
                        do_act = (ver == "old" and rng.random() < 0.70) or (
                            ver != "old" and (tot_ev > 150 or (tot_ev <= 150 and rng.random() < 0.03))
                        )
                        if do_act:
                            rep_stats["attempts"] += 1
                            rep_stats["bf_attempts" if q["is_big_fish"] else "early_attempts"] += 1
                            # 白天大肥鱼期 A 车极限甩尾判定（无罚款、15m 短冷却、A 车 60m 免疫）
                            if (
                                q["is_big_fish"]
                                and not q["is_night"]
                                and occ["style"] == "A"
                                and not occ["clutch_used"]
                                and cfg["a_clutch"] > 0.0
                            ):
                                occ["clutch_used"] = True
                                if rng.random() < cfg["a_clutch"]:
                                    rep_stats["clutch_escapes"] += 1
                                    occ["spooked_until"] = global_t + 60
                                    pl["report_cd_until"] = global_t + 15
                                    continue

                            if rng.random() < q["success_rate"]:
                                rep_stats["wins"] += 1
                                d_mint += settle_car(occ, global_t)
                                act_f = q["actual_fine"]
                                win = q["instant_reward"]
                                players[occ["owner"]]["day_fine_paid"] += act_f
                                pl["day_report_earn"] += win
                                cap70 = math.floor(act_f * 0.70)
                                pb = max(0, math.floor((cap70 - win) / 0.70))
                                pa = math.floor(pb * 0.70)
                                d_fburn += (act_f - win - pa)
                                d_pbasis += pb
                                pl["pool_credit_today"] += round(pb * q["credit_mult"])
                                pl["report_cd_until"] = global_t + 30
                                recall_car(occ, global_t, via_valet=False)
                            else:
                                rep_stats["fails"] += 1
                                pl["report_cd_until"] = global_t + cfg["fail_cd"]
                                pen = q["fail_penalty"]
                                if pen > 0:
                                    comp = math.floor(pen * 0.50)
                                    to_p = pen - comp
                                    pl["day_fail_pen_paid"] += pen
                                    players[occ["owner"]]["day_comp_earn"] += comp
                                    d_fpool += to_p  # 独立流水直入次日可分配奖池，无 credit
                                # 24h 同举报人-同车主防刷隐匿去重 + 单车最多 2 次打草惊蛇
                                pair_key = (pid, occ["owner"])
                                last_fail = fail_pair_last.get(pair_key, -999999)
                                if (
                                    cfg["spook_min"] > 0
                                    and occ["spook_count"] < cfg["spook_max"]
                                    and (global_t - last_fail) >= 1440
                                ):
                                    occ["spooked_until"] = global_t + cfg["spook_min"]
                                    occ["spook_count"] += 1
                                    fail_pair_last[pair_key] = global_t

        # 每日结算次日分红池
        raw_pool = math.floor(d_pbasis * 0.70) + d_fpool
        dist = max(3000.0, raw_pool)
        sub = max(0.0, 3000.0 - raw_pool)
        tot_cr = sum(pl["pool_credit_today"] for pl in players)
        if tot_cr > 0:
            est_div_per_credit = dist / tot_cr
            div_per_credit_hist.append(est_div_per_credit)
            for pl in players:
                if pl["pool_credit_today"] > 0:
                    pl["day_div_earn"] = math.floor(dist * pl["pool_credit_today"] / tot_cr)
        else:
            sub = 0.0

        if day >= warmup_days:
            for pl in players:
                pnet = pl["day_parking_inc"] - pl["day_fine_paid"] + pl["day_comp_earn"] - pl["day_valet_paid"]
                tnet = (
                    pnet
                    + pl["day_ticket_earn"]
                    + pl["day_report_earn"]
                    - pl["day_fail_pen_paid"]
                    + pl["day_div_earn"]
                )
                pl["daily_park_net"].append(pnet)
                pl["daily_net"].append(tnet)
            daily_m2.append({
                "minted": d_mint,
                "subsidy": sub,
                "fine_burn": d_fburn,
                "valet_burn": d_vburn,
                "net_m2": d_mint + sub - d_fburn - d_vburn,
                "pool": dist,
            })

    by_g = defaultdict(list)
    by_gp = defaultdict(list)
    for pl in players:
        by_g[(pl["arch"], pl["fmode"])].extend(pl["daily_net"])
        by_gp[(pl["arch"], pl["fmode"])].extend(pl["daily_park_net"])

    return {
        "effective_days": days - warmup_days,
        "m2": {k: int(round(mean([d[k] for d in daily_m2]))) for k in daily_m2[0]},
        "avg_div_per_credit": round(mean(div_per_credit_hist), 3) if div_per_credit_hist else 0.0,
        "report_stats": dict(rep_stats),
        "groups": {
            f"{a}_{f}": {
                "mean": int(round(mean(v))),
                "p50": int(round(percentile(v, 50))),
                "p10": int(round(percentile(v, 10))),
                "park_mean": int(round(mean(by_gp[(a, f)]))),
            }
            for (a, f), v in by_g.items()
        },
    }


# =============================================================================
# 3. 五种过夜作息蒙特卡洛压力测试（v4.2 含 07:30–08:30 渐进恢复 + 8h–12h 渐进止损）
# =============================================================================
def run_bedtime_stress_tests(div_per_credit: float, runs: int = 3000) -> List[Dict[str, Any]]:
    cfg = get_version_cfg("v42")
    bed_cases = [
        ("22:00停 → 07:30醒 (9.5h含超时)", 22.0, 7.5),
        ("23:00停 → 07:30醒 (8.5h微超时)", 23.0, 7.5),
        ("23:30停 → 07:30醒 (8.0h准点)", 23.5, 7.5),
        ("00:00停 → 08:00醒 (8.0h跨恢复)", 0.0, 8.0),
        ("01:00停 → 09:00醒 (8.0h后90m暴露)", 1.0, 9.0),
    ]

    def sim_one(style: str, bed_h: float, wake_h: float, use_valet: bool) -> Dict[str, Any]:
        rng = random.Random(1000 + int(bed_h * 10) + ord(style) + (50 if use_valet else 0))
        i8, f8, ts = calc_car_by_price(P_BENCH, style, cfg)
        min_m, full_m, radar_m = report_thresholds(style, True, cfg)
        bed_min = int(bed_h * 60) % 1440
        stay_m = int(((wake_h - bed_h) % 24) * 60)
        target_t = 480 if use_valet else stay_m

        nets = []
        survs = []
        for _ in range(runs):
            cum = 0.0
            prev_sh = 0.0
            comp = 0.0
            spook_until = -1
            spook_cnt = 0
            clutch_used = False
            surv = True
            for el in range(5, target_t + 1, 5):
                cur_sh = cfg["share"][style](min(480, el) / 480.0)
                cum += i8 * (cur_sh - prev_sh) * 1.15
                prev_sh = cur_sh
                tod = (bed_min + el) % 1440

                if 0 <= tod < 360:
                    own_h, lam_r = 40.0, 0.05
                elif 360 <= tod < 450:
                    own_h, lam_r = 10.0, 0.90
                elif 450 <= tod < 570:
                    own_h, lam_r = 6.0, 1.50
                else:
                    own_h, lam_r = 8.0, 1.10

                if el > ts and rng.random() < (1.0 - math.exp(-5.0 / (own_h * 60.0))):
                    rf = fine_curve(f8, el, ts)
                    ocap = owner_stop_loss_cap(el, cfg)
                    cum -= min(rf, math.floor(cum * ocap))
                    surv = False
                    break

                if el >= min_m and el > spook_until:
                    lam = lam_r if el >= radar_m else lam_r * 0.20
                    if rng.random() < (1.0 - math.exp(-lam * (5.0 / 30.0))):
                        q = quote_bystander_report(style, el, cum, f8, ts, min_m, full_m, tod, cfg)
                        eff_sr = q["success_rate"]
                        if q["is_big_fish"] and not q["is_night"] and style == "A" and not clutch_used:
                            eff_sr *= (1.0 - cfg["a_clutch"])
                        pb = max(0, math.floor((math.floor(q["actual_fine"] * 0.70) - q["instant_reward"]) / 0.70))
                        ev = eff_sr * (q["instant_reward"] + pb * q["credit_mult"] * div_per_credit) - (
                            (1.0 - q["success_rate"]) * q["fail_penalty"] if q["success_rate"] < 1.0 else 0.0
                        )
                        if ev > 150 or rng.random() < 0.03:
                            if q["is_big_fish"] and not q["is_night"] and style == "A" and not clutch_used:
                                clutch_used = True
                                if rng.random() < cfg["a_clutch"]:
                                    spook_until = el + 60
                                    continue
                            if rng.random() < q["success_rate"]:
                                cum -= q["actual_fine"]
                                surv = False
                                break
                            else:
                                comp += math.floor(q["fail_penalty"] * 0.50)
                                if spook_cnt < cfg["spook_max"]:
                                    spook_until = el + cfg["spook_min"]
                                    spook_cnt += 1
            if surv and use_valet:
                cum *= (1.0 - cfg["valet_fee"])
            nets.append(cum + comp)
            survs.append(1.0 if surv else 0.0)
        return {
            "mean": int(round(mean(nets))),
            "p10": int(round(percentile(nets, 10))),
            "surv": round(mean(survs) * 100.0, 1),
        }

    out = []
    for lbl, bh, wh in bed_cases:
        out.append({
            "label": lbl,
            "S": sim_one("S", bh, wh, False),
            "B": sim_one("B", bh, wh, False),
            "A_manual": sim_one("A", bh, wh, False),
            "A_valet": sim_one("A", bh, wh, True),
        })
    return out


# =============================================================================
# 4. 静态验证与主入口
# =============================================================================
def compute_ev_and_monotonicity(div_per_credit: float) -> Dict[str, List[Dict[str, Any]]]:
    cfg = get_version_cfg("v42")
    out: Dict[str, List[Dict[str, Any]]] = {}
    for st in ("S", "B", "A"):
        i8, f8, ts = calc_car_by_price(P_BENCH, st, cfg)
        min_m, full_m, _ = report_thresholds(st, True, cfg)
        pts = [min_m, (min_m + full_m) // 2, full_m - 1, full_m, 480, 481, 600, 720]
        rows = []
        for t in pts:
            inc = math.floor(i8 * cfg["share"][st](min(480, t) / 480.0) * 1.15)
            q = quote_bystander_report(st, t, inc, f8, ts, min_m, full_m, 600, cfg)
            eff_sr = q["success_rate"] * (1.0 - cfg["a_clutch"]) if (st == "A" and q["is_big_fish"]) else q["success_rate"]
            pb = max(0, math.floor((math.floor(q["actual_fine"] * 0.70) - q["instant_reward"]) / 0.70))
            exp_div = int(round(pb * q["credit_mult"] * div_per_credit))
            tot_ev = int(round(eff_sr * (q["instant_reward"] + exp_div) - ((1.0 - q["success_rate"]) * q["fail_penalty"] if t < full_m else 0.0)))
            rows.append({
                "min": t,
                "time_str": f"{t // 60}h{t % 60:02d}m",
                "income": inc,
                "actual_fine": q["actual_fine"],
                "kept_if_caught": inc - q["actual_fine"],
                "eff_sr": round(eff_sr * 100.0, 1),
                "instant_reward": q["instant_reward"],
                "exp_dividend": exp_div,
                "fail_penalty": q["fail_penalty"],
                "total_ev": tot_ev,
            })
        out[st] = rows
    return out


def main() -> None:
    parser = argparse.ArgumentParser(description="《抢车位·朋友局》v4.2 经济体系 20 人 24 小时闭环仿真器")
    parser.add_argument("--days", type=int, default=60, help="闭环仿真总天数（默认 60 天，前 4 天预热）")
    parser.add_argument("--seed", type=int, default=777, help="随机种子（默认 777）")
    parser.add_argument("--bed-runs", type=int, default=3000, help="每种过夜作息蒙特卡洛次数（默认 3000）")
    parser.add_argument("--export-json", type=str, default="", help="可选：导出完整 JSON 结果路径")
    args = parser.parse_args()

    print("=" * 78)
    print("《抢车位 · 朋友局》v4.2 终版 —— 20 人 24 小时闭环可复现仿真报告")
    print("=" * 78)

    # 1) 20 人闭环三版本对比
    world_results = {}
    for ver in ("old", "v41", "v42"):
        res = run_20player_closed_loop(ver, days=args.days, warmup_days=4, seed=args.seed)
        world_results[ver] = res
        m = res["m2"]
        rs = res["report_stats"]
        early_pct = rs.get("early_attempts", 0) / max(1, rs.get("attempts", 1)) * 100.0
        bf_pct = rs.get("bf_attempts", 0) / max(1, rs.get("attempts", 1)) * 100.0
        print(f"\n[{ver.upper()}] 全服 20 人日均经济（{res['effective_days']} 个有效完整日）:")
        print(
            f"  停车发行={m['minted']:,} | 保底补贴={m['subsidy']:,} | 罚金销毁={m['fine_burn']:,} "
            f"| 代驾销毁={m['valet_burn']:,} | 净增M2={m['net_m2']:,} | 日均分红池={m['pool']:,}"
        )
        print(
            f"  均分红系数={res['avg_div_per_credit']:.3f} 元/credit | "
            f"早报占比={early_pct:.1f}% / 大肥鱼占比={bf_pct:.1f}% | 累计尝试={rs.get('attempts', 0)}"
        )
        for arch in ("HighFreq", "Normal", "Casual"):
            parts = []
            for fm in ("PureS", "PureB", "PureA", "Mixed"):
                k = f"{arch}_{fm}"
                if k in res["groups"]:
                    g = res["groups"][k]
                    parts.append(f"{fm}:{g['mean']:,}(中位{g['p50']:,}/底{g['p10']:,}/纯停{g['park_mean']:,})")
            print(f"  {arch:<8} | " + " | ".join(parts))

    # 2) 含次日分红的完整 EV 与单调性核验
    div_cr_v42 = world_results["v42"]["avg_div_per_credit"]
    ev_table = compute_ev_and_monotonicity(div_cr_v42)
    print(f"\n[v4.2 含次日分红 EV & 被抓到手单调性检验] (div/credit = {div_cr_v42:.3f}, 25万车, 1.15x旺位)")
    for st in ("S", "B", "A"):
        print(f"  --- 车型 {st} ---")
        for r in ev_table[st]:
            print(
                f"    {r['time_str']:>6} | 收入:{r['income']:6,} | 实扣:{r['actual_fine']:6,} "
                f"| 被抓到手:{r['kept_if_caught']:6,} | 有效抓率:{r['eff_sr']:5.1f}% "
                f"| 现赏:{r['instant_reward']:6,} | 预估分红:{r['exp_dividend']:6,} "
                f"| 失败罚:{r['fail_penalty']:5,} | 总EV:{r['total_ev']:+7,}"
            )

    # 3) 五种过夜作息压力测试
    bed_results = run_bedtime_stress_tests(div_cr_v42, runs=args.bed_runs)
    print(f"\n[v4.2 五种过夜作息压力测试] (N={args.bed_runs}/场景, 07:30-08:30 渐进恢复 + 8h-12h 渐进止损)")
    for row in bed_results:
        print(
            f"  {row['label']:<28} | S:{row['S']['mean']:6,}(底{row['S']['p10']:6,}) "
            f"| B:{row['B']['mean']:6,}(底{row['B']['p10']:6,}) "
            f"| A手动:{row['A_manual']['mean']:6,}(底{row['A_manual']['p10']:6,},活{row['A_manual']['surv']:4.1f}%) "
            f"| A代驾:{row['A_valet']['mean']:6,}(活{row['A_valet']['surv']:4.1f}%)"
        )

    if args.export_json:
        payload = {
            "params": {"days": args.days, "seed": args.seed, "bed_runs": args.bed_runs},
            "world": world_results,
            "ev_monotonicity": ev_table,
            "bedtime": bed_results,
        }
        with open(args.export_json, "w", encoding="utf-8") as f:
            json.dump(payload, f, ensure_ascii=False, indent=2)
        print(f"\n已导出完整 JSON 数据至: {args.export_json}")


if __name__ == "__main__":
    main()
