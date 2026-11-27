"""CSV/JSON 저장소. 데이터는 계속 쌓이며 GitHub 저장소에 커밋된다."""
from __future__ import annotations

import csv
import json
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DATA = ROOT / "data"
RATES_CSV = DATA / "rates.csv"
HANA_CSV = DATA / "hana.csv"
STATE_JSON = DATA / "alert_state.json"

HANA_FIELDS = ["fetched_at", "notice_time", "round", "base", "cash_buy", "send"]


def iso(ts: int) -> str:
    return datetime.fromtimestamp(ts, tz=timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def parse_iso(s: str) -> int:
    return int(datetime.strptime(s, "%Y-%m-%dT%H:%M:%SZ").replace(tzinfo=timezone.utc).timestamp())


def load_rates() -> dict[int, float]:
    if not RATES_CSV.exists():
        return {}
    out: dict[int, float] = {}
    with RATES_CSV.open(encoding="utf-8", newline="") as f:
        for row in csv.DictReader(f):
            out[parse_iso(row["time_utc"])] = float(row["rate"])
    return out


def save_rates(rates: dict[int, float]) -> None:
    DATA.mkdir(exist_ok=True)
    with RATES_CSV.open("w", encoding="utf-8", newline="") as f:
        w = csv.writer(f)
        w.writerow(["time_utc", "rate"])
        for ts in sorted(rates):
            w.writerow([iso(ts), rates[ts]])


def append_hana(row: dict) -> None:
    DATA.mkdir(exist_ok=True)
    new = not HANA_CSV.exists()
    with HANA_CSV.open("a", encoding="utf-8", newline="") as f:
        w = csv.DictWriter(f, fieldnames=HANA_FIELDS)
        if new:
            w.writeheader()
        w.writerow({k: row.get(k, "") for k in HANA_FIELDS})


def load_hana() -> list[dict]:
    if not HANA_CSV.exists():
        return []
    with HANA_CSV.open(encoding="utf-8", newline="") as f:
        return list(csv.DictReader(f))


def load_state() -> dict:
    if STATE_JSON.exists():
        return json.loads(STATE_JSON.read_text(encoding="utf-8"))
    return {}


def save_state(state: dict) -> None:
    DATA.mkdir(exist_ok=True)
    STATE_JSON.write_text(json.dumps(state, ensure_ascii=False, indent=2), encoding="utf-8")
