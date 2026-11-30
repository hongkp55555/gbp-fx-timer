(() => {
  "use strict";
  const D = window.FX_DATA;
  const BT = window.FX_BACKTEST;
  const $ = (id) => document.getElementById(id);
  if (!D) {
    document.querySelector(".page").insertAdjacentHTML("afterbegin",
      "<p class='card'>아직 데이터가 없습니다. <code>python collect.py</code> 를 한 번 실행하세요.</p>");
    return;
  }

  const DAY = 86400, KST = 9 * 3600;
  const SVGNS = "http://www.w3.org/2000/svg";
  const css = (v) => getComputedStyle(document.documentElement).getPropertyValue(v).trim();
  const fmt = (v, d = 2) => v == null || !isFinite(v) ? "–" : v.toLocaleString("ko-KR", { minimumFractionDigits: d, maximumFractionDigits: d });
  const won = (v) => Math.round(v).toLocaleString("ko-KR");
  const pm = (v, d = 2) => `${v > 0 ? "+" : v < 0 ? "−" : ""}${Math.abs(v).toFixed(d)}`;

  // ---------------------------------------------------------------- 시간 (한국 + 영국)
  const fK = new Intl.DateTimeFormat("ko-KR", { timeZone: "Asia/Seoul", month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: false });
  const fKdate = new Intl.DateTimeFormat("ko-KR", { timeZone: "Asia/Seoul", month: "numeric", day: "numeric" });
  const fUK = new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/London", hour: "2-digit", minute: "2-digit", hour12: false, timeZoneName: "short" });
  const fKdm = new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Seoul", month: "numeric", day: "numeric" });   // "27/11"
  const fUKdm = new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/London", month: "numeric", day: "numeric" }); // "27/11"
  const fKclock = new Intl.DateTimeFormat("ko-KR", { timeZone: "Asia/Seoul", hour: "2-digit", minute: "2-digit", hour12: false });
  const kTime = (t) => fK.format(new Date(t * 1000));
  const ukTime = (t) => {
    const d = new Date(t * 1000), uk = fUKdm.format(d);
    const date = uk === fKdm.format(d) ? "" : uk.split("/").reverse().join("/") + " ";  // 날짜가 다르면 영국 날짜(월/일)도 표시
    return date + fUK.format(d);
  };
  const dual = (t) => `${kTime(t)} <span class="muted">한국</span> · ${ukTime(t)} <span class="muted">영국</span>`;
  const kstParts = (t) => { const d = new Date((t + KST) * 1000); return { y: d.getUTCFullYear(), m: d.getUTCMonth() + 1, d: d.getUTCDate() }; };

  function renderClocks() {
    const now = new Date();
    const ico = `<svg class="clk" viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="6.5" fill="none" stroke="currentColor" stroke-width="1.5"/><path d="M8 4.5V8l2.5 1.5" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>`;
    $("clocks").innerHTML =
      `<span class="clock">${ico}한국 <b>${fKclock.format(now)}</b></span>` +
      `<span class="clock">${ico}영국 <b>${fUK.format(now)}</b></span>`;
  }

  // ---------------------------------------------------------------- SVG 도우미
  function el(name, attrs, parent) {
    const n = document.createElementNS(SVGNS, name);
    for (const k in attrs) n.setAttribute(k, attrs[k]);
    if (parent) parent.appendChild(n);
    return n;
  }
  function text(parent, x, y, str, attrs = {}) {
    const n = el("text", Object.assign({ x, y }, attrs), parent);
    n.textContent = str;
    return n;
  }

  const LEVEL_COLOR = { 4: "--good", 3: "--lvl-3", 2: "--lvl-2", 1: "--serious" };
  const LEVEL_ICON = { 4: "✓", 3: "½", 2: "–", 1: "…" };
  const ZONES = [[0, 45, "--serious"], [45, 65, "--lvl-2"], [65, 80, "--lvl-3"], [80, 100, "--good"]];
  const LEVELS = [
    { lv: 4, range: "80–100", label: "지금 환전 추천" },
    { lv: 3, range: "65–79", label: "분할 환전 고려" },
    { lv: 2, range: "45–64", label: "보통" },
    { lv: 1, range: "0–44", label: "기다리기" },
  ];
  const GROUP_COLOR = { long: "--g-long", mid: "--g-mid", short: "--g-short" };
  const GROUP_SHORT = { long: "장기", mid: "중기", short: "단기" };

  // ---------------------------------------------------------------- 반원 게이지
  function drawGauge(g, total, level, zones, label) {
    g.innerHTML = "";
    const cx = 130, cy = 130, r = 104;
    const pt = (v, rr = r) => { const a = Math.PI * (1 - v / 100); return [cx + rr * Math.cos(a), cy - rr * Math.sin(a)]; };
    const arc = (v0, v1, rr = r) => { const [x0, y0] = pt(v0, rr), [x1, y1] = pt(v1, rr); return `M${x0},${y0} A${rr},${rr} 0 0 1 ${x1},${y1}`; };
    for (const [a, b, c] of zones) {
      el("path", { d: arc(a + 0.6, b - 0.6), stroke: css(c), "stroke-width": 16, fill: "none", opacity: 0.22 }, g);
    }
    const col = css(LEVEL_COLOR[level]);
    el("path", { d: arc(0.01, Math.max(0.5, total)), stroke: col, "stroke-width": 16, fill: "none", "stroke-linecap": "round" }, g);
    const [mx, my] = pt(total);
    el("circle", { cx: mx, cy: my, r: 10, fill: col, stroke: css("--surface"), "stroke-width": 3 }, g);
    for (const v of [0, ...zones.slice(1).map((z) => z[0]), 100]) {
      const [tx, ty] = pt(v, r + 18);
      text(g, tx, ty + 4, String(v), { class: "g-tick", "text-anchor": v === 0 ? "end" : v === 100 ? "start" : "middle" });
    }
    text(g, cx, cy - 12, String(Math.round(total)), { class: "g-num", "text-anchor": "middle" });
    text(g, cx, cy + 14, "/ 100점", { class: "g-max", "text-anchor": "middle" });
    g.setAttribute("aria-label", `${label} ${Math.round(total)}점, 100점 만점`);
    return col;
  }

  function renderGauge() {
    const s = D.score;
    const col = drawGauge($("gauge"), s.total, s.level, ZONES, "월간 점수");

    $("grade").innerHTML = `<span class="badge" style="background:${col}">${LEVEL_ICON[s.level]}</span>${s.label}`;
    $("advice").textContent = s.advice;

    // 점수 구성 막대 (3축)
    const comps = D.score.components;
    $("compose-bar").innerHTML = comps.map((c) => {
      const color = css(GROUP_COLOR[c.key]);
      const pct = c.score / c.max * 100;
      const lab = pct > 35 ? `<span>${GROUP_SHORT[c.key]} ${Math.round(c.score)}</span>` : "";
      return `<div class="compose-seg" style="flex:${c.max}" title="${c.name} ${Math.round(c.score)}/${c.max}"><i style="width:${pct}%;background:${color}"></i>${lab}</div>`;
    }).join("");
    $("compose-legend").innerHTML = comps.map((c) =>
      `<span><i style="background:${css(GROUP_COLOR[c.key])}"></i>${c.name} <b>${Math.round(c.score)}</b><span class="muted">/${c.max}</span></span>`).join("");
    renderDaily();
  }

  // ---------------------------------------------------------------- 일간 점수 + 시간대 패턴
  function renderDaily() {
    const d = D.intraday;
    if (!d) return;
    const dthr = D.daily_threshold || 85;
    const zones = [[0, 45, "--serious"], [45, 65, "--lvl-2"], [65, dthr, "--lvl-3"], [dthr, 100, "--good"]];
    const col = drawGauge($("dgauge"), d.total, d.level, zones, "일간 점수");
    $("dgrade").innerHTML = `<span class="badge" style="background:${col}">${LEVEL_ICON[d.level]}</span>${d.label}`;
    $("dadvice").textContent = d.advice;
    const color = css("--g-short");
    $("ditems").innerHTML = (d.items || []).map((it) => `
      <li><span class="bd-iname">${it.name}</span>
        <span class="bd-ibar"><i style="width:${it.max ? it.score / it.max * 100 : 0}%;background:${color}"></i></span>
        <span class="bd-iscore">${Math.round(it.score)}<span class="muted">/${it.max}</span></span>
        <span class="bd-idetail">${it.detail}</span></li>`).join("");

    // 시간대별 평균 막대 (0~23시, 한국 시각). 음수(싼 시간대)는 아래로, 지금 시각은 강조
    const box = $("hprof");
    box.innerHTML = "";
    const prof = d.profile || [];
    const vals = prof.filter((v) => v != null);
    if (!vals.length || !box.clientWidth) return;
    const W = box.clientWidth, H = box.clientHeight, top = 6, bottom = 16;
    const svg = el("svg", { viewBox: `0 0 ${W} ${H}` }, box);
    const m = Math.max(...vals.map(Math.abs), 0.01);
    const mid = top + (H - top - bottom) / 2, half = (H - top - bottom) / 2;
    const bw = W / 24, nowH = +new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Seoul", hour: "numeric", hour12: false }).format(new Date());
    el("line", { x1: 0, x2: W, y1: mid, y2: mid, stroke: css("--axis"), "stroke-width": 1 }, svg);
    prof.forEach((v, h) => {
      if (v == null) return;
      const x = h * bw + 2, w = Math.max(2, bw - 4), len = Math.abs(v) / m * half;
      const best = (d.best_hours || []).includes(h);
      const fill = v < 0 ? css("--good") : css("--serious");
      const r = el("rect", { x, width: w, y: v < 0 ? mid : mid - len, height: Math.max(1, len), rx: 2, fill, opacity: h === nowH ? 1 : (best ? 0.9 : 0.45) }, svg);
      const tt = el("title", {}, r); tt.textContent = `${h}시: 하루 평균 대비 ${pm(v, 3)}%`;
      if (h % 3 === 0 || h === nowH) text(svg, x + w / 2, H - 3, h === nowH ? `${h}시▲` : String(h), { class: h === nowH ? "hp-now" : "hp-lab", "text-anchor": "middle" });
    });
  }

  // ---------------------------------------------------------------- 스파크라인
  function spark(container, ts, vs, opts = {}) {
    container.innerHTML = "";
    const W = container.clientWidth, H = container.clientHeight;
    if (!W || ts.length < 2) return;
    const svg = el("svg", { viewBox: `0 0 ${W} ${H}`, preserveAspectRatio: "none" }, container);
    const pad = opts.labels ? 12 : 4;
    let lo = Math.min(...vs), hi = Math.max(...vs);
    if (hi === lo) hi = lo + 1;
    const sx = (t) => (t - ts[0]) / (ts[ts.length - 1] - ts[0]) * (W - 8) + 2;
    const sy = (v) => pad + (1 - (v - lo) / (hi - lo)) * (H - pad * 2);
    let d = "";
    ts.forEach((t, k) => { d += (k ? "L" : "M") + sx(t).toFixed(1) + "," + sy(vs[k]).toFixed(1); });
    el("path", { d: d + `L${sx(ts[ts.length - 1])},${H}L${sx(ts[0])},${H}Z`, fill: css("--s-rate-wash") }, svg);
    el("path", { d, fill: "none", stroke: css("--axis"), "stroke-width": 1.5, "stroke-linejoin": "round" }, svg);
    if (opts.labels) {
      const iMin = vs.indexOf(Math.min(...vs)), iMax = vs.indexOf(Math.max(...vs));
      const lab = (i, str, below) => {
        const x = sx(ts[i]), anchor = x < 40 ? "start" : x > W - 40 ? "end" : "middle";
        el("circle", { cx: x, cy: sy(vs[i]), r: 2.5, fill: css("--muted") }, svg);
        text(svg, x, below ? sy(vs[i]) + 12 : sy(vs[i]) - 5, str, { class: "spark-lab", "text-anchor": anchor });
      };
      lab(iMax, `최고 ${won(vs[iMax])}`, false);
      if (iMin !== vs.length - 1) lab(iMin, `최저 ${won(vs[iMin])}`, true);
    }
    el("circle", { cx: sx(ts[ts.length - 1]), cy: sy(vs[vs.length - 1]), r: 4.5, fill: css("--s-rate"), stroke: css("--surface"), "stroke-width": 2 }, svg);
  }

  // ---------------------------------------------------------------- 외환시장 주말 휴장 판단
  // 외환시장은 금요일 22:00 UTC 쯤 닫고 일요일 22:00 UTC 쯤 다시 연다.
  function marketStatus() {
    const now = new Date(), dow = now.getUTCDay(), hr = now.getUTCHours();
    const weekend = (dow === 5 && hr >= 21) || dow === 6 || (dow === 0 && hr < 23);
    const stale = now.getTime() / 1000 - D.latest.t > 2 * 3600;
    const reopen = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + ((7 - dow) % 7), 22, 0, 0));
    return { closed: weekend && stale, reopen: reopen.getTime() / 1000 };
  }

  // ---------------------------------------------------------------- 시세 타일
  function renderTiles() {
    const ser = D.series, s = D.score;
    $("rate").innerHTML = `${fmt(D.latest.rate)}<span class="unit">원</span>`;
    // 5분 전 · 1시간 전 · 1일 전 · 1개월 전 대비
    const R = D.recent || {};
    const now = (R.live && R.live.p) || D.latest.rate;
    const rows = [["m5", "5분 전"], ["h1", "1시간 전"], ["d1", "1일 전"], ["mo1", "1개월 전"]]
      .filter(([k]) => R[k]).map(([k, name]) => ({ name, v: R[k], diff: now - R[k].p, pct: (now - R[k].p) / R[k].p * 100 }));
    const maxPct = Math.max(0.05, ...rows.map((r) => Math.abs(r.pct)));
    $("recent").innerHTML = rows.map((r) => {
      const up = r.diff > 0, cls = up ? "up-bad" : "down-good", mins = Math.round(((R.live ? R.live.t : D.latest.t) - r.v.t) / 60);
      const ago = r.name === "5분 전" && Math.abs(mins - 5) > 2 ? ` (실제 ${mins}분 전)` : "";
      return `<li><span class="when">${r.name}<small>${kTime(r.v.t)}${ago}</small></span>
        <span class="px">${fmt(r.v.p)}</span>
        <span class="chg ${cls}"><i class="bar" style="width:${Math.abs(r.pct) / maxPct * 60}px;background:currentColor;opacity:.6"></i>${up ? "▲" : "▼"} ${fmt(Math.abs(r.diff))} (${pm(r.pct)}%)</span></li>`;
    }).join("");
    if (R.live) $("rate").innerHTML = `${fmt(R.live.p)}<span class="unit">원</span>`;
    const i7 = ser.t.findIndex((t) => t >= D.latest.t - 7 * DAY);
    spark($("spark-7d"), ser.t.slice(i7), ser.p.slice(i7));
    const gen = Date.parse(D.generated_at) / 1000;
    const mk = marketStatus();
    const stale = mk.closed ? ` · <b>주말 휴장</b>`
      : (Date.now() / 1000 - D.latest.t > 6 * 3600 ? ` · <span class="up-bad">6시간 넘게 갱신 없음</span>` : "");
    $("rate-time").innerHTML = `▲ 그때보다 지금이 비쌈 · ▼ 지금이 쌈<br>시세 기준 ${dual(D.recent && D.recent.live ? D.recent.live.t : D.latest.t)}${stale}<br>그래프는 최근 7일 · 업데이트 ${kTime(gen)}`;
    const m = $("market");
    m.hidden = !mk.closed;
    if (mk.closed) {
      m.innerHTML = `<svg class="m-ico" viewBox="0 0 20 20" aria-hidden="true"><circle cx="10" cy="10" r="8" fill="none" stroke="currentColor" stroke-width="1.6"/><path d="M10 5.5V10l3 2" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>` +
        `<span><b>주말이라 외환시장이 쉬는 중입니다.</b> 점수는 금요일 마감 시세(${kTime(D.latest.t)} 한국) 기준으로 고정돼 있고, ` +
        `시장이 다시 열리는 ${dual(mk.reopen)}쯤부터 다시 움직입니다.</span>`;
    }

    const h = D.hana;
    if (h && h.cash_buy) {
      $("cash-buy").innerHTML = `${fmt(h.cash_buy)}<span class="unit">원</span>`;
      $("send").textContent = `송금 보낼 때 ${fmt(h.send)}원 · 매매기준율 ${fmt(h.base)}원`;
    } else {
      $("send").textContent = "하나은행 고시환율을 불러오지 못했습니다";
    }

    const st = s.stats;
    $("range1y").innerHTML = `${won(st.lo1y)} ~ ${won(st.hi1y)}원 <span class="tile-note">· 지금은 1년 중 <b>${Math.round(st.pct_1y)}%</b>의 날보다 쌈</span>`;
    const dt = D.daily.t, dp = D.daily.p;
    const j = dt.findIndex((t) => t >= D.latest.t - 365 * DAY);
    const t1 = dt.slice(j).concat([D.latest.t]), p1 = dp.slice(j).concat([D.latest.rate]);
    spark($("spark-1y"), t1, p1, { labels: true });
  }

  // ---------------------------------------------------------------- 토스 환전 계산
  // 토스는 환율을 공개 API로 주지 않아 하나은행 매매기준율 + 송금 스프레드로 추정 (fx/notify.py toss_rates 와 같은 식)
  const TC = Object.assign({ exchange_pref_pct: 100, remit_pref_pct: 50, fallback_spread_pct: 1.0, gbp_amount: 1000, krw_amount: 1000000 }, D.toss || {});
  const parseNum = (s) => { const n = parseFloat(String(s).replace(/[^\d.]/g, "")); return isFinite(n) ? n : 0; };

  function tossRates() {
    const h = D.hana;
    let base, spread, src;
    if (h && h.base && h.send) { base = h.base; spread = h.send - h.base; src = "하나은행 매매기준율과 송금 스프레드"; }
    else { base = D.latest.rate; spread = base * TC.fallback_spread_pct / 100; src = `시장 중간값과 기본 스프레드 ${TC.fallback_spread_pct}%`; }
    const modes = [
      { key: "ex", name: "토스 환전", color: "--m-ex", pref: TC.exchange_pref_pct, rate: base + spread * (1 - TC.exchange_pref_pct / 100) },
      { key: "rm", name: "토스 송금", color: "--m-rm", pref: TC.remit_pref_pct, rate: base + spread * (1 - TC.remit_pref_pct / 100) },
    ];
    if (h && h.cash_buy) modes.push({ key: "cash", name: "하나 현찰", color: "--m-cash", pref: null, rate: h.cash_buy });
    return { base, spread, src, modes };
  }

  function renderConvert() {
    const R = tossRates();
    const gbp = parseNum($("cv-gbp").value), krw = parseNum($("cv-krw").value);
    $("pref-ex").textContent = `${TC.exchange_pref_pct}%`;
    $("pref-rm").textContent = `${TC.remit_pref_pct}%`;
    const best = Math.min(...R.modes.map((m) => m.rate));

    // £ → 필요한 원화
    const costs = R.modes.map((m) => ({ m, v: gbp * m.rate, extra: gbp * (m.rate - best) }));
    const maxExtra = Math.max(1, ...costs.map((c) => c.extra));
    $("cv-gbp-rows").innerHTML = costs.map(({ m, v, extra }) => `
      <div class="cv-row">
        <span class="cv-name"><i style="background:${css(m.color)}"></i>${m.name}${m.pref != null ? ` <span class="muted">${m.pref}%</span>` : ""}</span>
        <span class="cv-amt">${won(v)}<span class="unit">원</span>${extra < 0.5 ? `<span class="cv-best">가장 유리</span>` : ""}</span>
        <div class="cv-bar"><div class="trk"><i style="width:${Math.max(extra / maxExtra * 100, extra > 0.5 ? 2 : 0)}%;background:${css(m.color)}"></i></div><span>${extra < 0.5 ? "추가 비용 없음" : `+${won(extra)}원 더 듦`}</span></div>
      </div>`).join("");

    // ₩ → 받는 파운드
    const gets = R.modes.map((m) => ({ m, v: krw / m.rate, less: krw / best - krw / m.rate }));
    const maxLess = Math.max(0.01, ...gets.map((g) => g.less));
    $("cv-krw-rows").innerHTML = gets.map(({ m, v, less }) => `
      <div class="cv-row">
        <span class="cv-name"><i style="background:${css(m.color)}"></i>${m.name}${m.pref != null ? ` <span class="muted">${m.pref}%</span>` : ""}</span>
        <span class="cv-amt">£${fmt(v)}${less < 0.005 ? `<span class="cv-best">가장 유리</span>` : ""}</span>
        <div class="cv-bar"><div class="trk"><i style="width:${Math.max(less / maxLess * 100, less > 0.005 ? 2 : 0)}%;background:${css(m.color)}"></i></div><span>${less < 0.005 ? "손해 없음" : `£${fmt(less)} 덜 받음`}</span></div>
      </div>`).join("");

    const ex = R.modes[0], rm = R.modes[1];
    $("cv-foot").innerHTML =
      `적용 환율 추정: 환전 <b>${fmt(ex.rate)}원</b>, 송금 <b>${fmt(rm.rate)}원</b>. 계산식은 매매기준율 ${fmt(R.base)} + 스프레드 ${fmt(R.spread)} × (1 − 우대율)입니다. ` +
      `토스는 환율을 공개하지 않아 ${R.src}로 추정했습니다. 해외송금은 건당 송금 수수료가 따로 붙을 수 있고, 막대는 가장 유리한 방법보다 더 드는 금액입니다. 실제 금액은 앱에서 확인하세요.`;
  }

  function initConvert() {
    const g = $("cv-gbp"), k = $("cv-krw");
    g.value = TC.gbp_amount.toLocaleString("ko-KR");
    k.value = TC.krw_amount.toLocaleString("ko-KR");
    const reformat = (inp, dec) => { const n = parseNum(inp.value); inp.value = n ? n.toLocaleString("ko-KR", { maximumFractionDigits: dec }) : ""; };
    g.addEventListener("input", renderConvert);
    k.addEventListener("input", renderConvert);
    g.addEventListener("blur", () => reformat(g, 2));
    k.addEventListener("blur", () => reformat(k, 0));
    renderConvert();
  }

  // ---------------------------------------------------------------- 점수 구성 (링 + 막대)
  function ring(score, max, color) {
    const r = 30, c = 2 * Math.PI * r, f = Math.max(0, Math.min(1, score / max));
    return `<svg class="ring" viewBox="0 0 76 76" aria-hidden="true">
      <circle cx="38" cy="38" r="${r}" fill="none" stroke="${css("--track")}" stroke-width="8"/>
      <circle cx="38" cy="38" r="${r}" fill="none" stroke="${color}" stroke-width="8" stroke-linecap="round"
        stroke-dasharray="${(c * f).toFixed(1)} ${c.toFixed(1)}" transform="rotate(-90 38 38)"/>
      <text x="38" y="40" text-anchor="middle" class="r-num">${Math.round(score)}</text>
      <text x="38" y="54" text-anchor="middle" class="r-max">/ ${max}</text></svg>`;
  }

  function renderBreakdown() {
    $("breakdown").innerHTML = D.score.components.map((c) => {
      const color = css(GROUP_COLOR[c.key]);
      return `<div class="bd-group">
        ${ring(c.score, c.max, color)}
        <div>
          <p class="bd-name">${c.name}</p>
          <ul class="bd-items">${(c.items || []).map((it) => `
            <li><span class="bd-iname">${it.name}</span>
              <span class="bd-ibar"><i style="width:${it.max ? it.score / it.max * 100 : 0}%;background:${color}"></i></span>
              <span class="bd-iscore">${Math.round(it.score)}<span class="muted">/${it.max}</span></span>
              <span class="bd-idetail">${it.detail}</span></li>`).join("")}
          </ul>
        </div></div>`;
    }).join("");

    const s = D.score.total;
    $("scale").innerHTML = `<div class="zones">${ZONES.map(([a, b, c]) => `<i style="flex:${b - a};background:${css(c)};opacity:.85"></i>`).join("")}</div>
      <div class="pin" style="left:${s}%"><b>지금 ${Math.round(s)}점</b></div>`;
    $("levels").innerHTML = LEVELS.map((l) => `
      <li class="${l.lv === D.score.level ? "cur" : ""}">
        <span class="lv"><i style="background:${css(LEVEL_COLOR[l.lv])}"></i>${l.range}</span>
        <span class="desc">${l.label}</span>
      </li>`).join("");
  }

  // ---------------------------------------------------------------- 큰 그래프 도우미
  function niceStep(span, target) {
    const raw = span / target, mag = Math.pow(10, Math.floor(Math.log10(raw)));
    for (const m of [1, 2, 2.5, 5, 10]) if (raw <= m * mag) return m * mag;
    return 10 * mag;
  }
  function bisect(arr, x) { let lo = 0, hi = arr.length; while (lo < hi) { const m = (lo + hi) >> 1; arr[m] < x ? lo = m + 1 : hi = m; } return lo; }
  function nearest(arr, x) {
    const i = bisect(arr, x);
    if (i <= 0) return 0;
    if (i >= arr.length) return arr.length - 1;
    return x - arr[i - 1] < arr[i] - x ? i - 1 : i;
  }
  function movingAvg(ts, ps, window) {
    const out = []; let j = 0, sum = 0;
    for (let i = 0; i < ts.length; i++) {
      sum += ps[i];
      while (ts[j] < ts[i] - window) { sum -= ps[j]; j++; }
      out.push(sum / (i - j + 1));
    }
    return out;
  }
  function regression(ts, ps) {
    const n = ts.length; if (n < 2) return null;
    let sx = 0, sy = 0, sxx = 0, sxy = 0; const t0 = ts[0];
    for (let i = 0; i < n; i++) { const x = (ts[i] - t0) / DAY; sx += x; sy += ps[i]; sxx += x * x; sxy += x * ps[i]; }
    const slope = (n * sxy - sx * sy) / (n * sxx - sx * sx);
    const icpt = (sy - slope * sx) / n;
    return { slope, at: (t) => icpt + slope * (t - t0) / DAY };
  }
  function xTicks(t0, t1, width) {
    const span = (t1 - t0) / DAY, maxTicks = Math.max(2, Math.floor(width / 84));
    const ticks = [];
    if (span > 100) {
      let { y, m } = kstParts(t0); m++; if (m > 12) { m = 1; y++; }
      const months = Math.ceil(span / 30), stepM = Math.max(1, Math.ceil(months / maxTicks));
      while (true) {
        const t = Date.UTC(y, m - 1, 1) / 1000 - KST;
        if (t > t1) break;
        ticks.push({ t, label: `${String(y).slice(2)}.${String(m).padStart(2, "0")}` });
        m += stepM; while (m > 12) { m -= 12; y++; }
      }
      return ticks;
    }
    const step = [1, 2, 3, 7, 14, 21].find((s) => span / s <= maxTicks) || 30;
    let t = Math.ceil((t0 + KST) / DAY) * DAY - KST;
    for (; t <= t1; t += step * DAY) { const p = kstParts(t); ticks.push({ t, label: `${p.m}/${p.d}` }); }
    return ticks;
  }
  function frame(container, height, x0, x1, y0, y1, yTickFmt, yTicksOverride) {
    container.innerHTML = "";
    const W = container.clientWidth, M = { l: 50, r: 74, t: 10, b: 24 };
    const svg = el("svg", { width: W, height, viewBox: `0 0 ${W} ${height}` }, container);
    const pw = W - M.l - M.r, ph = height - M.t - M.b;
    const sx = (t) => M.l + (t - x0) / (x1 - x0) * pw;
    const sy = (v) => M.t + (1 - (v - y0) / (y1 - y0)) * ph;
    const grid = el("g", {}, svg);
    const ticks = yTicksOverride || (() => { const st = niceStep(y1 - y0, 4), a = []; for (let v = Math.ceil(y0 / st) * st; v <= y1 + 1e-9; v += st) a.push(v); return a; })();
    for (const v of ticks) {
      el("line", { x1: M.l, x2: M.l + pw, y1: sy(v), y2: sy(v), stroke: css("--grid"), "stroke-width": 1 }, grid);
      text(grid, M.l - 8, sy(v) + 4, yTickFmt(v), { "text-anchor": "end", class: "axis-text" });
    }
    el("line", { x1: M.l, x2: M.l + pw, y1: M.t + ph, y2: M.t + ph, stroke: css("--axis"), "stroke-width": 1 }, grid);
    for (const tk of xTicks(x0, x1, pw)) {
      if (tk.t < x0) continue;
      text(grid, sx(tk.t), height - 6, tk.label, { "text-anchor": "middle", class: "axis-text" });
    }
    return { svg, sx, sy, M, pw, ph, W, height };
  }
  function pathD(ts, vs, sx, sy) {
    let d = "", pen = false;
    for (let i = 0; i < ts.length; i++) {
      if (vs[i] == null) { pen = false; continue; }
      d += (pen ? "L" : "M") + sx(ts[i]).toFixed(1) + "," + sy(vs[i]).toFixed(1);
      pen = true;
    }
    return d;
  }
  function line(svg, d, color, width = 2, dash) {
    const a = { d, fill: "none", stroke: color, "stroke-width": width, "stroke-linejoin": "round", "stroke-linecap": "round" };
    if (dash) a["stroke-dasharray"] = dash;
    return el("path", a, svg);
  }
  function dot(svg, x, y, color, r = 5) {
    return el("circle", { cx: x, cy: y, r, fill: color, stroke: css("--surface"), "stroke-width": 2 }, svg);
  }

  // ---------------------------------------------------------------- 큰 그래프
  let days = 30;
  const state = {};

  function visibleData() {
    const tLast = D.latest.t;
    let ts, ps, ma;
    if (days === 0) {
      ts = D.daily.t; ps = D.daily.p; ma = movingAvg(ts, ps, 7 * DAY);
    } else {
      const fullMa = movingAvg(D.series.t, D.series.p, 7 * DAY);
      const i0 = bisect(D.series.t, tLast - days * DAY);
      ts = D.series.t.slice(i0); ps = D.series.p.slice(i0); ma = fullMa.slice(i0);
    }
    const x0 = ts[0], x1 = tLast;
    const si0 = bisect(D.series.t, x0);
    const sc = { t: D.series.t.slice(si0), v: D.series.score.slice(si0), d: (D.series.dscore || []).slice(si0) };
    const hana = $("show-hana").checked ? D.hana_history.filter((h) => h.t >= x0) : [];
    const sigs = D.signals.filter((s) => s.t >= x0);
    return { ts, ps, ma, x0, x1, sc, hana, sigs, reg: regression(ts, ps) };
  }

  function renderCharts() {
    if ($("price-chart").clientWidth < 200) return;  // 화면에 아직 보이지 않음(숨은 탭 등) — 크기가 잡히면 resize 때 다시 그림
    const v = visibleData();
    state.v = v;
    const st = D.score.stats;

    let lo = Math.min(...v.ps), hi = Math.max(...v.ps);
    for (const h of v.hana) { lo = Math.min(lo, h.cash_buy); hi = Math.max(hi, h.cash_buy); }
    const pad = (hi - lo) * 0.08 || 5;
    lo -= pad; hi += pad;

    const pc = frame($("price-chart"), 320, v.x0, v.x1, lo, hi, (n) => n.toLocaleString("ko-KR"));
    const { svg, sx, sy } = pc;

    const b0 = Math.max(v.x0, D.latest.t - 30 * DAY);
    el("rect", { x: sx(b0), width: Math.max(0, sx(v.x1) - sx(b0)), y: sy(Math.min(st.hi30, hi)), height: Math.max(0, sy(Math.max(st.lo30, lo)) - sy(Math.min(st.hi30, hi))), fill: css("--band") }, svg);

    const dRate = pathD(v.ts, v.ps, sx, sy);
    el("path", { d: dRate + `L${sx(v.ts[v.ts.length - 1])},${pc.M.t + pc.ph}L${sx(v.ts[0])},${pc.M.t + pc.ph}Z`, fill: css("--s-rate-wash") }, svg);
    if (v.hana.length) {
      const ht = [], hv = [];
      v.hana.forEach((h, i) => { if (i) { ht.push(h.t); hv.push(v.hana[i - 1].cash_buy); } ht.push(h.t); hv.push(h.cash_buy); });
      ht.push(v.x1); hv.push(v.hana[v.hana.length - 1].cash_buy);
      line(svg, pathD(ht, hv, sx, sy), css("--s-hana"), 2);
    }
    line(svg, pathD(v.ts, v.ma, sx, sy), css("--s-ma"), 2);
    if (v.reg) line(svg, `M${sx(v.x0)},${sy(v.reg.at(v.x0))}L${sx(v.x1)},${sy(v.reg.at(v.x1))}`, css("--trend"), 1.5, "5 4");
    line(svg, dRate, css("--s-rate"), 2);

    // 실시간 감시 시작선: 이전 점수·신호는 과거 데이터로 재계산한 값이라 그때는 메일이 나가지 않았다
    const live = liveSince();
    for (const s of v.sigs) {
      if (s.t >= live) dot(svg, sx(s.t), sy(s.p), css("--good"), 5);
      else el("circle", { cx: sx(s.t), cy: sy(s.p), r: 4.5, fill: css("--surface"), stroke: css("--good"), "stroke-width": 2 }, svg);
    }
    const lastX = sx(v.ts[v.ts.length - 1]), lastY = sy(v.ps[v.ps.length - 1]);
    dot(svg, lastX, lastY, css("--s-rate"), 5);
    text(svg, lastX + 10, lastY + 4, fmt(v.ps[v.ps.length - 1]), { class: "end-label" });
    const maEnd = v.ma[v.ma.length - 1];
    if (Math.abs(sy(maEnd) - lastY) > 16) text(svg, lastX + 10, sy(maEnd) + 4, fmt(maEnd, 0), { class: "end-label sec" });

    // 점수 그래프 (등급 구간 색 띠)
    const thr = D.threshold;
    const scc = frame($("score-chart"), 170, v.x0, v.x1, 0, 100, (n) => String(n), [0, 45, 65, thr, 100]);
    const s2 = scc.svg;
    const zone = (a, b, fill, label) => {
      el("rect", { x: scc.M.l, width: scc.pw, y: scc.sy(b), height: scc.sy(a) - scc.sy(b), fill }, s2);
      text(s2, scc.M.l + 6, scc.sy(b) + 11, label, { class: "zone-text" });
    };
    zone(thr, 100, css("--zone-4"), "추천");
    zone(65, thr, css("--zone-3"), "분할");
    el("line", { x1: scc.M.l, x2: scc.M.l + scc.pw, y1: scc.sy(thr), y2: scc.sy(thr), stroke: css("--good"), "stroke-width": 1.5 }, s2);
    text(s2, scc.M.l + scc.pw + 8, scc.sy(thr) + 4, `알림 ${thr}`, { class: "end-label sec" });
    const dS = pathD(v.sc.t, v.sc.v, scc.sx, scc.sy);
    const firstS = v.sc.v.findIndex((x) => x != null);
    if (firstS >= 0) {
      el("path", { d: dS + `L${scc.sx(v.sc.t[v.sc.t.length - 1])},${scc.sy(0)}L${scc.sx(v.sc.t[firstS])},${scc.sy(0)}Z`, fill: css("--s-rate-wash") }, s2);
      if (sc_has_daily(v)) line(s2, pathD(v.sc.t, v.sc.d, scc.sx, scc.sy), css("--g-short"), 1.5);
      line(s2, dS, css("--s-rate"), 2);
      const ls = v.sc.v[v.sc.v.length - 1];
      if (ls != null) {
        dot(s2, scc.sx(v.sc.t[v.sc.t.length - 1]), scc.sy(ls), css("--s-rate"), 4.5);
        if (Math.abs(scc.sy(ls) - scc.sy(thr)) > 14)
          text(s2, scc.sx(v.sc.t[v.sc.t.length - 1]) + 10, scc.sy(ls) + 4, `${Math.round(ls)}점`, { class: "end-label" });
      }
    }
    if (live > v.x0 && live <= v.x1) {
      for (const c of [pc, scc]) {
        const X = c.sx(live);
        el("line", { x1: X, x2: X, y1: c.M.t, y2: c.M.t + c.ph, stroke: css("--ink-2"), "stroke-width": 1, "stroke-dasharray": "3 3" }, c.svg);
      }
      const X = pc.sx(live), right = X > pc.M.l + pc.pw - 110;
      text(pc.svg, right ? X - 6 : X + 6, pc.M.t + 12, "실시간 감시 시작", { class: "zone-text", "text-anchor": right ? "end" : "start" });
    }
    state.pc = pc; state.scc = scc;
    renderLegend(v);
    attachHover();
  }

  const sc_has_daily = (v) => v.sc.d && v.sc.d.some((x) => x != null);

  function renderLegend(v) {
    const slope = v.reg ? v.reg.slope : 0;
    const items = [
      `<span><i class="key-line" style="border-color:${css("--s-rate")}"></i>환율 (${days === 0 ? "일별 종가" : "1시간 단위"})</span>`,
      `<span><i class="key-line" style="border-color:${css("--s-ma")}"></i>7일 이동평균</span>`,
      `<span><i class="key-line dash" style="border-color:${css("--trend")}"></i>추세선 (하루 ${pm(slope)}원 ${slope >= 0 ? "↗" : "↘"})</span>`,
      `<span><i class="key-band" style="background:${css("--band")};box-shadow:inset 0 0 0 1px ${css("--grid")}"></i>최근 30일 범위</span>`,
      `<span><i class="key-dot" style="background:${css("--good")}"></i>알림 신호 (${D.threshold}점 돌파)</span>`,
    ];
    if (v.sigs.some((s) => s.t < liveSince()))
      items.push(`<span><i class="key-dot" style="background:${css("--surface")};box-shadow:inset 0 0 0 2px ${css("--good")}"></i>감시 시작 전 (재계산, 메일 없음)</span>`);
    if (v.hana.length) items.push(`<span><i class="key-line" style="border-color:${css("--s-hana")}"></i>하나은행 현찰 살 때</span>`);
    $("legend").innerHTML = items.join("");
  }

  function attachHover() {
    const wrap = $("charts"), tip = $("tooltip");
    const { pc, scc, v } = state;
    const layers = [pc, scc].map((c) => {
      const g = el("g", { visibility: "hidden" }, c.svg);
      const ln = el("line", { y1: c.M.t, y2: c.M.t + c.ph, stroke: css("--axis"), "stroke-width": 1 }, g);
      const dt = el("circle", { r: 5, stroke: css("--surface"), "stroke-width": 2, fill: css("--s-rate") }, g);
      return { g, ln, dt };
    });
    const hide = () => { layers.forEach((l) => l.g.setAttribute("visibility", "hidden")); tip.hidden = true; };
    const move = (ev) => {
      const r = pc.svg.getBoundingClientRect();
      const x = ev.clientX - r.left;
      if (x < pc.M.l || x > pc.M.l + pc.pw) return hide();
      const t = v.x0 + (x - pc.M.l) / pc.pw * (v.x1 - v.x0);
      const i = nearest(v.ts, t), ti = v.ts[i];
      const si = nearest(v.sc.t, ti);
      const near = v.sc.t.length && Math.abs(v.sc.t[si] - ti) < (days === 0 ? DAY : 7200);
      const score = near ? v.sc.v[si] : null, dscore = near && v.sc.d ? v.sc.d[si] : null;
      const X = pc.sx(ti);
      for (const l of layers) { l.ln.setAttribute("x1", X); l.ln.setAttribute("x2", X); }
      layers[0].dt.setAttribute("cx", X); layers[0].dt.setAttribute("cy", pc.sy(v.ps[i]));
      layers[1].dt.setAttribute("visibility", score == null ? "hidden" : "visible");
      if (score != null) { layers[1].dt.setAttribute("cx", X); layers[1].dt.setAttribute("cy", scc.sy(score)); }
      layers.forEach((l) => l.g.setAttribute("visibility", "visible"));

      let hanaRow = "";
      if (v.hana.length) {
        const hk = bisect(v.hana.map((h) => h.t), ti + 1) - 1;
        if (hk >= 0) hanaRow = `<div class="tt-row"><span><i class="key-line" style="border-color:${css("--s-hana")}"></i>하나 현찰 살 때</span><b>${fmt(v.hana[hk].cash_buy)}</b></div>`;
      }
      const when = days === 0 ? `${fKdate.format(new Date(ti * 1000))} 종가 <span class="muted">(한국 날짜)</span>` : dual(ti);
      tip.innerHTML = `<div class="tt-time">${when}</div>
        <div class="tt-row"><span><i class="key-line" style="border-color:${css("--s-rate")}"></i>환율</span><b>${fmt(v.ps[i])}원</b></div>
        <div class="tt-row"><span><i class="key-line" style="border-color:${css("--s-ma")}"></i>7일 평균</span><b>${fmt(v.ma[i])}</b></div>
        ${hanaRow}
        <div class="tt-row"><span><i class="key-line" style="border-color:${css("--s-rate")}"></i>월간 점수</span><b>${score == null ? "–" : Math.round(score) + "점"}</b></div>
        <div class="tt-row"><span><i class="key-line" style="border-color:${css("--g-short")}"></i>일간 점수</span><b>${dscore == null ? "–" : Math.round(dscore) + "점"}</b></div>`;
      tip.hidden = false;
      const wr = wrap.getBoundingClientRect();
      const tw = tip.offsetWidth;
      let left = X + 16;
      if (left + tw > wr.width) left = X - tw - 16;
      tip.style.left = left + "px";
      tip.style.top = (ev.clientY - wr.top - 30) + "px";
    };
    wrap.onpointermove = move;
    wrap.onpointerleave = hide;
  }

  // ---------------------------------------------------------------- 검증 (막대 그래프)
  function renderBacktest() {
    if (!BT || !BT.summary || !BT.buckets) return;
    $("bt-card").hidden = false;
    $("bt-sub").textContent = `${BT.period} (${BT.months}개월) · 시간 단위 시세로 매 시점의 점수를 다시 계산해서, 그때 그 점수를 보고 행동했다면 어땠을지 시뮬레이션했습니다.`;

    $("bt-buckets").innerHTML = BT.buckets.filter((b) => b.n).map((b) => {
      const p = b.later_higher_pct, color = css(p >= 50 ? "--good" : "--serious");
      const inside = p > 30;
      return `<div class="bar-row">
        <span class="lab">${b.name}<small>${b.n}일 · 이후 평균 ${pm(b.future_chg_pct)}%</small></span>
        <div class="trk"><i style="left:0;width:${p}%;background:${color};opacity:.85"></i><span class="mid" style="left:50%"></span>
          <span class="val" style="${inside ? `left:8px;color:#fff` : `left:calc(${p}% + 6px)`}">${Math.round(p)}%</span></div>
      </div>`;
    }).join("");

    const rows = BT.summary;
    const maxAbs = Math.max(0.4, ...rows.map((s) => Math.abs(s.vs_avg_pct)));
    $("bt-table").innerHTML = rows.map((s) => {
      const p = s.vs_avg_pct, w = Math.abs(p) / maxAbs * 50;
      const color = css(p < 0 ? "--good" : "--serious");
      const bar = s.key === "avg" ? "" :
        p < 0 ? `<i style="right:50%;width:${w}%;background:${color};opacity:.85"></i>` : `<i style="left:50%;width:${w}%;background:${color};opacity:.85"></i>`;
      const cls = s.key === "avg" ? "" : p < 0 ? "down-good" : "up-bad";
      const val = s.key === "avg" ? `기준<small>${fmt(s.unit_price)}원</small>` :
        `${pm(p)}%<small>£1,000당 ${s.krw_per_1000gbp >= 0 ? "+" : "−"}${won(Math.abs(s.krw_per_1000gbp))}원</small>`;
      return `<div class="bar-row">
        <span class="lab">${s.name}${s.note ? `<small>${s.note}</small>` : ""}</span>
        <div class="trk">${bar}<span class="mid" style="left:50%"></span></div>
        <span class="num ${cls}">${val}</span>
      </div>`;
    }).join("");

    const DY = BT.daily;
    if (DY && DY.buckets) {
      $("bt-daily-wrap").hidden = false;
      $("bt-daily-sub").textContent = `일간 점수 ${DY.threshold}점↑ 첫 시각에 환전하면 그날 평균보다 ${pm(DY.vs_day_avg_pct, 3)}% (±${DY.stderr_pct.toFixed(3)}, £1,000당 ${DY.krw_per_1000gbp >= 0 ? "+" : "−"}${won(Math.abs(DY.krw_per_1000gbp))}원) · ${DY.days}일 중 ${DY.signal_days}일 신호. 50%보다 높을수록 "그때 사길 잘했다".`;
      $("bt-daily").innerHTML = DY.buckets.filter((b) => b.n).map((b) => {
        const p = b.later_higher_pct, color = css(p >= 50 ? "--good" : "--serious");
        return `<div class="bar-row"><span class="lab">${b.name}<small>${b.n.toLocaleString()}시간</small></span>
          <div class="trk"><i style="left:0;width:${p}%;background:${color};opacity:.85"></i><span class="mid" style="left:50%"></span>
          <span class="val" style="left:8px;color:#fff">${Math.round(p)}%</span></div></div>`;
      }).join("");
    }
    const spread = Math.max(...rows.map((s) => Math.abs(s.vs_avg_pct)));
    const h = D.hana;
    const fee = h && h.cash_buy ? `하나은행 현찰 수수료(약 ${((h.cash_buy - h.base) / h.base * 100).toFixed(1)}%)나 송금 수수료(약 ${((h.send - h.base) / h.base * 100).toFixed(1)}%)가` : "은행 수수료(1~2%)가";
    $("bt-note").innerHTML =
      `<b>읽는 법:</b> 점수는 "지금 가격이 과거보다 싼가"는 정확히 보여 주지만, <b>앞으로 더 내려갈지는 예측하지 못합니다</b>. 2026년처럼 하락이 길게 이어지면 점수가 높던 날 뒤에도 더 싸지곤 했습니다. ` +
      `그래서 높은 점수에 몇 달 치를 몰아서 사는 것은 권하지 않습니다. 어떤 전략이든 매달 꾸준히 사는 것과 차이가 ±${spread.toFixed(1)}% 이내였고, ${fee} 훨씬 큽니다. ` +
      `점수는 <b>비싼 날 한꺼번에 사는 실수를 피하고, 싼 구간을 놓치지 않게 알려 주는 용도</b>로 쓰세요.<br>` +
      `<span class="muted">RSI, 모멘텀(1·3개월 추세)도 시험했지만 결과가 나아지지 않아 점수에서 뺐습니다. 과거 결과가 앞으로도 같다는 보장은 없습니다.</span>`;
  }

  // ---------------------------------------------------------------- 메일 알림 설정
  function liveSince() {
    const s = D.alert && D.alert.live_since;
    return s ? Date.parse(s) / 1000 : 0;
  }
  function repoPath() {
    if (D.repo) return D.repo;
    const h = location.hostname, p = location.pathname.split("/").filter(Boolean);
    return h.endsWith(".github.io") && p.length ? `${h.split(".")[0]}/${p[0]}` : "hongkp55555/gbp-fx-timer";
  }

  function renderAlert() {
    const A = D.alert || {};
    const mthr = A.threshold || D.threshold, dthr = A.daily_threshold || D.daily_threshold || 85;
    const stat = (k, v, s, cls = "") => `<div class="al-stat ${cls}"><p class="k">${k}</p><p class="v">${v}</p><p class="s">${s}</p></div>`;
    const last = (la, thr) => la ? `${la.date.slice(5).replace("-", "/")} · ${Math.round(la.score)}점` : "아직 없음";
    const peak = (lm) => lm ? `${Math.round(lm.score)}점` : "–";
    const au = A.audience || {};
    $("al-stats").innerHTML =
      stat("월간 알림", last(A.last_alert), `기준 ${mthr}점 · 감시 이후 최고 ${peak(A.live_max)}`) +
      stat("일간 알림", last(A.daily_last_alert), `기준 ${dthr}점 · 감시 이후 최고 ${peak(A.daily_live_max)}`) +
      stat("받는 사람", `${(au.admins || 0) + (au.subscribers || 0)}명`, `월간 ${(au.admins || 0) + (au.monthly || 0)}명 · 일간 ${(au.admins || 0) + (au.daily || 0)}명`) +
      (A.last_error
        ? stat("⚠ 최근 오류", kTime(Date.parse(A.last_error.at) / 1000), A.last_error.message.slice(0, 60), "warn")
        : stat("실시간 감시 시작", A.live_since ? kTime(liveSince()) : "–", "그 전 그래프 점수는 과거 재계산값"));
    $("thr-m").textContent = mthr;
    $("thr-d").textContent = dthr;
  }

  function initSubscribe() {
    const A = D.alert || {};
    const api = A.subscribe_api || "";
    const msg = (t, kind) => { const m = $("sub-msg"); m.textContent = t; m.className = "al-msg" + (kind ? " " + kind : ""); };
    if (!api) {
      $("sub-btn").disabled = true;
      msg("알림 신청 서버를 준비 중입니다. 곧 열립니다.");
      return;
    }
    $("sub-form").addEventListener("submit", async (e) => {
      e.preventDefault();
      const email = $("sub-email").value.trim();
      const monthly = $("opt-monthly").checked, daily = $("opt-daily").checked;
      if (!/^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/.test(email)) return msg("메일 주소를 확인해 주세요.", "err");
      if (!monthly && !daily) return msg("받을 알림을 하나 이상 골라 주세요.", "err");
      $("sub-btn").disabled = true;
      msg("신청하는 중…");
      try {
        // Content-Type 을 지정하지 않으면(text/plain) 브라우저가 사전 확인 요청 없이 바로 보낸다
        const res = await fetch(api, { method: "POST", body: JSON.stringify({ email, monthly, daily, website: $("sub-website").value }) });
        const out = await res.json();
        if (out.ok && out.status === "already") msg("이미 같은 알림을 받고 있는 주소입니다.", "ok");
        else if (out.ok) { msg("신청이 접수됐습니다. 관리자가 승인하면 안내 메일이 갑니다.", "ok"); $("sub-email").value = ""; }
        else msg({ invalid_email: "메일 주소를 확인해 주세요.", no_option: "받을 알림을 하나 이상 골라 주세요.", busy: "신청이 많아 잠시 뒤 다시 시도해 주세요." }[out.error] || "신청하지 못했습니다. 잠시 뒤 다시 시도해 주세요.", "err");
      } catch (err) {
        msg("서버에 연결하지 못했습니다. 잠시 뒤 다시 시도해 주세요.", "err");
      } finally {
        $("sub-btn").disabled = false;
      }
    });
  }

  // ---------------------------------------------------------------- 시작
  function renderAll() {
    renderAlert();
    renderGauge();
    renderTiles();
    renderConvert();
    renderBreakdown();
    renderBacktest();
    renderCharts();
  }
  renderClocks();
  setInterval(renderClocks, 30000);
  initConvert();
  initSubscribe();
  renderAll();
  $("ranges").addEventListener("click", (e) => {
    const b = e.target.closest("button"); if (!b) return;
    days = +b.dataset.days;
    $("ranges").querySelectorAll("button").forEach((x) => x.classList.toggle("on", x === b));
    renderCharts();
  });
  $("show-hana").addEventListener("change", renderCharts);
  let rz; window.addEventListener("resize", () => { clearTimeout(rz); rz = setTimeout(() => { renderTiles(); renderCharts(); }, 120); });
  window.matchMedia("(prefers-color-scheme: dark)").addEventListener("change", renderAll);
})();
