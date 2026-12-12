"""目录、门槛与分位数沿用最初 v4.2 仿真。"""
import math
from typing import List, Tuple, Dict, Any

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
