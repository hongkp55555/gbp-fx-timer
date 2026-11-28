"""매시간 실행: 환율 수집 → 저장 → 점수 계산 → 대시보드 데이터 생성 → 필요하면 메일 발송.

사용법:
  python collect.py               # 일반 실행 (GitHub Actions 가 매시간 실행)
  python collect.py --no-email    # 메일 없이 실행
  python collect.py --test-email  # 점수와 상관없이 테스트 메일 1통 발송
"""
from __future__ import annotations

import argparse
import json
import os
from datetime import datetime, timezone

from fx import notify, sources, storage
from fx.scoring import DAY, Scorer

DOCS = storage.ROOT / "docs"


def load_config() -> dict:
    return json.loads((storage.ROOT / "config.json").read_text(encoding="utf-8"))


def update_rates(cfg: dict) -> dict[int, float]:
    rates = storage.load_rates()
    # 처음 실행이거나 데이터가 적으면 과거 데이터를 한 번에 채운다 (최대 2년).
    ranges = ["730d", "60d"] if len(rates) < 24 * 20 else ["5d"]
    for r in ranges:
        try:
            fresh = sources.fetch_yahoo_hourly(cfg["yahoo_symbol"], r)
            print(f"[yahoo] range={r} → {len(fresh)}개 시점")
            rates.update(fresh)
            break
        except Exception as exc:
            print(f"[yahoo] range={r} 실패: {exc}")
    storage.save_rates(rates)
    return rates


def update_hana(cfg: dict) -> dict | None:
    row = sources.fetch_hana_notice(cfg["naver_code"])
    if row:
        storage.append_hana(row)
        print(f"[hana] 매매기준율 {row['base']} / 현찰 살 때 {row['cash_buy']} / 송금 {row['send']}")
    return row


def daily_closes(ts: list[int], ps: list[float]) -> tuple[list[int], list[float]]:
    by_day: dict[str, tuple[int, float]] = {}
    for t, p in zip(ts, ps):
        by_day[notify.kst_date(t)] = (t, p)
    pairs = sorted(by_day.values())
    return [t for t, _ in pairs], [p for _, p in pairs]


def build_snapshot(cfg: dict, rates: dict[int, float], hana_now: dict | None) -> dict:
    ts = sorted(rates)
    ps = [rates[t] for t in ts]
    scorer = Scorer(ts, ps, cfg)
    last = len(ts) - 1
    now_score = scorer.score(last, detail=True)
    if now_score is None:
        raise SystemExit("데이터가 부족해 점수를 계산할 수 없습니다 (최소 5일치 필요).")

    start = scorer._start(last, cfg["chart_days"] * DAY)
    series_t, series_p, series_s = [], [], []
    signals = []
    thr = cfg["alert_threshold"]
    gate = notify.SignalGate(thr, cfg["alert_rearm_below"])
    for i in range(start, last + 1):
        s = scorer.score(i)
        val = s["total"] if s else None
        series_t.append(ts[i])
        series_p.append(ps[i])
        series_s.append(val)
        if val is not None and gate.step(ts[i], val):
            signals.append({"t": ts[i], "p": ps[i], "score": val})

    dt, dp = daily_closes(ts, ps)

    # 하나은행 고시환율 이력 (회차가 바뀐 것만)
    hana_hist, seen = [], set()
    for row in storage.load_hana():
        key = (row["notice_time"], row["round"])
        if key in seen or not row.get("cash_buy"):
            continue
        seen.add(key)
        try:
            t = int(datetime.fromisoformat(row["notice_time"]).timestamp())
        except ValueError:
            continue
        if t >= ts[start]:
            hana_hist.append({"t": t, "base": float(row["base"]), "cash_buy": float(row["cash_buy"]), "send": float(row["send"] or 0)})

    if hana_now is None:
        rows = storage.load_hana()
        hana_now = rows[-1] if rows else None
        if hana_now:
            for k in ("base", "cash_buy", "send"):
                hana_now[k] = float(hana_now[k]) if hana_now.get(k) else None

    return {
        "generated_at": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "pair": cfg["pair"],
        "threshold": thr,
        "latest": {"t": ts[last], "rate": ps[last]},
        "score": now_score,
        "hana": hana_now,
        "series": {"t": series_t, "p": series_p, "score": series_s},
        "daily": {"t": dt, "p": dp},
        "hana_history": hana_hist,
        "signals": signals,
        "data_points": len(ts),
        "first_t": ts[0],
        "toss": cfg.get("toss", {}),
    }


