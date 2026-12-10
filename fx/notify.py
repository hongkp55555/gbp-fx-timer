"""점수가 기준 이상이면 Gmail 로 알림 메일을 보낸다.

필요한 환경변수 (GitHub 저장소 Settings → Secrets 에 등록):
  GMAIL_USER          보내는 Gmail 주소
  GMAIL_APP_PASSWORD  그 계정의 '앱 비밀번호' (16자리, 일반 비밀번호 아님)
  ALERT_TO            받는 주소
  DASHBOARD_URL       (선택) 메일에 넣을 대시보드 주소
"""
from __future__ import annotations

import os
import smtplib
import ssl
from datetime import datetime, timedelta, timezone
from email.mime.multipart import MIMEMultipart
from email.mime.text import MIMEText

KST = timezone(timedelta(hours=9))


def kst_date(ts: int | None = None) -> str:
    dt = datetime.fromtimestamp(ts, KST) if ts else datetime.now(KST)
    return dt.strftime("%Y-%m-%d")


class SignalGate:
    """'환전 기회 한 번에 신호 한 번' 규칙. 대시보드의 초록 점과 메일 알림이 같은 규칙을 쓴다.

    - 점수가 threshold 이상이고 활성 상태면 신호 → 비활성화
    - 점수가 rearm_below 아래로 내려가거나, 한국시간 기준 달이 바뀌면 다시 활성화
      (하락장에서 매일 신호가 나는 것을 막고, 매달 한 번은 환전 기회를 알려주기 위함)
    """

    def __init__(self, threshold: float, rearm_below: float, armed: bool = True, last_month: str = ""):
        self.threshold, self.rearm_below = threshold, rearm_below
        self.armed, self.last_month = armed, last_month

    def step(self, ts: int, score: float) -> bool:
        month = kst_date(ts)[:7]
        if month != self.last_month and self.last_month:
            self.armed = True
        if score < self.rearm_below:
            self.armed = True
        fire = self.armed and score >= self.threshold
        if fire:
            self.armed = False
            self.last_month = month
        return fire


def uk_offset_hours(ts: int) -> int:
    """영국 시차(UTC+0 GMT / UTC+1 BST). 3월 마지막 일요일 01:00 UTC ~ 10월 마지막 일요일 01:00 UTC 가 BST."""
    y = datetime.fromtimestamp(ts, timezone.utc).year

    def last_sunday(month: int) -> datetime:
        d = datetime(y, month + 1, 1, 1, tzinfo=timezone.utc) - timedelta(days=1)
        return d - timedelta(days=(d.weekday() + 1) % 7)

    start, end = last_sunday(3), last_sunday(10)
    return 1 if start.timestamp() <= ts < end.timestamp() else 0


def dual_time(ts: int) -> str:
    """'11/27 23:00 (한국) · 14:00 GMT (영국)'"""
    k = datetime.fromtimestamp(ts, KST)
    off = uk_offset_hours(ts)
    u = datetime.fromtimestamp(ts, timezone(timedelta(hours=off)))
    day = "" if u.date() == k.date() else f"{u.month}/{u.day} "
    return f"{k.month}/{k.day} {k:%H:%M} (한국) · {day}{u:%H:%M} {'BST' if off else 'GMT'} (영국)"


def toss_rates(snapshot: dict) -> dict:
    """토스 적용 환율 추정 — 환전(외화통장)과 해외송금을 따로 계산.

    토스는 환율을 공개 API로 제공하지 않으므로, 하나은행 매매기준율과 송금(전신환) 스프레드를
    기준으로 '매매기준율 + 스프레드 × (1 - 우대율)' 로 계산한다. (대시보드 app.js 와 같은 식)
    """
    cfg = snapshot.get("toss", {})
    hana = snapshot.get("hana") or {}
    if hana.get("base") and hana.get("send"):
        base, spread = hana["base"], hana["send"] - hana["base"]
    else:
        base = snapshot["latest"]["rate"]
        spread = base * cfg.get("fallback_spread_pct", 1.0) / 100
    ex = cfg.get("exchange_pref_pct", 100)
    rm = cfg.get("remit_pref_pct", 50)
    return {
        "base": base,
        "spread": spread,
        "exchange": {"pref": ex, "rate": base + spread * (1 - ex / 100)},
        "remit": {"pref": rm, "rate": base + spread * (1 - rm / 100)},
    }


