"""환율 데이터 수집: Yahoo Finance(시간 단위 시세) + 네이버 금융(하나은행 고시환율)."""
from __future__ import annotations

import json
import urllib.request
from datetime import datetime, timezone

UA = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
    "(KHTML, like Gecko) Chrome/130.0 Safari/537.36"
)


def _get_json(url: str, timeout: int = 20):
    req = urllib.request.Request(url, headers={"User-Agent": UA, "Accept": "application/json"})
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return json.loads(resp.read().decode("utf-8"))


def fetch_yahoo_hourly(symbol: str, range_: str = "5d") -> dict[int, float]:
    """Yahoo 1시간 봉 종가를 {시각(UTC, 정시 epoch초): 환율} 으로 반환.

    마지막 봉은 진행 중인 시간이라 실시간 시세(regularMarketPrice)로 덮어쓴다.
    """
    url = (
        f"https://query1.finance.yahoo.com/v8/finance/chart/{symbol}"
        f"?interval=1h&range={range_}"
    )
    data = _get_json(url)
    result = data["chart"]["result"][0]
    stamps = result.get("timestamp") or []
    closes = result["indicators"]["quote"][0].get("close") or []

    out: dict[int, float] = {}
    for ts, px in zip(stamps, closes):
        if px is None:
            continue
        out[ts - ts % 3600] = round(float(px), 4)

    live = result.get("meta", {}).get("regularMarketPrice")
    live_ts = result.get("meta", {}).get("regularMarketTime")
    if live and live_ts:
        out[live_ts - live_ts % 3600] = round(float(live), 4)
    return out


def fetch_yahoo_recent(symbol: str) -> dict | None:
    """수집 시점의 실시간 시세와 그 5분 전 시세 (Yahoo 5분 봉).

    외환 1분 봉은 실제로 5분 간격으로만 값이 있어서 5분 봉을 쓴다.
    반환: {"live": {"t", "p"}, "m5": {"t", "p"}}
    """
    try:
        data = _get_json(f"https://query1.finance.yahoo.com/v8/finance/chart/{symbol}?interval=5m&range=1d")
        res = data["chart"]["result"][0]
        pts = [(t, float(c)) for t, c in zip(res.get("timestamp") or [], res["indicators"]["quote"][0].get("close") or []) if c is not None]
        meta = res.get("meta", {})
        live_t = meta.get("regularMarketTime") or (pts[-1][0] if pts else None)
        live_p = meta.get("regularMarketPrice") or (pts[-1][1] if pts else None)
        if not (live_t and live_p and pts):
            return None
        # 실시간 시각보다 5분 전에 가장 가까운 5분 봉 (실시간 값 자체는 제외)
        cands = [pt for pt in pts if pt[0] < live_t - 60]
        m5 = min(cands, key=lambda pt: abs(pt[0] - (live_t - 300))) if cands else None
        return {
            "live": {"t": int(live_t), "p": round(float(live_p), 4)},
            "m5": {"t": int(m5[0]), "p": round(m5[1], 4)} if m5 else None,
        }
    except Exception as exc:
        print(f"[yahoo 5m] 실패: {exc}")
        return None


def _num(s) -> float | None:
    if s in (None, ""):
        return None
    return float(str(s).replace(",", ""))


def fetch_hana_notice(code: str) -> dict | None:
    """네이버 금융에 올라오는 하나은행 고시환율 (매매기준율, 현찰 살 때, 송금 보낼 때).

    비공식 엔드포인트라 형식이 바뀌면 None 을 반환한다. 점수 계산에는 쓰지 않는다.
    """
    try:
        info = _get_json(f"https://api.stock.naver.com/marketindex/exchange/{code}")
        prices = _get_json(
            f"https://api.stock.naver.com/marketindex/exchange/{code}/prices?page=1&pageSize=1"
        )
    except Exception as exc:  # 네트워크 오류, 형식 변경 등
        print(f"[hana] 수집 실패: {exc}")
        return None

    ex = info.get("exchangeInfo", {})
    today = prices[0] if prices else {}
    base = _num(ex.get("closePrice")) or _num(today.get("closePrice"))
    if base is None:
        return None

    # 현찰/송금 환율은 일별 표에만 있으므로, 같은 날의 스프레드 비율을 최신 매매기준율에 적용한다.
    day_base = _num(today.get("closePrice"))
    cash_buy = _num(today.get("cashBuyValue"))
    send = _num(today.get("sendValue"))
    if day_base and cash_buy:
        cash_buy = round(base * cash_buy / day_base, 2)
    if day_base and send:
        send = round(base * send / day_base, 2)

    return {
        "fetched_at": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "notice_time": ex.get("localTradedAt", ""),
        "round": ex.get("degreeCount", ""),
        "base": base,
        "cash_buy": cash_buy,
        "send": send,
    }
