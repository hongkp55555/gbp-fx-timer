"""매시간 실행: 환율 수집 → 저장 → 점수 계산 → 대시보드 데이터 생성 → 필요하면 메일 발송.

사용법:
  python collect.py               # 일반 실행 (GitHub Actions 가 매시간 실행)
  python collect.py --no-email    # 메일 없이 실행
  python collect.py --test-email  # 점수와 상관없이 테스트 메일 1통 발송
"""
from __future__ import annotations

import argparse
import bisect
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


def build_snapshot(cfg: dict, rates: dict[int, float], hana_now: dict | None, recent: dict | None = None) -> dict:
    ts = sorted(rates)
    ps = [rates[t] for t in ts]
    scorer = Scorer(ts, ps, cfg)
    last = len(ts) - 1
    now_score = scorer.score(last, detail=True)
    if now_score is None:
        raise SystemExit("데이터가 부족해 점수를 계산할 수 없습니다 (최소 5일치 필요).")

    intraday = scorer.daily_score(last, detail=True)

    start = scorer._start(last, cfg["chart_days"] * DAY)
    series_t, series_p, series_s, series_d = [], [], [], []
    signals = []
    thr = cfg["alert_threshold"]
    gate = notify.SignalGate(thr, cfg["alert_rearm_below"])
    for i in range(start, last + 1):
        s = scorer.score(i)
        val = s["total"] if s else None
        ds = scorer.daily_score(i)
        series_t.append(ts[i])
        series_p.append(ps[i])
        series_s.append(val)
        series_d.append(ds["total"] if ds else None)
        if val is not None and gate.step(ts[i], val):
            signals.append({"t": ts[i], "p": ps[i], "score": val})

    # 한 달 전 · 하루 전 · 1시간 전 · 5분 전 시세 (실시간 시세 시각 기준)
    rec = recent or {}
    live = rec.get("live") or {"t": ts[last], "p": ps[last]}

    def before(sec: int) -> dict | None:
        """live 시각보다 sec 초 전에 가장 가까운 시세. 1시간 봉의 종가는 그 시간이 끝나는 시점(시작+1시간)의 값이다."""
        target = live["t"] - sec
        k = bisect.bisect_left(ts, target - 3600)
        best = None
        for j in (k - 1, k, k + 1):
            if 0 <= j < last:  # 마지막 봉은 진행 중(실시간 값)이라 제외
                end = ts[j] + 3600
                if best is None or abs(end - target) < abs(ts[best] + 3600 - target):
                    best = j
        return {"t": ts[best] + 3600, "p": ps[best]} if best is not None else None

    recent_out = {"live": live, "m5": rec.get("m5"), "h1": before(3600), "d1": before(DAY), "mo1": before(30 * DAY)}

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
        "intraday": intraday,
        "daily_threshold": cfg.get("daily_alert_threshold", 85),
        "recent": recent_out,
        "hana": hana_now,
        "series": {"t": series_t, "p": series_p, "score": series_s, "dscore": series_d},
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


