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


def toss_rate(snapshot: dict, preferential_pct: float | None = None) -> dict:
    """토스 환전 적용 환율 추정.

    토스는 환율을 공개 API로 제공하지 않으므로, 하나은행 매매기준율과 송금(전신환) 스프레드를
    기준으로 '매매기준율 + 스프레드 × (1 - 우대율)' 로 계산한다. (대시보드 app.js 와 같은 식)
    """
    cfg = snapshot.get("toss", {})
    pref = cfg.get("preferential_pct", 50) if preferential_pct is None else preferential_pct
    hana = snapshot.get("hana") or {}
    if hana.get("base") and hana.get("send"):
        base, spread = hana["base"], hana["send"] - hana["base"]
    else:
        base = snapshot["latest"]["rate"]
        spread = base * cfg.get("fallback_spread_pct", 1.0) / 100
    return {"base": base, "spread": spread, "pref": pref, "rate": base + spread * (1 - pref / 100)}


def _body(snapshot: dict) -> tuple[str, str]:
    s = snapshot["score"]
    rate = snapshot["latest"]["rate"]
    hana = snapshot.get("hana") or {}
    url = os.environ.get("DASHBOARD_URL", "")
    rows = "".join(
        f"<tr><td style='padding:4px 12px 4px 0;color:#555'>{c['name']}</td>"
        f"<td style='padding:4px 12px 4px 0'><b>{c['score']:.0f}</b> / {c['max']}</td>"
        f"<td style='padding:4px 0;color:#777;font-size:13px'>{c['detail']}</td></tr>"
        for c in s["components"]
    )
    hana_line = ""
    if hana.get("cash_buy"):
        hana_line = (
            f"<p style='margin:4px 0;color:#444'>하나은행 현찰 살 때 <b>{hana['cash_buy']:,.2f}원</b>"
            f" · 송금 보낼 때 <b>{hana['send']:,.2f}원</b></p>"
        )
    tr = toss_rate(snapshot)
    tc = snapshot.get("toss", {})
    gbp, krw = tc.get("gbp_amount", 1000), tc.get("krw_amount", 1000000)
    hana_line += (
        f"<p style='margin:4px 0;color:#444'>토스 (우대 {tr['pref']:.0f}%, 추정) "
        f"<b>£{gbp:,} = {gbp * tr['rate']:,.0f}원</b> · <b>{krw:,}원 = £{krw / tr['rate']:,.2f}</b></p>"
    )
    link = f"<p><a href='{url}'>대시보드에서 그래프 보기 →</a></p>" if url else ""
    html = f"""
<div style="font-family:'Apple SD Gothic Neo','Malgun Gothic',sans-serif;max-width:560px">
  <p style="margin:0;color:#888;font-size:13px">GBP 환전 타이밍 알림</p>
  <h1 style="margin:4px 0 0;font-size:44px">{s['total']:.0f}<span style="font-size:20px;color:#888"> / 100</span></h1>
  <p style="margin:2px 0 12px;font-size:18px"><b>{s['label']}</b></p>
  <p style="margin:4px 0">현재 시세 <b>1 GBP = {rate:,.2f}원</b></p>
  {hana_line}
  <p style="color:#444">{s['advice']}</p>
  <table style="border-collapse:collapse;margin:8px 0 16px">{rows}</table>
  {link}
  <p style="color:#999;font-size:12px">점수는 과거 시세 패턴에 근거한 참고 지표이며, 앞으로의 환율을 보장하지 않습니다.</p>
</div>"""
    text = f"환전 점수 {s['total']:.0f}/100 ({s['label']}) · 1 GBP = {rate:,.2f}원\n{s['advice']}\n{url}"
    return html, text


def send_alert(snapshot: dict, subject: str | None = None) -> bool:
    user = os.environ.get("GMAIL_USER")
    pw = os.environ.get("GMAIL_APP_PASSWORD")
    to = os.environ.get("ALERT_TO")
    if not (user and pw and to):
        print("[mail] GMAIL_USER / GMAIL_APP_PASSWORD / ALERT_TO 가 설정되지 않아 메일을 건너뜁니다.")
        return False

    s = snapshot["score"]
    rate = snapshot["latest"]["rate"]
    html, text = _body(snapshot)
    msg = MIMEMultipart("alternative")
    msg["Subject"] = subject or f"[환전 알림] {s['total']:.0f}점 · {s['label']} · 1파운드 {rate:,.0f}원"
    msg["From"] = user
    msg["To"] = to
    msg.attach(MIMEText(text, "plain", "utf-8"))
    msg.attach(MIMEText(html, "html", "utf-8"))

    with smtplib.SMTP_SSL("smtp.gmail.com", 465, context=ssl.create_default_context()) as smtp:
        smtp.login(user, pw.replace(" ", ""))
        smtp.sendmail(user, [a.strip() for a in to.split(",")], msg.as_string())
    print(f"[mail] 발송 완료 → {to}")
    return True
