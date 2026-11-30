"""점수와 환전 전략 백테스트.

두 가지를 검증한다.

1. 점수의 의미 — 점수 구간별로 '그 뒤 60일 동안 환율이 어떻게 됐나'
   점수가 높을 때 산 사람이 이후 가격보다 싸게 샀다면 점수가 제 역할을 한 것이다.

2. 전략 비교 — 매달 £1,000 이 필요한 유학생을 가정
   - 매월 1일 환전 / 매월 평균가(분산 매수) / 질문하신 '저점 후 2연속 상승'
   - 점수 활용: 그 달에 점수가 기준을 처음 넘는 시점에 환전, 끝내 안 넘으면 월말에 환전
   - 분할: 1일에 절반, 나머지 절반은 65점↑ 첫 시점 (없으면 월말)
   - 점수 활용 선환전: 80점 신호에 다음 달 치까지 미리 환전 (최대 3개월치 보유)
   비교 기준은 매월 평균가로 꾸준히 샀을 때의 평균 단가.

  python backtest.py     # data/rates.csv 로 계산하고 docs/backtest.js 를 만든다
"""
from __future__ import annotations

import json
from bisect import bisect_right
from collections import OrderedDict
from datetime import datetime, timedelta, timezone

from fx import storage
from fx.notify import SignalGate
from fx.scoring import DAY, Scorer

KST = timezone(timedelta(hours=9))
FORWARD_DAYS = 60
BUCKETS = [(80, 101, "80점 이상"), (65, 80, "65~79점"), (45, 65, "45~64점"), (0, 45, "45점 미만")]


def month_key(t: int) -> str:
    return datetime.fromtimestamp(t, KST).strftime("%Y-%m")