def follow_up_due(cfg: dict, armed: bool, market_open: bool, score: float, rate: float, last: dict) -> bool:
    """월간 알림 후속: 이미 알림을 보낸 상태(armed=False)에서 점수가 기준 이상으로 유지되고,
    시세가 지난 알림 때보다 alert_further_drop_pct(%) 이상 더 싸졌으면 True. 하루 한 번까지."""
    pct = cfg.get("alert_further_drop_pct", 0)
    if armed or not market_open or not pct or not last.get("rate"):
        return False
    if score < cfg["alert_threshold"] or last.get("date") == notify.kst_date():
        return False
    return rate <= last["rate"] * (1 - pct / 100)


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--no-email", action="store_true")
    ap.add_argument("--test-email", action="store_true")
    args = ap.parse_args()

    cfg = load_config()
    rates = update_rates(cfg)
    hana = update_hana(cfg)
    recent = sources.fetch_yahoo_recent(cfg["yahoo_symbol"])
    snap = build_snapshot(cfg, rates, hana, recent)
    sc, ds = snap["score"], snap["intraday"] or {"total": 0, "label": "–"}
    print(f"[score] 월간 {sc['total']} ({sc['label']}) · 일간 {ds['total']} ({ds['label']}) · 1 GBP = {snap['latest']['rate']:,.2f}원")

    state = storage.load_state()
    now = datetime.now(timezone.utc)
    now_iso = now.strftime("%Y-%m-%dT%H:%M:%SZ")
    state.setdefault("live_since", now_iso)  # 실시간 감시를 시작한 시각 (이전 점수는 과거 데이터로 재계산한 값)
    # 시세가 2시간 넘게 멈춰 있으면(주말 휴장 등) 일간 알림은 보내지 않는다
    market_open = now.timestamp() - snap["recent"]["live"]["t"] < 2 * 3600

    subs, sub_err = notify.fetch_subscribers(cfg.get("subscribe_api_url") or None)
    if sub_err:
        print(f"[subs] {sub_err}")
    errors = [sub_err] if sub_err else []

    def send(kind: str, subject: str | None = None, admins_only: bool = False) -> bool:
        to = notify.audience(kind, [] if admins_only else subs)
        try:
            return notify.send_alert(snap, kind=kind, to=to, subject=subject, errors=errors) > 0
        except Exception as exc:  # 앱 비밀번호 만료, Gmail 일시 오류 등 — 실행은 멈추지 않고 기록
            print(f"[mail] 발송 실패: {exc}")
            errors.append(f"메일 발송 실패: {type(exc).__name__}: {str(exc)[:150]}")
            return False

    if args.test_email:
        send("monthly", subject=f"[테스트] 환전 알림 메일 설정 확인 · 월간 {sc['total']:.0f}점 · 일간 {ds['total']:.0f}점", admins_only=True)
    elif not args.no_email:
        # 월간 알림: 80점↑ 한 번, 60점 아래로 내려가거나 새 달이면 다시
        gate = notify.SignalGate(cfg["alert_threshold"], cfg["alert_rearm_below"],
                                 armed=state.get("armed", True), last_month=state.get("last_alert", {}).get("date", "")[:7])
        rate_now = snap["latest"]["rate"]
        last = state.get("last_alert") or {}
        if gate.step(snap["latest"]["t"], sc["total"]):
            if send("monthly"):
                state["last_alert"] = {"date": notify.kst_date(), "t": snap["latest"]["t"], "score": sc["total"], "rate": rate_now}
            else:
                gate.armed = True
        elif follow_up_due(cfg, gate.armed, market_open, sc["total"], rate_now, last):
            # 알림 뒤에도 점수가 계속 높은데 시세가 지난 알림보다 더 내려간 경우: 한 번 더 알린다
            drop = (1 - rate_now / last["rate"]) * 100
            subj = (f"[환전 알림] 지난 알림({last['date'][5:].replace('-', '/')})보다 {drop:.1f}% 더 내려갔습니다"
                    f" · 1파운드 {rate_now:,.0f}원 · 월간 {sc['total']:.0f}점")
            if send("monthly", subject=subj):
                state["last_alert"] = {"date": notify.kst_date(), "t": snap["latest"]["t"], "score": sc["total"],
                                       "rate": rate_now, "follow_up": True}
        state["armed"] = gate.armed
        # 일간 알림: 한국 날짜 기준 하루 한 번, 시장이 열려 있을 때만
        today = notify.kst_date()
        if market_open and snap["intraday"] and ds["total"] >= cfg.get("daily_alert_threshold", 85) \
                and state.get("daily_last_alert", {}).get("date") != today:
            if send("daily"):
                state["daily_last_alert"] = {"date": today, "t": snap["latest"]["t"], "score": ds["total"], "rate": snap["latest"]["rate"]}
        for key, val in (("live_max", sc["total"]), ("daily_live_max", ds["total"])):
            if market_open and val > state.get(key, {}).get("score", -1):
                state[key] = {"score": val, "t": snap["latest"]["t"]}
        state["last_score"] = sc["total"]
        if errors:
            state["last_error"] = {"at": now_iso, "message": " / ".join(errors)}
        else:
            state.pop("last_error", None)

    snap["alert"] = {
        "threshold": cfg["alert_threshold"],
        "daily_threshold": cfg.get("daily_alert_threshold", 85),
        "rearm_below": cfg["alert_rearm_below"],
        "armed": state.get("armed", True),
        "live_since": state["live_since"],
        "live_max": state.get("live_max"),
        "daily_live_max": state.get("daily_live_max"),
        "last_alert": state.get("last_alert"),
        "daily_last_alert": state.get("daily_last_alert"),
        "last_error": state.get("last_error"),
        "subscribe_api": cfg.get("subscribe_api_url", ""),
        # 공개 페이지라 주소는 내보내지 않고 인원수만
        "audience": {
            "admins": len(notify.recipients()),
            "monthly": sum(1 for s in subs if s.get("monthly")),
            "daily": sum(1 for s in subs if s.get("daily")),
            "subscribers": len(subs),
        },
    }
    snap["market_open"] = market_open
    snap["repo"] = os.environ.get("GITHUB_REPOSITORY", "")
    write_dashboard_data(snap)
    if not args.no_email:
        storage.save_state(state)


if __name__ == "__main__":
    main()
