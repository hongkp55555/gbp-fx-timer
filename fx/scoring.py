"""환전 점수 엔진 v2 (0~100). 점수가 높을수록 '지금 파운드를 사기 좋은 때'.

세 개의 시간 축에서 여섯 가지 지표를 더한다 (배점은 config.json 의 weights).

[장기 가치 · 1년] 30점 — "지금 가격 수준 자체가 싼가?"
  1년 백분위          (15)  최근 1년 일별 종가 중 지금보다 비쌌던 날의 비율. 1년 최저가면 만점.
  200일 이동평균 대비   (15)  평균 회귀 이론. 장기 추세선보다 5% 이상 싸면 만점, 3% 이상 비싸면 0점.

[중기 위치 · 1~3개월] 45점 — "최근 몇 달 안에서 싼 편인가?"
  90일 백분위          (10)  최근 90일 중 지금보다 비쌌던 날의 비율.
  30일 범위 위치        (20)  최근 30일 최고~최저 사이에서 얼마나 아래쪽인가.
  볼린저 밴드 %B       (15)  20일 평균 ± 2σ 밴드에서의 위치. 하단 밴드(%B ≤ 0)면 만점, %B ≥ 0.8 이면 0점.

[단기 반등] 25점 — "바닥을 찍고 돌아섰나?"
  반등 확인            (25)  '저점에서 두 번 연속 오르면 산다'를 다듬은 항목.
                           6시간 이동평균의 ① 최근 2시간 기울기 ② 24시간 평균 대비 위치
                           ③ 48시간 저점 대비 반등폭(0.15~0.6% 최적). 최근 저점이 30일 범위 아래쪽이 아니면 감점.
                           하위 항목은 모두 연속 함수이고, 최근 6시간 평균을 쓴다.
                           (환율이 0.1원 움직였다고 점수가 몇 점씩 튀지 않게 하기 위함)

배점은 2024~2026년 시간 단위 데이터로 여러 조합(RSI, 모멘텀 포함)을 비교해 정했다.
- 어떤 조합도 60일 뒤 환율을 예측하지 못했다 (상관 ≈ 0). 장기 가치는 '가격 수준'을 알려 주는 맥락 지표다.
- 한 달 안의 매수 시점을 고르는 데는 중기·단기 지표가 효과가 있었다 (월평균 대비 약 -0.4%).
- RSI 와 모멘텀(1·3개월 추세)은 더해도 개선이 없어 뺐다.
"""
from __future__ import annotations

import bisect
import math
from datetime import datetime, timedelta, timezone

HOUR = 3600
DAY = 24 * HOUR
KST = timezone(timedelta(hours=9))
REV_SMOOTH_HOURS = 6  # 반등 확인 점수를 최근 몇 시간 평균으로 낼지

GROUPS = [
    ("long", "장기 가치 · 1년", ["pct_1y", "ma200"]),
    ("mid", "중기 위치 · 1~3개월", ["pct_90d", "range_30d", "bollinger"]),
    ("short", "단기 반등", ["reversal"]),
]
NAMES = {
    "pct_1y": "1년 백분위",
    "ma200": "200일 이동평균 대비",
    "pct_90d": "90일 백분위",
    "range_30d": "30일 범위 위치",
    "bollinger": "볼린저 밴드",
    "reversal": "반등 확인",
}


def ema(values: list[float], span: int) -> list[float]:
    k = 2 / (span + 1)
    out, prev = [], None
    for v in values:
        prev = v if prev is None else prev + k * (v - prev)
        out.append(prev)
    return out


def clip(x: float, lo: float = 0.0, hi: float = 1.0) -> float:
    return max(lo, min(hi, x))