def _rates_block(snapshot: dict) -> str:
    hana = snapshot.get("hana") or {}
    out = ""
    if hana.get("cash_buy"):
        out += (f"<p style='margin:4px 0;color:#444'>하나은행 현찰 살 때 <b>{hana['cash_buy']:,.2f}원</b>"
                f" · 송금 보낼 때 <b>{hana['send']:,.2f}원</b></p>")
    tr = toss_rates(snapshot)
    tc = snapshot.get("toss", {})
    gbp, krw = tc.get("gbp_amount", 1000), tc.get("krw_amount", 1000000)
    for key, name in (("exchange", "토스 환전"), ("remit", "토스 송금")):
        r = tr[key]
        out += (f"<p style='margin:4px 0;color:#444'>{name} (우대 {r['pref']:.0f}%, 추정) "
                f"<b>£{gbp:,} = {gbp * r['rate']:,.0f}원</b> · <b>{krw:,}원 = £{krw / r['rate']:,.2f}</b></p>")
    return out


def _body(snapshot: dict, kind: str = "monthly", unsub: str | None = None) -> tuple[str, str, str]:
    """(제목, HTML, 텍스트). kind: 'monthly' = 월간 점수 알림, 'daily' = 일간(오늘 중 시점) 알림."""
    m, d = snapshot["score"], snapshot.get("intraday") or {}
    rate = snapshot["latest"]["rate"]
    url = os.environ.get("DASHBOARD_URL", "")
    main = m if kind == "monthly" else d
    title = "월간 점수 · 이번 달 중 오늘이 좋은 날인가" if kind == "monthly" else "일간 점수 · 오늘 중 지금이 좋은 시각인가"
    items = main.get("components") or main.get("items") or []
    rows = "".join(
        f"<tr><td style='padding:4px 12px 4px 0;color:#555'>{c['name']}</td>"
        f"<td style='padding:4px 12px 4px 0'><b>{c['score']:.0f}</b> / {c['max']}</td>"
        f"<td style='padding:4px 0;color:#777;font-size:13px'>{c['detail']}</td></tr>"
        for c in items
    )
    other = (f"일간 점수(오늘 중 지금) {d['total']:.0f}점 · {d['label']}" if kind == "monthly" and d
             else f"월간 점수(이번 달 중 오늘) {m['total']:.0f}점 · {m['label']}")
    best = ""
    if kind == "daily" and d.get("best_hours"):
        best = f"<p style='margin:4px 0;color:#444'>최근 90일 평균으로 싼 편이던 시각(한국): <b>{', '.join(f'{h}시' for h in d['best_hours'])}</b></p>"
    link = f"<p><a href='{url}'>대시보드에서 그래프 보기 →</a></p>" if url else ""
    foot = (f"<p style='color:#999;font-size:12px'>이 알림을 원치 않으면 <a href='{unsub}'>수신 거부</a>를 누르세요.</p>"
            if unsub else "<p style='color:#999;font-size:12px'>관리자 주소(ALERT_TO)로 받는 알림입니다.</p>")
    html = f"""
<div style="font-family:'Apple SD Gothic Neo','Malgun Gothic',sans-serif;max-width:560px">
  <p style="margin:0;color:#888;font-size:13px">GBP 환전 타이밍 · {title}</p>
  <h1 style="margin:4px 0 0;font-size:44px">{main['total']:.0f}<span style="font-size:20px;color:#888"> / 100</span></h1>
  <p style="margin:2px 0 12px;font-size:18px"><b>{main['label']}</b></p>
  <p style="margin:4px 0">현재 시세 <b>1 GBP = {rate:,.2f}원</b></p>
  <p style="margin:4px 0;color:#888;font-size:13px">시세 기준 {dual_time(snapshot['latest']['t'])}</p>
  {_rates_block(snapshot)}
  {best}
  <p style="color:#444">{main['advice']}</p>
  <table style="border-collapse:collapse;margin:8px 0 12px">{rows}</table>
  <p style="margin:4px 0 12px;color:#666;font-size:13px">참고: {other}</p>
  {link}
  <p style="color:#999;font-size:12px">점수는 과거 시세 패턴에 근거한 참고 지표이며, 앞으로의 환율을 보장하지 않습니다.</p>
  {foot}
</div>"""
    tag = "환전 알림" if kind == "monthly" else "오늘의 환전 시각"
    subject = f"[{tag}] {main['total']:.0f}점 · {main['label']} · 1파운드 {rate:,.0f}원"
    text = f"{title}\n{main['total']:.0f}/100 ({main['label']}) · 1 GBP = {rate:,.2f}원\n{main['advice']}\n{url}"
    if unsub:
        text += f"\n수신 거부: {unsub}"
    return subject, html, text


