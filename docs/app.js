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
  const fmt = (v, d = 2) => v == null ? "–" : v.toLocaleString("ko-KR", { minimumFractionDigits: d, maximumFractionDigits: d });
  const dtf = new Intl.DateTimeFormat("ko-KR", { timeZone: "Asia/Seoul", month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: false });
  const fmtTime = (t) => dtf.format(new Date(t * 1000));
  const kstParts = (t) => { const d = new Date((t + KST) * 1000); return { y: d.getUTCFullYear(), m: d.getUTCMonth() + 1, d: d.getUTCDate() }; };

  const LEVEL_COLOR = { 4: "--good", 3: "--lvl-3", 2: "--lvl-2", 1: "--serious" };
  const LEVELS = [
    { lv: 4, range: "80–100", label: "지금 환전 추천" },
    { lv: 3, range: "65–79", label: "분할 환전 고려" },
    { lv: 2, range: "45–64", label: "보통" },
    { lv: 1, range: "0–44", label: "기다리기" },
  ];

  // ---------------------------------------------------------------- hero
  function renderHero() {
    const s = D.score;
    const color = css(LEVEL_COLOR[s.level]);
    $("score-num").textContent = Math.round(s.total);
    $("grade").innerHTML = `<i class="dot" style="background:${color}"></i>${s.label}`;
    $("advice").textContent = s.advice;

    const g = $("gauge");
    g.setAttribute("aria-label", `점수 ${Math.round(s.total)}점, 100점 만점`);
    g.innerHTML = `<div class="track"><div class="fill" style="width:${s.total}%;background:${color}"></div></div>` +
      [45, 65, 80].map((v) => `<i class="tick" style="left:calc(${v}% - 1px)"></i><span class="tick-label" style="left:${v}%">${v}</span>`).join("");

    $("rate").innerHTML = `${fmt(D.latest.rate)}<span class="unit">원</span>`;
    const ser = D.series;
    const tPrev = D.latest.t - DAY;
    let k = ser.t.findIndex((t) => t >= tPrev);
    if (k >= 0 && k < ser.t.length - 1) {
      const diff = D.latest.rate - ser.p[k];
      const pct = diff / ser.p[k] * 100;
      const cls = diff > 0 ? "up-bad" : "down-good";
      const arrow = diff > 0 ? "▲" : "▼";
      const word = diff > 0 ? "비싸짐" : "싸짐";
      $("rate-delta").innerHTML = `<span class="${cls}">${arrow} ${fmt(Math.abs(diff))}원 (${pct >= 0 ? "+" : ""}${pct.toFixed(2)}%) ${word}</span> · 24시간 전 대비`;
    }

    const h = D.hana;
    if (h && h.cash_buy) {
      $("cash-buy").innerHTML = `${fmt(h.cash_buy)}<span class="unit">원</span>`;
      $("send").textContent = `송금 보낼 때 ${fmt(h.send)}원 · 매매기준율 ${fmt(h.base)}원`;
    } else {
      $("send").textContent = "하나은행 고시환율을 불러오지 못했습니다";
    }

    const st = s.stats;
    $("range30").innerHTML = `${fmt(st.lo1y, 0)} ~ ${fmt(st.hi1y, 0)}원 <span class="tile-note">· 1년 중 ${Math.round(st.pct_1y)}%의 날보다 쌈</span>`;
    const pos = st.hi1y > st.lo1y ? (D.latest.rate - st.lo1y) / (st.hi1y - st.lo1y) * 100 : 50;
    $("range-bar").innerHTML = `<div class="rb-track"></div><div class="rb-dot" style="left:${pos}%" title="현재"></div>` +
      `<span class="rb-lab" style="left:0;top:18px">최저</span><span class="rb-lab" style="right:0;top:18px">최고</span>`;
    $("range-bar").style.marginBottom = "12px";

    const gen = new Date(D.generated_at).getTime() / 1000;
    const stale = gen - D.latest.t > 6 * 3600 ? " · <span class='up-bad'>시세가 6시간 넘게 갱신되지 않았습니다 (주말이면 정상)</span>" : "";
    $("meta").innerHTML = `시세 기준 <b>${fmtTime(D.latest.t)}</b> · 업데이트 ${fmtTime(gen)} (한국시간)${stale}<br>누적 데이터 ${D.data_points.toLocaleString()}시간 · 알림 기준 ${D.threshold}점`;
  }

  // ---------------------------------------------------------------- 토스 환전 계산
  // 토스는 환율을 공개 API로 주지 않아 하나은행 매매기준율 + 송금 스프레드로 추정 (fx/notify.py toss_rate 와 같은 식)
  const TC = Object.assign({ preferential_pct: 50, fallback_spread_pct: 1.0, gbp_amount: 1000, krw_amount: 1000000 }, D.toss || {});
  let pref = TC.preferential_pct;
  const parseNum = (s) => { const n = parseFloat(String(s).replace(/[^\d.]/g, "")); return isFinite(n) ? n : 0; };
  const won = (v) => Math.round(v).toLocaleString("ko-KR");

  function tossRate(p) {
    const h = D.hana;
    let base, spread, src;
    if (h && h.base && h.send) { base = h.base; spread = h.send - h.base; src = "하나은행 매매기준율과 송금 스프레드"; }
    else { base = D.latest.rate; spread = base * TC.fallback_spread_pct / 100; src = `시장 중간값과 기본 스프레드 ${TC.fallback_spread_pct}%`; }
    return { base, spread, src, rate: base + spread * (1 - p / 100) };
  }

  function renderConvert() {
    const r = tossRate(pref);
    const gbp = parseNum($("cv-gbp").value), krw = parseNum($("cv-krw").value);
    const st = D.score.stats;
    const lowRate = r.rate * st.lo30 / D.latest.rate;  // 30일 최저가였다면 (같은 스프레드 가정)
    const cash = D.hana && D.hana.cash_buy;

    $("cv-gbp-out").innerHTML = `${won(gbp * r.rate)}<span class="unit">원</span>`;
    const gNotes = [];
    if (cash) gNotes.push(`하나은행 현찰보다 <b class="down-good">${won(gbp * (cash - r.rate))}원</b> 덜 듦`);
    gNotes.push(`30일 최저가였다면 ${won(gbp * lowRate)}원 (${won(gbp * (r.rate - lowRate))}원 차이)`);
    $("cv-gbp-note").innerHTML = gNotes.join("<br>");

    $("cv-krw-out").innerHTML = `£${fmt(krw / r.rate)}`;
    const kNotes = [];
    if (cash) kNotes.push(`하나은행 현찰보다 <b class="down-good">£${fmt(krw / r.rate - krw / cash)}</b> 더 받음`);
    kNotes.push(`30일 최저가였다면 £${fmt(krw / lowRate)} (£${fmt(krw / lowRate - krw / r.rate)} 차이)`);
    $("cv-krw-note").innerHTML = kNotes.join("<br>");

    $("cv-foot").innerHTML =
      `적용 환율 <b>${fmt(r.rate)}원</b> = 매매기준율 ${fmt(r.base)} + 스프레드 ${fmt(r.spread)} × (1 − 우대 ${pref}%). ` +
      `토스는 환율을 공개하지 않아 ${r.src}로 추정했습니다. 토스뱅크 외화통장은 GBP 환율 우대 100%(환전 수수료 무료)를 안내하고 있으니, 실제 금액은 앱에서 확인하세요.`;
    $("pref").querySelectorAll("button").forEach((b) => b.classList.toggle("on", +b.dataset.pref === pref));
  }

  function initConvert() {
    const g = $("cv-gbp"), k = $("cv-krw");
    g.value = TC.gbp_amount.toLocaleString("ko-KR");
    k.value = TC.krw_amount.toLocaleString("ko-KR");
    const reformat = (inp, dec) => {
      const n = parseNum(inp.value);
      inp.value = n ? n.toLocaleString("ko-KR", { maximumFractionDigits: dec }) : "";
    };
    g.addEventListener("input", renderConvert);
    k.addEventListener("input", renderConvert);
    g.addEventListener("blur", () => reformat(g, 2));
    k.addEventListener("blur", () => reformat(k, 0));
    $("pref").addEventListener("click", (e) => {
      const b = e.target.closest("button"); if (!b) return;
      pref = +b.dataset.pref; renderConvert();
    });
    renderConvert();
  }

  function renderBreakdown() {
    $("breakdown").innerHTML = D.score.components.map((c) => `
      <div class="bd-group">
        <div class="bd-head"><span class="bd-name">${c.name}</span><span class="bd-score"><b>${Math.round(c.score)}</b> / ${c.max}</span></div>
        <div class="bd-bar"><i style="width:${c.score / c.max * 100}%"></i></div>
        <ul class="bd-items">${(c.items || []).map((it) => `
          <li><span class="bd-iname">${it.name}</span><span class="bd-idetail">${it.detail}</span><span class="bd-iscore">${Math.round(it.score)}<span class="muted">/${it.max}</span></span></li>`).join("")}
        </ul>
      </div>`).join("");
    $("levels").innerHTML = LEVELS.map((l) => `
      <li class="${l.lv === D.score.level ? "cur" : ""}">
        <span class="lv"><i style="background:${css(LEVEL_COLOR[l.lv])}"></i>${l.range}</span>
        <span class="desc">${l.label}</span>
      </li>`).join("");
  }

  // ---------------------------------------------------------------- chart helpers
  function el(name, attrs, parent) {
    const n = document.createElementNS(SVGNS, name);
    for (const k in attrs) n.setAttribute(k, attrs[k]);
    if (parent) parent.appendChild(n);
    return n;
  }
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
      el("text", { x: M.l - 8, y: sy(v) + 4, "text-anchor": "end", class: "axis-text" }, grid).textContent = yTickFmt(v);
    }
    el("line", { x1: M.l, x2: M.l + pw, y1: M.t + ph, y2: M.t + ph, stroke: css("--axis"), "stroke-width": 1 }, grid);
    for (const tk of xTicks(x0, x1, pw)) {
      if (tk.t < x0) continue;
      el("text", { x: sx(tk.t), y: height - 6, "text-anchor": "middle", class: "axis-text" }, grid).textContent = tk.label;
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

  // ---------------------------------------------------------------- charts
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
    const sc = { t: D.series.t.slice(si0), v: D.series.score.slice(si0) };
    const hana = $("show-hana").checked ? D.hana_history.filter((h) => h.t >= x0) : [];
    const sigs = D.signals.filter((s) => s.t >= x0);
    return { ts, ps, ma, x0, x1, sc, hana, sigs, reg: regression(ts, ps) };
  }

  function renderCharts() {
    const v = visibleData();
    state.v = v;
    const st = D.score.stats;

    // y 범위
    let lo = Math.min(...v.ps), hi = Math.max(...v.ps);
    for (const h of v.hana) { lo = Math.min(lo, h.cash_buy); hi = Math.max(hi, h.cash_buy); }
    const pad = (hi - lo) * 0.08 || 5;
    lo -= pad; hi += pad;

    const pc = frame($("price-chart"), 320, v.x0, v.x1, lo, hi, (n) => n.toLocaleString("ko-KR"));
    const { svg, sx, sy } = pc;

    // 최근 30일 범위 띠
    const b0 = Math.max(v.x0, D.latest.t - 30 * DAY);
    el("rect", { x: sx(b0), width: Math.max(0, sx(v.x1) - sx(b0)), y: sy(Math.min(st.hi30, hi)), height: Math.max(0, sy(Math.max(st.lo30, lo)) - sy(Math.min(st.hi30, hi))), fill: css("--band") }, svg);

    // 환율 영역 + 선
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

    for (const s of v.sigs) dot(svg, sx(s.t), sy(s.p), css("--good"), 5);
    const lastX = sx(v.ts[v.ts.length - 1]), lastY = sy(v.ps[v.ps.length - 1]);
    dot(svg, lastX, lastY, css("--s-rate"), 5);
    el("text", { x: lastX + 10, y: lastY + 4, class: "end-label" }, svg).textContent = fmt(v.ps[v.ps.length - 1]);
    const maEnd = v.ma[v.ma.length - 1];
    if (Math.abs(sy(maEnd) - lastY) > 16)
      el("text", { x: lastX + 10, y: sy(maEnd) + 4, class: "end-label sec" }, svg).textContent = fmt(maEnd, 0);

    // 점수 차트
    const thr = D.threshold;
    const scc = frame($("score-chart"), 150, v.x0, v.x1, 0, 100, (n) => String(n), [0, 50, thr, 100]);
    const s2 = scc.svg;
    el("line", { x1: scc.M.l, x2: scc.M.l + scc.pw, y1: scc.sy(thr), y2: scc.sy(thr), stroke: css("--good"), "stroke-width": 1.5 }, s2);
    el("text", { x: scc.M.l + scc.pw + 8, y: scc.sy(thr) + 4, class: "end-label sec" }, s2).textContent = `알림 ${thr}`;
    const dS = pathD(v.sc.t, v.sc.v, scc.sx, scc.sy);
    const firstS = v.sc.v.findIndex((x) => x != null);
    if (firstS >= 0) {
      el("path", { d: dS + `L${scc.sx(v.sc.t[v.sc.t.length - 1])},${scc.sy(0)}L${scc.sx(v.sc.t[firstS])},${scc.sy(0)}Z`, fill: css("--s-rate-wash") }, s2);
      line(s2, dS, css("--s-rate"), 2);
      const ls = v.sc.v[v.sc.v.length - 1];
      if (ls != null) {
        dot(s2, scc.sx(v.sc.t[v.sc.t.length - 1]), scc.sy(ls), css("--s-rate"), 4.5);
        if (Math.abs(scc.sy(ls) - scc.sy(thr)) > 14)
          el("text", { x: scc.sx(v.sc.t[v.sc.t.length - 1]) + 10, y: scc.sy(ls) + 4, class: "end-label" }, s2).textContent = `${Math.round(ls)}점`;
      }
    }
    state.pc = pc; state.scc = scc;
    renderLegend(v);
    attachHover();
  }

  function renderLegend(v) {
    const slope = v.reg ? v.reg.slope : 0;
    const items = [
      `<span><i class="key-line" style="border-color:${css("--s-rate")}"></i>환율 (${days === 0 ? "일별 종가" : "1시간 단위"})</span>`,
      `<span><i class="key-line" style="border-color:${css("--s-ma")}"></i>7일 이동평균</span>`,
      `<span><i class="key-line dash" style="border-color:${css("--trend")}"></i>추세선 (하루 ${slope >= 0 ? "+" : "−"}${fmt(Math.abs(slope))}원${slope >= 0 ? " ↗" : " ↘"})</span>`,
      `<span><i class="key-band" style="background:${css("--band")};box-shadow:inset 0 0 0 1px ${css("--grid")}"></i>최근 30일 범위</span>`,
      `<span><i class="key-dot" style="background:${css("--good")}"></i>매수 신호 (${D.threshold}점 돌파)</span>`,
    ];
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
      return { c, g, ln, dt };
    });
    const hide = () => { layers.forEach((l) => l.g.setAttribute("visibility", "hidden")); tip.hidden = true; };
    const move = (ev) => {
      const r = pc.svg.getBoundingClientRect();
      const x = ev.clientX - r.left;
      if (x < pc.M.l || x > pc.M.l + pc.pw) return hide();
      const t = v.x0 + (x - pc.M.l) / pc.pw * (v.x1 - v.x0);
      const i = nearest(v.ts, t), ti = v.ts[i];
      const si = nearest(v.sc.t, ti);
      const score = v.sc.t.length && Math.abs(v.sc.t[si] - ti) < (days === 0 ? DAY : 3600 * 2) ? v.sc.v[si] : null;
      const X = pc.sx(ti);
      layers[0].ln.setAttribute("x1", X); layers[0].ln.setAttribute("x2", X);
      layers[0].dt.setAttribute("cx", X); layers[0].dt.setAttribute("cy", pc.sy(v.ps[i]));
      layers[1].ln.setAttribute("x1", X); layers[1].ln.setAttribute("x2", X);
      layers[1].dt.setAttribute("visibility", score == null ? "hidden" : "visible");
      if (score != null) { layers[1].dt.setAttribute("cx", X); layers[1].dt.setAttribute("cy", scc.sy(score)); }
      layers.forEach((l) => l.g.setAttribute("visibility", "visible"));

      let hanaRow = "";
      if (v.hana.length) {
        const hk = bisect(v.hana.map((h) => h.t), ti + 1) - 1;
        if (hk >= 0) hanaRow = `<div class="tt-row"><span><i class="key-line" style="border-color:${css("--s-hana")}"></i>하나 현찰 살 때</span><b>${fmt(v.hana[hk].cash_buy)}</b></div>`;
      }
      tip.innerHTML = `<div class="tt-time">${days === 0 ? fmtTime(ti).replace(/\s\d\d:\d\d$/, "") + " 종가" : fmtTime(ti)}</div>
        <div class="tt-row"><span><i class="key-line" style="border-color:${css("--s-rate")}"></i>환율</span><b>${fmt(v.ps[i])}원</b></div>
        <div class="tt-row"><span><i class="key-line" style="border-color:${css("--s-ma")}"></i>7일 평균</span><b>${fmt(v.ma[i])}</b></div>
        ${hanaRow}
        <div class="tt-row"><span>환전 점수</span><b>${score == null ? "–" : Math.round(score) + "점"}</b></div>`;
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

  // ---------------------------------------------------------------- backtest
  function renderBacktest() {
    if (!BT || !BT.summary || !BT.summary.length || !BT.buckets) return;
    $("bt-card").hidden = false;
    $("bt-sub").textContent = `${BT.period} (${BT.months}개월) · 시간 단위 시세로 매 시점의 점수를 다시 계산해서, 그때 그 점수를 보고 행동했다면 어땠을지 시뮬레이션했습니다.`;
    const pm = (v) => `${v > 0 ? "+" : ""}${v.toFixed(2)}%`;

    $("bt-buckets").querySelector("tbody").innerHTML = BT.buckets.filter((b) => b.n).map((b) => `
      <tr><td>${b.name}</td><td class="num">${b.n}일</td>
        <td class="num">${b.later_higher_pct.toFixed(0)}%</td>
        <td class="num ${b.future_chg_pct < 0 ? "up-bad" : "down-good"}">${pm(b.future_chg_pct)} ${b.future_chg_pct < 0 ? "더 쌌음 (그날 산 건 손해)" : "더 비쌌음 (그날 산 건 이득)"}</td></tr>`).join("");

    $("bt-table").querySelector("tbody").innerHTML = BT.summary.map((s) => {
      const p = s.vs_avg_pct, save = s.krw_per_1000gbp;
      const rowCls = s.key === "avg" ? "mine" : "";
      return `<tr class="${rowCls}"><td>${s.name}${s.note ? ` <span class="muted">· ${s.note}</span>` : ""}</td>
        <td class="num">${fmt(s.unit_price)}원</td>
        <td class="num ${p < 0 ? "down-good" : p > 0 ? "up-bad" : ""}">${s.key === "avg" ? "기준" : pm(p)}</td>
        <td class="num ${save > 0 ? "down-good" : save < 0 ? "up-bad" : ""}">${s.key === "avg" ? "–" : `${save >= 0 ? "+" : "−"}${Math.abs(save).toLocaleString()}원`}</td></tr>`;
    }).join("");

    const spread = Math.max(...BT.summary.map((s) => Math.abs(s.vs_avg_pct)));
    const h = D.hana;
    const fee = h && h.cash_buy ? `하나은행 현찰 수수료(매매기준율 대비 약 ${((h.cash_buy - h.base) / h.base * 100).toFixed(1)}%)나 송금 수수료(약 ${((h.send - h.base) / h.base * 100).toFixed(1)}%)가` : "은행 수수료(1~2%)가";
    $("bt-note").innerHTML =
      `<b>읽는 법:</b> 점수는 "지금 가격이 과거보다 싼가"는 정확히 보여 주지만, <b>앞으로 더 내려갈지는 예측하지 못합니다</b>. 2026년처럼 하락이 길게 이어지면 점수가 높던 날 뒤에도 더 싸지곤 했습니다. ` +
      `그래서 높은 점수에 몇 달 치를 몰아서 사는 것은 권하지 않습니다. 어떤 전략이든 매달 꾸준히 사는 것과의 차이가 ±${spread.toFixed(1)}% 이내였고, ${fee} 훨씬 큽니다. ` +
      `점수는 <b>비싼 날 한꺼번에 사는 실수를 피하고, 싼 구간을 놓치지 않게 알려 주는 용도</b>로 쓰세요.<br>` +
      `<span class="muted">RSI, 모멘텀(1·3개월 추세)도 시험했지만 결과가 나아지지 않아 점수에서 뺐습니다. 과거 결과가 앞으로도 같다는 보장은 없습니다.</span>`;
  }

  // ---------------------------------------------------------------- init
  renderHero();
  initConvert();
  renderBreakdown();
  renderBacktest();
  renderCharts();
  $("ranges").addEventListener("click", (e) => {
    const b = e.target.closest("button"); if (!b) return;
    days = +b.dataset.days;
    $("ranges").querySelectorAll("button").forEach((x) => x.classList.toggle("on", x === b));
    renderCharts();
  });
  $("show-hana").addEventListener("change", renderCharts);
  let rz; window.addEventListener("resize", () => { clearTimeout(rz); rz = setTimeout(renderCharts, 120); });
  window.matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => { renderHero(); renderBreakdown(); renderCharts(); });
})();
