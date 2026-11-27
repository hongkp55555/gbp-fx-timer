"""환전 점수 엔진 (0~100). 점수가 높을수록 '지금 파운드를 사기 좋은 때'.

세 항목의 합으로 계산한다 (배점은 config.json 의 weights).

1. 가격 위치 (기본 40점)
   최근 30일 최고~최저 범위에서 현재 환율이 얼마나 아래쪽에 있는지.
   30일 최저가면 만점, 최고가면 0점.

2. 평소 대비 저렴함 (기본 30점)
   최근 20일 평균과 표준편차로 구한 Z-score.
   평균보다 0.5σ 위면 0점, 2σ 아래면 만점 (선형).

3. 반등 확인 (기본 30점)  ← '저점에서 두 번 연속 상승' 아이디어를 다듬은 항목
   시간 단위 원시 시세는 잡음이 커서, 6시간 지수이동평균(EMA6)으로 판단한다.
     a) EMA6 이 2시간 연속 상승             (10)
     b) EMA6 이 EMA24 위로 올라섬(추세 전환) (10)
     c) 48시간 최저점 대비 반등폭이 적당함   (10)
        0.05%~0.6% 반등이면 만점. 1.2% 이상이면 이미 놓친 것으로 보고 0점.
   단, 최근 48시간의 저점이 30일 범위의 아래쪽이 아니었다면 '진짜 저점 반등'이 아니므로
   이 항목을 최대 20%까지 깎는다.
"""
from __future__ import annotations

import bisect
import math

HOUR = 3600
DAY = 24 * HOUR


def ema(values: list[float], span: int) -> list[float]:
    k = 2 / (span + 1)
    out, prev = [], None
    for v in values:
        prev = v if prev is None else prev + k * (v - prev)
        out.append(prev)
    return out


def clip(x: float, lo: float = 0.0, hi: float = 1.0) -> float:
    return max(lo, min(hi, x))


def grade(total: float) -> dict:
    if total >= 80:
        return {"level": 4, "label": "지금 환전 추천", "advice": "최근 한 달 기준으로 저점에서 반등이 확인된 구간입니다. 이번 달 필요한 금액을 환전하기 좋은 때입니다."}
    if total >= 65:
        return {"level": 3, "label": "분할 환전 고려", "advice": "꽤 괜찮은 가격입니다. 필요 금액의 절반 정도를 먼저 환전하고 나머지는 더 지켜보는 방법을 권합니다."}
    if total >= 45:
        return {"level": 2, "label": "보통", "advice": "평범한 가격대입니다. 급하지 않다면 조금 더 기다려 보세요."}
    return {"level": 1, "label": "기다리기", "advice": "최근 한 달 중 비싼 편입니다. 급한 금액만 환전하고 나머지는 기다리세요."}


class Scorer:
    """시계열 전체에 대해 매 시점의 점수를 계산한다 (미래 데이터는 쓰지 않음)."""

    def __init__(self, ts: list[int], ps: list[float], cfg: dict):
        self.ts, self.ps = ts, ps
        self.w = cfg["weights"]
        self.pos_win = cfg["position_window_days"] * DAY
        self.val_win = cfg["value_window_days"] * DAY
        self.ema6 = ema(ps, 6)
        self.ema24 = ema(ps, 24)
        # 이동 평균/표준편차용 누적합
        self.cs, self.cs2 = [0.0], [0.0]
        for p in ps:
            self.cs.append(self.cs[-1] + p)
            self.cs2.append(self.cs2[-1] + p * p)

    def _start(self, i: int, window: int) -> int:
        return bisect.bisect_left(self.ts, self.ts[i] - window)

    def ready(self, i: int) -> bool:
        # 최소 5일치 데이터가 있어야 점수를 낸다
        return i >= 30 and self.ts[i] - self.ts[0] >= 5 * DAY

    def score(self, i: int, detail: bool = False) -> dict | None:
        if not self.ready(i):
            return None
        ps, cur = self.ps, self.ps[i]

        # 1) 가격 위치
        j = self._start(i, self.pos_win)
        window = ps[j : i + 1]
        hi, lo = max(window), min(window)
        rng = hi - lo
        pos = (hi - cur) / rng if rng > 0 else 0.5

        # 2) 평소 대비 저렴함 (Z-score)
        k = self._start(i, self.val_win)
        n = i + 1 - k
        mean = (self.cs[i + 1] - self.cs[k]) / n
        var = max((self.cs2[i + 1] - self.cs2[k]) / n - mean * mean, 0.0)
        std = math.sqrt(var)
        z = (cur - mean) / std if std > 0 else 0.0
        val = clip((0.5 - z) / 2.5)

        # 3) 반등 확인
        e6, e24 = self.ema6, self.ema24
        rising2 = i >= 2 and e6[i] > e6[i - 1] > e6[i - 2]
        rising1 = i >= 1 and e6[i] > e6[i - 1]
        a = 1.0 if rising2 else (0.4 if rising1 else 0.0)

        if e6[i] >= e24[i]:
            b = 1.0
        elif rising1 and (e24[i] - e6[i]) / e24[i] < 0.0005:
            b = 0.5
        else:
            b = 0.0

        m = self._start(i, 2 * DAY)
        low48 = min(ps[m : i + 1])
        bounce = (cur - low48) / low48 * 100
        if bounce < 0.05:
            c = 0.3
        elif bounce <= 0.6:
            c = 1.0
        elif bounce < 1.2:
            c = (1.2 - bounce) / 0.6
        else:
            c = 0.0

        low_pos = (hi - low48) / rng if rng > 0 else 0.5
        gate = 0.2 + 0.8 * clip((low_pos - 0.4) / 0.3)
        rev = gate * (a + b + c) / 3

        s_pos = self.w["position"] * pos
        s_val = self.w["value"] * val
        s_rev = self.w["reversal"] * rev
        total = round(s_pos + s_val + s_rev, 1)

        out = {"t": self.ts[i], "total": total}
        if not detail:
            return out

        out.update(grade(total))
        out["components"] = [
            {
                "key": "position",
                "name": "가격 위치",
                "score": round(s_pos, 1),
                "max": self.w["position"],
                "detail": f"30일 범위 {lo:,.2f} ~ {hi:,.2f} 중 아래에서 {100 - pos * 100:.0f}% 지점",
            },
            {
                "key": "value",
                "name": "평소 대비 저렴함",
                "score": round(s_val, 1),
                "max": self.w["value"],
                "detail": f"20일 평균 {mean:,.2f} 대비 {cur - mean:+,.2f}원 (Z = {z:+.2f})",
            },
            {
                "key": "reversal",
                "name": "반등 확인",
                "score": round(s_rev, 1),
                "max": self.w["reversal"],
                "detail": " · ".join(
                    [
                        "상승 지속 ✓" if rising2 else ("상승 시작" if rising1 else "하락/횡보 중"),
                        "추세 전환 ✓" if b == 1.0 else ("전환 직전" if b else "전환 전"),
                        f"48h 저점 대비 +{bounce:.2f}%",
                    ]
                )
                + ("" if gate >= 0.99 else " (최근 저점이 낮지 않아 감점)"),
            },
        ]
        out["stats"] = {
            "hi30": hi,
            "lo30": lo,
            "mean20": round(mean, 2),
            "std20": round(std, 2),
            "z": round(z, 2),
            "low48": low48,
            "bounce_pct": round(bounce, 3),
            "ema6": round(e6[i], 2),
            "ema24": round(e24[i], 2),
        }
        return out