def grade(total: float, groups: dict | None = None) -> dict:
    """등급 + 상황별 조언. groups 는 {'long': 0~1, 'mid': 0~1, 'short': 0~1} 달성률."""
    g = groups or {}
    long_r, short_r = g.get("long", 0), g.get("short", 0)
    cheap_1y = long_r >= 0.8
    if total >= 80:
        if short_r < 0.5:
            advice = "최근 몇 달 중 싼 구간입니다. 이번 달 필요한 금액을 환전하기 좋은 때입니다. 아직 반등 전이라 며칠 더 내려갈 수는 있습니다."
        else:
            advice = "싼 구간에서 반등까지 확인됐습니다. 이번 달 필요한 금액을 환전하기 좋은 때입니다."
        if cheap_1y:
            advice += " 1년 기준으로도 매우 싼 가격대입니다."
        return {"level": 4, "label": "지금 환전 추천", "advice": advice}
    if total >= 65:
        if cheap_1y and short_r < 0.5:
            advice = ("1년 기준으로 매우 싼 가격대라 지금 환전해도 손해 보는 가격은 아닙니다. "
                      "다만 아직 하락 흐름이라 며칠 더 내려갈 수 있으니, 이번 달 필요 금액의 절반은 지금 환전하고 나머지는 반등이 확인될 때 환전하세요.")
        else:
            advice = "꽤 괜찮은 가격입니다. 이번 달 필요 금액의 절반 정도를 먼저 환전하고 나머지는 더 지켜보세요."
        return {"level": 3, "label": "분할 환전 고려", "advice": advice}
    if total >= 45:
        if cheap_1y:
            advice = "1년 기준으로는 싼 가격대지만, 최근 몇 주 기준으로는 평범합니다. 급한 금액은 지금 환전해도 무리가 없습니다."
        else:
            advice = "평범한 가격대입니다. 급하지 않다면 조금 더 기다려 보세요."
        return {"level": 2, "label": "보통", "advice": advice}
    return {"level": 1, "label": "기다리기",
            "advice": "최근 기준으로 비싼 편입니다. 급한 금액만 환전하고 나머지는 기다리세요."}


def daily_grade(total: float) -> dict:
    """일간 점수 등급: 오늘 하루 안에서 지금 시점이 어떤가."""
    if total >= 85:
        return {"level": 4, "label": "오늘 중 좋은 시점", "advice": "최근 24시간 중 싼 쪽이고, 평소 싼 편인 시간대입니다. 오늘 환전할 계획이면 지금이 괜찮습니다."}
    if total >= 65:
        return {"level": 3, "label": "괜찮은 시점", "advice": "오늘 기준으로 나쁘지 않은 시점입니다."}
    if total >= 45:
        return {"level": 2, "label": "보통", "advice": "오늘 평균 수준입니다. 급하지 않으면 몇 시간 더 지켜봐도 됩니다."}
    return {"level": 1, "label": "오늘 중 비싼 편", "advice": "최근 24시간 중 비싼 쪽입니다. 몇 시간 뒤에 다시 보세요."}