def recipients() -> list[str]:
    """ALERT_TO(관리자) 에 쉼표·세미콜론·줄바꿈으로 적은 주소 목록. 관리자는 두 종류 알림을 모두 받는다."""
    raw = os.environ.get("ALERT_TO", "")
    out = []
    for part in raw.replace(";", ",").replace("\n", ",").split(","):
        a = part.strip().lower()
        if a and "@" in a and a not in out:
            out.append(a)
    return out


def fetch_subscribers(api_url: str | None = None, key: str | None = None) -> tuple[list[dict], str | None]:
    """승인된 구독자 목록을 구독 관리 서버(Google Apps Script)에서 받는다.

    반환: ([{"email", "monthly", "daily", "unsub"}], 오류메시지 또는 None). 서버가 설정되지 않았으면 ([], None).
    """
    api_url = api_url or os.environ.get("SUBSCRIBE_API", "")
    key = key or os.environ.get("SUBSCRIBERS_KEY", "")
    if not (api_url and key):
        return [], None
    import json
    import urllib.parse
    import urllib.request
    import time
    err = None
    for attempt in range(3):  # Apps Script 는 가끔 일시 오류(5xx·시간 초과)를 낸다
        if attempt:
            time.sleep(5 * attempt)
        try:
            req = urllib.request.Request(f"{api_url}?action=list&key={urllib.parse.quote(key)}", headers={"User-Agent": "gbp-fx-timer"})
            with urllib.request.urlopen(req, timeout=30) as resp:
                data = json.loads(resp.read().decode("utf-8"))
            if not data.get("ok"):
                return [], f"구독자 목록 거부됨: {data.get('error')}"  # 키가 틀린 경우: 다시 시도해도 같다
            subs = [s for s in data.get("subscribers", []) if "@" in str(s.get("email", ""))]
            return subs, None
        except Exception as exc:
            err = f"구독자 목록 실패: {type(exc).__name__}: {str(exc)[:150]}"
    return [], err


def audience(kind: str, subs: list[dict]) -> list[dict]:
    """알림 종류별 받는 사람: 관리자 전원 + 그 종류를 고른 구독자. 같은 주소는 한 번만."""
    out, seen = [], set()
    for a in recipients():
        out.append({"email": a, "unsub": None})
        seen.add(a)
    for s in subs:
        e = str(s["email"]).lower()
        if s.get(kind) and e not in seen:
            out.append({"email": e, "unsub": s.get("unsub"), "unsub_direct": s.get("unsub_direct") or s.get("unsub")})
            seen.add(e)
    return out


def send_alert(snapshot: dict, kind: str = "monthly", to: list[dict] | None = None, subject: str | None = None,
               errors: list[str] | None = None) -> int:
    """알림 메일 발송. 사람마다 따로 보낸다(각자 수신 거부 링크가 달라서). 보낸 통수를 반환.

    한 사람에게 보내다 실패해도(주소 거부 등) 나머지에게는 계속 보내고, 실패는 errors 에 적는다.
    """
    user = os.environ.get("GMAIL_USER")
    pw = os.environ.get("GMAIL_APP_PASSWORD")
    to = to if to is not None else [{"email": a, "unsub": None} for a in recipients()]
    if not (user and pw and to):
        print("[mail] GMAIL_USER / GMAIL_APP_PASSWORD / 받는 사람이 없어 메일을 건너뜁니다.")
        return 0
    sent = 0
    with smtplib.SMTP_SSL("smtp.gmail.com", 465, context=ssl.create_default_context()) as smtp:
        smtp.login(user, pw.replace(" ", ""))
        for r in to:
            subj, html, text = _body(snapshot, kind, r.get("unsub"))
            msg = MIMEMultipart("alternative")
            msg["Subject"] = subject or subj
            msg["From"] = f"GBP 환전 타이밍 <{user}>"
            msg["To"] = r["email"]
            if r.get("unsub"):
                # 메일 앱의 '구독 취소' 버튼은 서버를 직접 호출한다 (본문 링크는 대시보드 경유)
                msg["List-Unsubscribe"] = f"<{r.get('unsub_direct') or r['unsub']}>"
            msg.attach(MIMEText(text, "plain", "utf-8"))
            msg.attach(MIMEText(html, "html", "utf-8"))
            try:
                smtp.sendmail(user, [r["email"]], msg.as_string())
                sent += 1
            except smtplib.SMTPRecipientsRefused as exc:
                masked = r["email"][:2] + "***@" + r["email"].split("@")[-1]  # 공개 페이지에 남으므로 주소를 가린다
                code = next(iter(exc.recipients.values()), ("?",))[0]
                print(f"[mail] {masked} 발송 실패 (SMTP {code})")
                if errors is not None:
                    errors.append(f"{masked} 발송 실패")
    print(f"[mail] {kind} 발송 완료 → {sent}/{len(to)}명")
    return sent