def main() -> None:
    cfg = json.loads((storage.ROOT / "config.json").read_text(encoding="utf-8"))
    rates = storage.load_rates()
    ts = sorted(rates)
    ps = [rates[t] for t in ts]
    scorer = Scorer(ts, ps, cfg)
    scores = [None] * len(ts)
    for i in range(len(ts)):
        s = scorer.score(i)
        scores[i] = s["total"] if s else None
    first = next(i for i, s in enumerate(scores) if s is not None)

    # ------------------------------------------------------------ 1. 점수 구간별 이후 60일
    # 하루 한 번(한국시간 정오 무렵) 표본을 뽑아 자기상관을 줄인다
    samples, seen = [], set()
    for i in range(first, len(ts)):
        dt = datetime.fromtimestamp(ts[i], KST)
        key = dt.date()
        if key in seen or dt.hour < 12:
            continue
        seen.add(key)
        end = ts[i] + FORWARD_DAYS * DAY
        if end > ts[-1]:
            break
        j0 = i + 1
        j1 = next(k for k in range(j0, len(ts)) if ts[k] >= end)
        fut = ps[j0:j1]
        samples.append(
            {
                "score": scores[i],
                "chg": (sum(fut) / len(fut) / ps[i] - 1) * 100,  # 이후 60일 평균가 대비
                "higher": sum(1 for x in fut if x > ps[i]) / len(fut),  # 이후 60일 중 지금보다 비쌌던 비율
            }
        )
    buckets = []
    for lo, hi, name in BUCKETS:
        grp = [s for s in samples if lo <= s["score"] < hi]
        if not grp:
            buckets.append({"name": name, "n": 0})
            continue
        buckets.append(
            {
                "name": name,
                "n": len(grp),
                "future_chg_pct": round(sum(s["chg"] for s in grp) / len(grp), 2),
                "later_higher_pct": round(sum(s["higher"] for s in grp) / len(grp) * 100, 0),
            }
        )

    # ------------------------------------------------------------ 2. 전략 비교
    months: "OrderedDict[str, list[int]]" = OrderedDict()
    for i in range(first, len(ts)):
        months.setdefault(month_key(ts[i]), []).append(i)
    keys = list(months)[1:-1]  # 시작 달(부분)과 진행 중인 이번 달 제외
    month_avg = {mk: sum(ps[i] for i in months[mk]) / len(months[mk]) for mk in keys}
    base = sum(month_avg.values()) / len(month_avg)  # 매월 평균가로 꾸준히 샀을 때 평균 단가

    def two_up(i: int) -> bool:
        if i < 2 or not (ps[i] > ps[i - 1] > ps[i - 2]):
            return False
        m = scorer._start(i - 2, 2 * DAY)
        return ps[i - 2] <= min(ps[m : i - 1])

    def run_monthly(rule, fallback_first: bool = False) -> tuple[float, int]:
        """그 달에 rule 이 처음 참인 시점에 환전. 신호가 없으면 1일(fallback_first) 또는 월말."""
        cost, fired = [], 0
        for mk in keys:
            idx = months[mk]
            hit = None if rule is None else next((i for i in idx if rule(i)), None)
            fired += hit is not None
            buy = hit if hit is not None else (idx[0] if (rule is None or fallback_first) else idx[-1])
            cost.append(ps[buy])
        return sum(cost) / len(cost), fired

    def run_split(thr: float = 65) -> tuple[float, int]:
        """분할 환전: 매월 1일에 절반, 나머지 절반은 점수가 thr 이상인 첫 시점(없으면 월말)."""
        cost, fired = [], 0
        for mk in keys:
            idx = months[mk]
            hit = next((i for i in idx if scores[i] >= thr), None)
            fired += hit is not None
            cost.append(0.5 * ps[idx[0]] + 0.5 * ps[hit if hit is not None else idx[-1]])
        return sum(cost) / len(cost), fired

    def run_prebuy(tiers: list[tuple[float, int]]) -> tuple[float, int]:
        """tiers: [(점수 기준, 그 신호에서 채울 최대 보유 개월 수)] 높은 기준부터."""
        gates = [(SignalGate(thr, cfg["alert_rearm_below"]), cap) for thr, cap in tiers]
        bought, spent, extra_buys = 0, 0.0, 0
        for m, mk in enumerate(keys, start=1):
            idx = months[mk]
            if bought < m:  # 이번 달 치가 없으면 1일에 환전
                spent += ps[idx[0]] * (m - bought)
                bought = m
            for i in idx:
                for gate, cap in gates:
                    if gate.step(ts[i], scores[i]):
                        target = m + cap - 1
                        if target > bought:
                            spent += ps[i] * (target - bought)
                            bought = target
                            extra_buys += 1
                        break
        return spent / bought, extra_buys

    n = len(keys)
    strat = OrderedDict()
    strat["avg"] = ("매월 평균가로 분산 매수 (기준)", base, "")
    strat["first_day"] = ("매월 1일에 환전", run_monthly(None)[0], "")
    u, f = run_monthly(two_up)
    strat["two_up"] = ("저점 후 2연속 상승 (질문하신 규칙)", u, f"신호 {f}/{n}개월")
    u, f = run_monthly(lambda i: scores[i] >= 65)
    strat["score65"] = ("65점↑ 첫 시점 (없으면 월말)", u, f"신호 {f}/{n}개월")
    u, f = run_monthly(lambda i: scores[i] >= 80)
    strat["score80"] = ("80점↑ 첫 시점 (없으면 월말)", u, f"신호 {f}/{n}개월")
    u, f = run_split()
    strat["split"] = ("1일에 절반 + 65점↑ 때 절반 (없으면 월말)", u, f"신호 {f}/{n}개월")
    u, f = run_prebuy([(80, 3)])
    strat["pre80"] = ("80점↑ 신호에 최대 3개월치 미리 환전", u, f"미리 환전 {f}회")

    summary = []
    for key, (name, unit, note) in strat.items():
        diff = (unit / base - 1) * 100
        summary.append(
            {
                "key": key,
                "name": name,
                "unit_price": round(unit, 2),
                "vs_avg_pct": round(diff, 2),
                "krw_per_1000gbp": round((base - unit) * 1000),
                "note": note,
            }
        )

    # ------------------------------------------------------------ 3. 일간 점수 (하루 안 타이밍)
    dthr = cfg.get("daily_alert_threshold", 85)
    dsc = [None] * len(ts)
    for i in range(len(ts)):
        s = scorer.daily_score(i)
        dsc[i] = s["total"] if s else None
    by_day: "OrderedDict[str, list[int]]" = OrderedDict()
    for i in range(len(ts)):
        if dsc[i] is not None:
            by_day.setdefault(datetime.fromtimestamp(ts[i], KST).strftime("%Y-%m-%d"), []).append(i)
    d_diffs, d_hit = [], 0
    for idx in by_day.values():
        if len(idx) < 18:  # 주말 등 데이터가 적은 날 제외
            continue
        avg = sum(ps[i] for i in idx) / len(idx)
        hit = next((i for i in idx if dsc[i] >= dthr), None)
        d_hit += hit is not None
        buy = hit if hit is not None else idx[-1]
        d_diffs.append((ps[buy] / avg - 1) * 100)
    d_mean = sum(d_diffs) / len(d_diffs)
    d_sd = (sum((x - d_mean) ** 2 for x in d_diffs) / (len(d_diffs) - 1)) ** 0.5
    # 점수 구간별: 그 시각에 산 가격이 이후 24시간보다 쌌던 비율
    d_buckets = []
    for lo, hi, name in [(dthr, 101, f"{dthr}점 이상"), (65, dthr, f"65~{dthr - 1}점"), (45, 65, "45~64점"), (0, 45, "45점 미만")]:
        hs = []
        for i in range(len(ts)):
            if dsc[i] is None or not (lo <= dsc[i] < hi):
                continue
            j = bisect_right(ts, ts[i] + DAY)
            fut = ps[i + 1 : j]
            if len(fut) >= 12 and ts[i] + DAY <= ts[-1]:
                hs.append(sum(x > ps[i] for x in fut) / len(fut))
        d_buckets.append({"name": name, "n": len(hs), "later_higher_pct": round(sum(hs) / len(hs) * 100, 1) if hs else None})
    daily = {
        "threshold": dthr,
        "days": len(d_diffs),
        "signal_days": d_hit,
        "vs_day_avg_pct": round(d_mean, 3),
        "stderr_pct": round(d_sd / len(d_diffs) ** 0.5, 3),
        "krw_per_1000gbp": round(-d_mean / 100 * 1000 * base),
        "buckets": d_buckets,
    }

    out = {
        "generated_at": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "daily": daily,
        "period": f"{keys[0]} ~ {keys[-1]}",
        "months": len(keys),
        "forward_days": FORWARD_DAYS,
        "buckets": buckets,
        "samples": len(samples),
        "summary": summary,
    }
    (storage.ROOT / "docs").mkdir(exist_ok=True)
    (storage.ROOT / "docs" / "backtest.js").write_text(
        "window.FX_BACKTEST = " + json.dumps(out, ensure_ascii=False, separators=(",", ":")) + ";\n",
        encoding="utf-8",
    )

    print(f"[1] 점수 구간별 이후 {FORWARD_DAYS}일 ({len(samples)}일 표본)")
    for b in buckets:
        if b["n"]:
            print(f"  {b['name']:<8} {b['n']:>4}일  이후 평균가 {b['future_chg_pct']:+6.2f}%  이후 더 비쌌던 비율 {b['later_higher_pct']:.0f}%")
    print(f"[2] 전략 비교 {out['period']} ({out['months']}개월, 기준 단가 {base:,.2f}원)")
    for s in summary:
        print(f"  {s['name']:<30} {s['unit_price']:>9,.2f}원  {s['vs_avg_pct']:+6.2f}%  £1,000당 {s['krw_per_1000gbp']:>+8,}원  {s['note']}")
    print(f"[3] 일간 점수 {dthr}점↑ 첫 시각에 환전: 그날 평균 대비 {daily['vs_day_avg_pct']:+.3f}% ± {daily['stderr_pct']:.3f} "
          f"(£1,000당 {daily['krw_per_1000gbp']:+,}원) · {daily['days']}일 중 신호 {daily['signal_days']}일")
    for b in d_buckets:
        print(f"    {b['name']:<10} {b['n']:>6}시간  이후 24h가 더 비쌌던 비율 {b['later_higher_pct']}%")


if __name__ == "__main__":
    main()