def write_dashboard_data(snapshot: dict) -> None:
    DOCS.mkdir(exist_ok=True)
    payload = json.dumps(snapshot, ensure_ascii=False, separators=(",", ":"))
    # data.js 로 내보내면 파일을 더블클릭해서 열어도(file://) 대시보드가 동작한다.
    (DOCS / "data.js").write_text(f"window.FX_DATA = {payload};\n", encoding="utf-8")


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--no-email", action="store_true")
    ap.add_argument("--test-email", action="store_true")
    args = ap.parse_args()

    cfg = load_config()
    rates = update_rates(cfg)
    hana = update_hana(cfg)
    snap = build_snapshot(cfg, rates, hana)
    sc = snap["score"]
    print(f"[score] {sc['total']} / 100 · {sc['label']} · 1 GBP = {snap['latest']['rate']:,.2f}원")

    state = storage.load_state()
    now_iso = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    state.setdefault("live_since", now_iso)  # 실시간 감시를 시작한 시각 (이전 점수는 과거 데이터로 재계산한 값)

    if args.test_email:
        _send(snap, state, now_iso, subject=f"[테스트] 환전 알림 메일 설정 확인 · 현재 {sc['total']:.0f}점")
    elif not args.no_email:
        gate = notify.SignalGate(
            cfg["alert_threshold"], cfg["alert_rearm_below"],
            armed=state.get("armed", True), last_month=state.get("last_alert", {}).get("date", "")[:7],
        )
        fire = gate.step(snap["latest"]["t"], sc["total"])
        if fire:
            if _send(snap, state, now_iso):
                state["last_alert"] = {"date": notify.kst_date(), "t": snap["latest"]["t"], "score": sc["total"], "rate": snap["latest"]["rate"]}
            else:
                gate.armed = True  # 메일 설정이 안 됐거나 실패하면 다음 실행 때 다시 시도
        state["armed"] = gate.armed
        state["last_score"] = sc["total"]
        lm = state.get("live_max", {})
        if sc["total"] > lm.get("score", -1):
            state["live_max"] = {"score": sc["total"], "t": snap["latest"]["t"]}

    snap["alert"] = {
        "threshold": cfg["alert_threshold"],
        "rearm_below": cfg["alert_rearm_below"],
        "armed": state.get("armed", True),
        "live_since": state["live_since"],
        "live_max": state.get("live_max"),
        "last_alert": state.get("last_alert"),
        "last_error": state.get("last_error"),
        "recipients": notify.masked_recipients(),
    }
    snap["repo"] = os.environ.get("GITHUB_REPOSITORY", "")
    write_dashboard_data(snap)
    if not args.no_email:
        storage.save_state(state)


def _send(snap: dict, state: dict, now_iso: str, subject: str | None = None) -> bool:
    """메일 발송. 실패해도 프로그램은 멈추지 않고 오류를 기록해 대시보드에 보여준다."""
    try:
        ok = notify.send_alert(snap, subject=subject)
    except Exception as exc:  # 앱 비밀번호 만료, Gmail 일시 오류 등
        print(f"[mail] 발송 실패: {exc}")
        state["last_error"] = {"at": now_iso, "message": f"{type(exc).__name__}: {str(exc)[:200]}"}
        return False
    if ok:
        state.pop("last_error", None)
    return ok


if __name__ == "__main__":
    main()