class Scorer:
    """시계열 전체에 대해 매 시점의 점수를 계산한다 (미래 데이터는 쓰지 않음).

    장기 지표는 한국시간 기준 일별 종가로 계산하고, 오늘은 '현재 시세'를 오늘 종가로 본다.
    """

    def __init__(self, ts: list[int], ps: list[float], cfg: dict):
        self.ts, self.ps = ts, ps
        self.w = cfg["weights"]
        self.ema6 = ema(ps, 6)
        self.ema24 = ema(ps, 24)
        self._rev_cache: dict[int, dict] = {}
        self.dw = cfg.get("daily_weights", {"range_24h": 40, "hour_pattern": 20, "reversal": 40})

        # 일별 종가와 각 시점이 속한 날짜 인덱스
        self.day_of: list[int] = []
        self.closes: list[float] = []
        last_key = None
        for t, p in zip(ts, ps):
            key = datetime.fromtimestamp(t, KST).date()
            if key != last_key:
                self.closes.append(p)
                last_key = key
            else:
                self.closes[-1] = p
            self.day_of.append(len(self.closes) - 1)

        # 시간대(한국시간 0~23시)별 '그날 평균 대비 몇 % 싼가' 누적합 — 일간 점수의 시간대 패턴용
        self.hour_of = [datetime.fromtimestamp(t, KST).hour for t in ts]
        n_days = len(self.closes)
        day_sum = [0.0] * n_days
        day_cnt = [0] * n_days
        for i, p in enumerate(ps):
            day_sum[self.day_of[i]] += p
            day_cnt[self.day_of[i]] += 1
        dev = [[None] * 24 for _ in range(n_days)]
        for i, p in enumerate(ps):
            d = self.day_of[i]
            if day_cnt[d] >= 12:  # 하루에 12시간 이상 데이터가 있는 날만
                dev[d][self.hour_of[i]] = (p / (day_sum[d] / day_cnt[d]) - 1) * 100
        self.hp_sum = [[0.0] * 24]
        self.hp_cnt = [[0] * 24]
        for d in range(n_days):
            s, c = self.hp_sum[-1][:], self.hp_cnt[-1][:]
            for h in range(24):
                if dev[d][h] is not None:
                    s[h] += dev[d][h]
                    c[h] += 1
            self.hp_sum.append(s)
            self.hp_cnt.append(c)

    def _start(self, i: int, window: int) -> int:
        return bisect.bisect_left(self.ts, self.ts[i] - window)

    def ready(self, i: int) -> bool:
        # 최소 30일치 일별 데이터가 있어야 점수를 낸다
        return i >= 30 and self.day_of[i] >= 30

    def _reversal(self, i: int) -> dict:
        """반등 확인 원점수(0~1). 경계에서 점수가 툭 튀지 않도록 모든 하위 항목을 연속 함수로 계산한다.

        a) 기울기: 6시간 EMA 의 최근 2시간 변화율. -0.01% 이하 0 → +0.04% 이상 1
        b) 전환:   6시간 EMA 와 24시간 EMA 의 차이. -0.05% 이하 0 → +0.05% 이상 1
        c) 반등폭: 48시간 저점 대비. 0% 0.3 → 0.15% 1 → 0.6% 1 → 1.2% 0 (늦게 따라 사지 않도록)
        최근 48시간 저점이 30일 범위 아래쪽이 아니면 최대 20%까지 깎는다.
        """
        if i in self._rev_cache:
            return self._rev_cache[i]
        ps, cur = self.ps, self.ps[i]
        e6, e24 = self.ema6, self.ema24
        slope = (e6[i] - e6[max(0, i - 2)]) / e6[max(0, i - 2)] * 100
        a = clip((slope + 0.01) / 0.05)
        gap = (e6[i] - e24[i]) / e24[i] * 100
        b = clip((gap + 0.05) / 0.10)
        k = self._start(i, 2 * DAY)
        low48 = min(ps[k : i + 1])
        bounce = (cur - low48) / low48 * 100
        if bounce <= 0.15:
            c = 0.3 + 0.7 * bounce / 0.15
        elif bounce <= 0.6:
            c = 1.0
        else:
            c = clip((1.2 - bounce) / 0.6)
        j = self._start(i, 30 * DAY)
        win = ps[j : i + 1]
        hi30, lo30 = max(win), min(win)
        rng = hi30 - lo30
        low_pos = (hi30 - low48) / rng if rng > 0 else 0.5
        gate = 0.2 + 0.8 * clip((low_pos - 0.4) / 0.3)
        out = {
            "frac": gate * (a + b + c) / 3,
            "low48": low48,
            "bounce": bounce,
            "slope_word": "상승 중" if a >= 0.7 else ("하락 중" if a <= 0.2 else "횡보"),
            "cross_word": "추세 전환" if b >= 0.7 else ("전환 전" if b <= 0.3 else "전환 직전"),
        }
        self._rev_cache[i] = out
        return out

    def hour_profile(self, d: int, days: int = 90) -> list[float | None]:
        """d 일 이전 days 일 동안, 한국시간 시각별로 '그날 평균 대비 몇 %' 였는지 평균. (음수 = 그 시간대가 쌌음)"""
        a, b = max(0, d - days), d
        out = []
        for h in range(24):
            c = self.hp_cnt[b][h] - self.hp_cnt[a][h]
            out.append((self.hp_sum[b][h] - self.hp_sum[a][h]) / c if c >= 10 else None)
        return out

    def daily_score(self, i: int, detail: bool = False) -> dict | None:
        """일간 점수 (0~100): '오늘 하루 안에서 지금이 환전하기 좋은 시점인가'.

        기본 배점(config.json daily_weights): 24시간 범위 위치 60 + 시간대 패턴 40.
        반등 확인도 넣을 수 있지만(weight > 0), 2024~2026 데이터에서 하루 안 타이밍에는
        오히려 나빠져서 기본값은 0 이다. 효과 자체도 작다 (그날 평균 대비 약 -0.035%).
        """
        if not (i >= 48 and self.day_of[i] >= 30):
            return None
        ps, cur, w = self.ps, self.ps[i], self.dw
        j = self._start(i, DAY)
        win = ps[j : i + 1]
        hi, lo = max(win), min(win)
        rng = hi - lo
        f_range = (hi - cur) / rng if rng > 0 else 0.5

        prof = self.hour_profile(self.day_of[i])
        vals = [v for v in prof if v is not None]
        h = self.hour_of[i]
        if prof[h] is not None and len(vals) >= 12 and max(vals) > min(vals):
            f_hour = (max(vals) - prof[h]) / (max(vals) - min(vals))
        else:
            f_hour = 0.5

        if w.get("reversal", 0):
            hist = [self._reversal(k)["frac"] for k in range(max(0, i - 2), i + 1)]
            f_rev = sum(hist) / len(hist)
        else:
            f_rev = 0.0

        pts = {"range_24h": w.get("range_24h", 0) * f_range, "hour_pattern": w.get("hour_pattern", 0) * f_hour,
               "reversal": w.get("reversal", 0) * f_rev}
        total = round(sum(pts.values()), 1)
        out = {"t": self.ts[i], "total": total}
        if not detail:
            return out
        rv = self._reversal(i)
        best = sorted((v, hh) for hh, v in enumerate(prof) if v is not None)[:3]
        items = [
            {"key": "range_24h", "name": "24시간 범위 위치", "score": round(pts["range_24h"], 1), "max": w.get("range_24h", 0),
             "detail": f"24시간 {lo:,.0f}~{hi:,.0f} 중 아래에서 {100 - f_range * 100:.0f}% 지점"},
            {"key": "hour_pattern", "name": "시간대 패턴", "score": round(pts["hour_pattern"], 1), "max": w.get("hour_pattern", 0),
             "detail": (f"지금 {h}시는 최근 90일 평균 {prof[h]:+.2f}% (하루 평균 대비)" if prof[h] is not None else "시간대 데이터 부족")},
            {"key": "reversal", "name": "반등 확인", "score": round(pts["reversal"], 1), "max": w.get("reversal", 0),
             "detail": f"{rv['slope_word']} · {rv['cross_word']} · 48h 저점 대비 +{rv['bounce']:.2f}% (최근 3시간 평균)"},
        ]
        out["items"] = [it for it in items if it["max"] > 0]
        out.update(daily_grade(total))
        out["profile"] = [None if v is None else round(v, 3) for v in prof]
        out["best_hours"] = [hh for _, hh in best]
        out["hi24"], out["lo24"] = hi, lo
        return out

    def _prior(self, d: int, n: int) -> list[float]:
        """오늘(d) 이전 n-1 일의 종가."""
        return self.closes[max(0, d - n + 1) : d]

    def score(self, i: int, detail: bool = False) -> dict | None:
        if not self.ready(i):
            return None
        ps, cur, d = self.ps, self.ps[i], self.day_of[i]
        w = self.w
        frac: dict[str, float] = {}
        info: dict[str, str] = {}

        # ---- 장기: 1년 백분위
        y = self._prior(d, 365)
        frac["pct_1y"] = sum(1 for x in y if x > cur) / len(y)
        info["pct_1y"] = f"최근 1년({len(y)}일) 중 {frac['pct_1y'] * 100:.0f}%의 날보다 쌈"

        # ---- 장기: 200일 이동평균 괴리 (평균 회귀)
        m = self._prior(d, 200) + [cur]
        ma200 = sum(m) / len(m)
        dev = (cur / ma200 - 1) * 100
        frac["ma200"] = clip((3 - dev) / 8)  # +3% → 0, -5% → 1
        info["ma200"] = f"200일 평균 {ma200:,.0f}원보다 {abs(dev):.1f}% {'쌈' if dev < 0 else '비쌈'}"

        # ---- 중기: 90일 백분위
        q = self._prior(d, 90)
        frac["pct_90d"] = sum(1 for x in q if x > cur) / len(q)
        info["pct_90d"] = f"최근 90일 중 {frac['pct_90d'] * 100:.0f}%의 날보다 쌈"

        # ---- 중기: 30일 범위 위치 (시간 단위)
        j = self._start(i, 30 * DAY)
        win = ps[j : i + 1]
        hi30, lo30 = max(win), min(win)
        rng = hi30 - lo30
        frac["range_30d"] = (hi30 - cur) / rng if rng > 0 else 0.5
        info["range_30d"] = f"30일 범위 {lo30:,.0f}~{hi30:,.0f} 중 아래에서 {100 - frac['range_30d'] * 100:.0f}% 지점"

        # ---- 중기: 볼린저 밴드 %B (20일, 2σ)
        b = self._prior(d, 20) + [cur]
        bm = sum(b) / len(b)
        bsd = math.sqrt(sum((x - bm) ** 2 for x in b) / len(b))
        pct_b = (cur - (bm - 2 * bsd)) / (4 * bsd) if bsd > 0 else 0.5
        frac["bollinger"] = clip((0.8 - pct_b) / 0.8)
        info["bollinger"] = f"%B {pct_b:.2f} (0 = 하단 밴드, 1 = 상단 밴드)"

        # ---- 단기: 반등 확인 (최근 6시간 평균으로 부드럽게)
        rev_now = self._reversal(i)
        hist = [self._reversal(k2)["frac"] for k2 in range(max(0, i - REV_SMOOTH_HOURS + 1), i + 1)]
        frac["reversal"] = sum(hist) / len(hist)
        info["reversal"] = " · ".join(
            [
                rev_now["slope_word"],
                rev_now["cross_word"],
                f"48h 저점 대비 +{rev_now['bounce']:.2f}%",
            ]
        ) + f" (최근 {len(hist)}시간 평균)"
        low48, bounce = rev_now["low48"], rev_now["bounce"]

        pts = {key: w.get(key, 0) * frac[key] for key in frac}
        total = round(sum(pts.values()), 1)
        out = {"t": self.ts[i], "total": total}
        if not detail:
            return out

        group_ratio, components = {}, []
        for gkey, gname, keys in GROUPS:
            gmax = sum(w.get(k2, 0) for k2 in keys)
            gscore = sum(pts[k2] for k2 in keys)
            group_ratio[gkey] = gscore / gmax if gmax else 0
            components.append(
                {
                    "key": gkey,
                    "name": gname,
                    "score": round(gscore, 1),
                    "max": gmax,
                    "detail": " · ".join(info[k2] for k2 in keys[:2]),
                    "items": [
                        {"key": k2, "name": NAMES[k2], "score": round(pts[k2], 1), "max": w.get(k2, 0), "detail": info[k2]}
                        for k2 in keys
                    ],
                }
            )
        out.update(grade(total, group_ratio))
        out["components"] = components
        out["stats"] = {
            "hi30": hi30,
            "lo30": lo30,
            "hi1y": max(y + [cur]),
            "lo1y": min(y + [cur]),
            "pct_1y": round(frac["pct_1y"] * 100, 1),
            "ma200": round(ma200, 2),
            "ma200_dev_pct": round(dev, 2),
            "pct_b": round(pct_b, 3),
            "low48": low48,
            "bounce_pct": round(bounce, 3),
        }
        return out
