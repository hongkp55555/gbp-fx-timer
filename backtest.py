"""매수 타이밍 전략 백테스트.

'매달 한 번 환전해야 한다'는 상황을 가정하고, 지난 기간의 매달마다 각 전략이
언제 환전했을지 시뮬레이션해서 그 달 평균 환율보다 얼마나 싸게 샀는지 비교한다.
신호가 그 달에 한 번도 안 나오면 월말에 환전한 것으로 친다.

  python backtest.py     # data/rates.csv 로 계산하고 docs/backtest.js 를 만든다
"""
from __future__ import annotations

import json
from collections import OrderedDict
from datetime import datetime, timedelta, timezone

from fx import storage
from fx.scoring import DAY, Scorer

KST = timezone(timedelta(hours=9))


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

    months: "OrderedDict[str, list[int]]" = OrderedDict()
    for i, t in enumerate(ts):
        months.setdefault(month_key(t), []).append(i)

    def pos30(i: int) -> float:
        j = scorer._start(i, 30 * DAY)
        w = ps[j : i + 1]
        hi, lo = max(w), min(w)
        return (hi - ps[i]) / (hi - lo) if hi > lo else 0.5

    def two_up_after_low(i: int, strict: bool) -> bool:
        """질문하신 규칙: 48시간 저점을 찍은 뒤 두 시간 연속 상승."""
        if i < 2 or not (ps[i] > ps[i - 1] > ps[i - 2]):
            return False
        m = scorer._start(i - 2, 2 * DAY)
        if ps[i - 2] > min(ps[m : i - 1]):
            return False
        return pos30(i - 2) >= 0.8 if strict else True

    strategies = OrderedDict(
        [
            ("first_day", ("매월 1일에 바로 환전", None)),
            ("two_up", ("저점 후 2연속 상승 (질문하신 규칙)", lambda i: two_up_after_low(i, False))),
            ("two_up_strict", ("2연속 상승 + 저점이 30일 하위 20%", lambda i: two_up_after_low(i, True))),
            ("score70", ("점수 70점 이상 첫 시점", lambda i: scores[i] is not None and scores[i] >= 70)),
            ("score80", ("점수 80점 이상 첫 시점 (알림 기준)", lambda i: scores[i] is not None and scores[i] >= 80)),
        ]
    )

    rows = []
    keys = list(months)
    for mk in keys[1:-1]:  # 첫 달(점수 계산용 과거 데이터 부족)과 진행 중인 이번 달은 제외
        idx = [i for i in months[mk] if scores[i] is not None]
        if len(idx) < 200:
            continue
        avg = sum(ps[i] for i in idx) / len(idx)
        row = {"month": mk, "avg": round(avg, 2), "min": min(ps[i] for i in idx), "max": max(ps[i] for i in idx)}
        for key, (_, rule) in strategies.items():
            if rule is None:
                buy_i, fired = idx[0], True
            else:
                buy_i = next((i for i in idx if rule(i)), None)
                fired = buy_i is not None
                if not fired:
                    buy_i = idx[-1]
            row[key] = {
                "rate": ps[buy_i],
                "t": ts[buy_i],
                "fired": fired,
                "day": datetime.fromtimestamp(ts[buy_i], KST).day,
                "vs_avg_pct": round((ps[buy_i] - avg) / avg * 100, 3),
            }
        rows.append(row)

    summary = []
    for key, (name, _) in strategies.items():
        diffs = [r[key]["vs_avg_pct"] for r in rows]
        if not diffs:
            continue
        mean = sum(diffs) / len(diffs)
        sd = (sum((d - mean) ** 2 for d in diffs) / max(len(diffs) - 1, 1)) ** 0.5
        wins = sum(1 for d in diffs if d < 0)
        days = sorted(r[key]["day"] for r in rows)
        summary.append(
            {
                "key": key,
                "name": name,
                "fired_months": sum(1 for r in rows if r[key]["fired"]),
                "median_day": days[len(days) // 2],
                "stderr_pct": round(sd / len(diffs) ** 0.5, 3),
                "avg_vs_month_avg_pct": round(mean, 3),
                "win_rate": round(wins / len(diffs) * 100, 1),
                "krw_per_1000gbp": round(-mean / 100 * 1000 * (sum(r["avg"] for r in rows) / len(rows))),
                "worst_pct": round(max(diffs), 3),
            }
        )

    best_possible = (
        sum((r["min"] - r["avg"]) / r["avg"] * 100 for r in rows) / len(rows) if rows else 0
    )
    out = {
        "generated_at": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "months": len(rows),
        "period": f"{rows[0]['month']} ~ {rows[-1]['month']}" if rows else "",
        "summary": summary,
        "best_possible_pct": round(best_possible, 3),
        "rows": rows,
    }
    (storage.ROOT / "docs").mkdir(exist_ok=True)
    (storage.ROOT / "docs" / "backtest.js").write_text(
        "window.FX_BACKTEST = " + json.dumps(out, ensure_ascii=False, separators=(",", ":")) + ";\n",
        encoding="utf-8",
    )

    print(f"백테스트 기간: {out['period']} ({out['months']}개월)")
    print(f"{'전략':<34}{'월평균 대비':>10}{'±오차':>8}{'승률':>7}{'£1,000당':>11}{'최악':>9}{'신호 발생':>9}{'중앙 매수일':>8}")
    for s in summary:
        print(
            f"{s['name']:<34}{s['avg_vs_month_avg_pct']:>+9.2f}%{s['stderr_pct']:>7.2f}%{s['win_rate']:>6.0f}%"
            f"{s['krw_per_1000gbp']:>10,}원{s['worst_pct']:>+8.2f}%{s['fired_months']:>6}/{len(rows)}{s['median_day']:>7}일"
        )
    print(f"(참고: 매달 최저점에 샀다면 {best_possible:+.2f}% — 현실적으로 불가능한 상한)")


if __name__ == "__main__":
    main()
