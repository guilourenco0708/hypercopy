/* HyperCopy online: dados reais da Hyperliquid direto no browser (sem servidor). */
(() => {
  "use strict";

  const API = "https://api.hyperliquid.xyz/info";
  const LB_URL = "https://stats-data.hyperliquid.xyz/Mainnet/leaderboard";
  const CFG = {
    topN: 6, minAV: 100000, minMonthVlm: 1e6, maxTurnover: 200,
    copyScale: 1, maxLev: 3, maxPos: 0.35, minTrade: 15, rebalance: 0.15,
    fee: 0.00045, slip: 0.0005, start: 10000,
  };
  const INTERVALS = { "5m": [300, 144], "15m": [900, 192], "1h": [3600, 168], "4h": [14400, 180], "1d": [86400, 365] };

  // ------------------------------------------------------------ utilidades
  const $ = (id) => document.getElementById(id);
  const usd = new Intl.NumberFormat("pt-PT", { style: "currency", currency: "USD", maximumFractionDigits: 2 });
  const usd0 = new Intl.NumberFormat("pt-PT", { style: "currency", currency: "USD", maximumFractionDigits: 0 });
  const compact = new Intl.NumberFormat("pt-PT", { notation: "compact", maximumFractionDigits: 2 });
  const pct = (x, d = 2) => `${x >= 0 ? "+" : ""}${(x * 100).toFixed(d)}%`;
  const signed = (x) => `${x >= 0 ? "+" : "−"}${usd.format(Math.abs(x))}`;
  const cls = (x) => (x > 0 ? "up" : x < 0 ? "down" : "");
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const short = (a) => `${a.slice(0, 6)}…${a.slice(-4)}`;
  const fmtPx = (p) => {
    if (!isFinite(p) || p === 0) return "—";
    if (p >= 1000) return p.toLocaleString("pt-PT", { maximumFractionDigits: 1 });
    if (p >= 1) return p.toLocaleString("pt-PT", { minimumFractionDigits: 2, maximumFractionDigits: 4 });
    return p.toPrecision(4);
  };
  const ago = (ms) => {
    const s = Math.max(0, (Date.now() - ms) / 1000);
    if (s < 60) return `há ${Math.round(s)}s`;
    if (s < 3600) return `há ${Math.round(s / 60)} min`;
    return `há ${Math.round(s / 3600)} h`;
  };
  const clock = (ms) => new Date(ms).toLocaleTimeString("pt-PT", { hour: "2-digit", minute: "2-digit", second: "2-digit" });
  function hue(str) { let h = 0; for (const c of String(str)) h = (h * 31 + c.charCodeAt(0)) % 360; return h; }
  const coinColor = (c) => `hsl(${hue(c)} 80% 68%)`;
  const avatar = (a) => { const h = hue(a); return `linear-gradient(135deg, hsl(${h} 85% 65%), hsl(${(h + 70) % 360} 80% 55%))`; };

  async function post(body) {
    const r = await fetch(API, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    if (r.status === 429) throw new Error("a API da Hyperliquid pediu para abrandar (429)");
    if (!r.ok) throw new Error(`API respondeu ${r.status}`);
    return r.json();
  }

  // ---------------------------------------------------------------- estado
  const S = {
    markets: [], byKey: {}, perpPx: {},
    leaders: [], snaps: {}, lbTotal: 0, lbAt: 0,
    sel: "BTC", interval: "1h", candles: [],
    tab: "markets", filter: "all", sort: "vol", asc: false, query: "",
    favs: new Set(JSON.parse(localStorage.getItem("hc_favs") || "[]")),
    pinned: JSON.parse(localStorage.getItem("hc_pinned") || "[]"),
    sparks: {}, lastOk: 0, errors: 0,
  };

  // ============================================================ MERCADOS
  async function loadMarkets() {
    const [perp, spot] = await Promise.all([
      post({ type: "metaAndAssetCtxs" }),
      post({ type: "spotMetaAndAssetCtxs" }).catch(() => null),
    ]);
    const list = [];
    perp[0].universe.forEach((u, i) => {
      const c = perp[1][i];
      if (!c || u.isDelisted) return;
      const px = +(c.midPx ?? c.markPx);
      const prev = +c.prevDayPx;
      if (!px) return;
      list.push({ key: u.name, name: u.name, type: "perp", px, prev, chg: prev ? px / prev - 1 : 0,
        vol: +c.dayNtlVlm, oi: +c.openInterest * px, funding: +c.funding, maxLev: u.maxLeverage, szd: u.szDecimals });
    });
    if (spot) {
      const tokens = spot[0].tokens;
      const uni = {};
      spot[0].universe.forEach((u) => { uni[u.name] = u; });
      spot[1].forEach((c) => {
        const u = uni[c.coin];
        if (!u) return;
        const base = tokens[u.tokens[0]]?.name, quote = tokens[u.tokens[1]]?.name;
        const px = +(c.midPx ?? c.markPx);
        const prev = +c.prevDayPx;
        if (!base || !px) return;
        list.push({ key: c.coin, name: `${base}/${quote}`, base, type: "spot", px, prev, chg: prev ? px / prev - 1 : 0,
          vol: +c.dayNtlVlm, oi: 0, funding: null });
      });
    }
    S.markets = list;
    S.byKey = Object.fromEntries(list.map((m) => [m.key, m]));
    S.perpPx = Object.fromEntries(list.filter((m) => m.type === "perp").map((m) => [m.key, m.px]));
  }

  async function loadCandles(key, interval) {
    const [step, n] = INTERVALS[interval];
    const end = Date.now();
    const raw = await post({ type: "candleSnapshot", req: { coin: key, interval, startTime: end - step * n * 1000, endTime: end } });
    return raw.map((k) => ({ t: k.t, o: +k.o, h: +k.h, l: +k.l, c: +k.c, v: +k.v }));
  }

  async function loadSparks() {
    const top = topPerps();
    await Promise.all(top.map(async (m) => {
      try { S.sparks[m.key] = (await loadCandles(m.key, "1h")).slice(-24).map((k) => k.c); } catch { /* ignora */ }
    }));
    renderTiles();
  }

  const topPerps = () => S.markets.filter((m) => m.type === "perp").sort((a, b) => b.vol - a.vol).slice(0, 6);

  function sparkSvg(vals, up) {
    if (!vals || vals.length < 2) return "<svg></svg>";
    const W = 200, H = 42, mn = Math.min(...vals), mx = Math.max(...vals);
    const pts = vals.map((v, i) => `${(i / (vals.length - 1)) * W},${H - 3 - ((v - mn) / (mx - mn || 1)) * (H - 6)}`).join(" ");
    const c = up ? "#3ee6a8" : "#ff6b8b";
    return `<svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none"><polyline points="${pts}" fill="none" stroke="${c}" stroke-width="2" stroke-linejoin="round"/></svg>`;
  }

  function renderTiles() {
    $("tiles").innerHTML = topPerps().map((m) => `
      <article class="glass tile${m.key === S.sel ? " on" : ""}" data-k="${esc(m.key)}">
        <div class="tile-top"><span>${esc(m.name)}</span><span class="small ${cls(m.chg)}">${pct(m.chg)}</span></div>
        <div class="tile-px">${fmtPx(m.px)}</div>
        ${sparkSvg(S.sparks[m.key], m.chg >= 0)}
      </article>`).join("");
  }

  function renderMarketTable() {
    const q = S.query.trim().toUpperCase();
    let rows = S.markets.filter((m) => {
      if (S.filter === "perp" && m.type !== "perp") return false;
      if (S.filter === "spot" && m.type !== "spot") return false;
      if (S.filter === "fav" && !S.favs.has(m.key)) return false;
      return !q || m.name.toUpperCase().includes(q);
    });
    const k = S.sort, dir = S.asc ? 1 : -1;
    rows.sort((a, b) => k === "name" ? dir * a.name.localeCompare(b.name) : dir * ((a[k] ?? -1e18) - (b[k] ?? -1e18)));
    const nPerp = S.markets.filter((m) => m.type === "perp").length;
    $("mktCount").textContent = `${S.markets.length} mercados (${nPerp} perps, ${S.markets.length - nPerp} spot) · a mostrar ${rows.length}`;
    $("mktEmpty").hidden = rows.length > 0;
    $("mktBody").innerHTML = rows.map((m) => `
      <tr data-k="${esc(m.key)}" class="${m.key === S.sel ? "on" : ""}">
        <td><button class="star${S.favs.has(m.key) ? " on" : ""}" data-fav="${esc(m.key)}" aria-label="Favorito">${S.favs.has(m.key) ? "★" : "☆"}</button></td>
        <td><div class="coin"><span class="coin-ico" style="background:${coinColor(m.base || m.name)}">${esc((m.base || m.name).slice(0, 3))}</span>${esc(m.name)}<span class="tag ${m.type}">${m.type === "perp" ? `PERP ${m.maxLev}×` : "SPOT"}</span></div></td>
        <td class="r num">${fmtPx(m.px)}</td>
        <td class="r num ${cls(m.chg)}">${pct(m.chg)}</td>
        <td class="r num">${usd0.format(m.vol)}</td>
        <td class="r num">${m.oi ? usd0.format(m.oi) : "—"}</td>
        <td class="r num ${m.funding == null ? "" : cls(m.funding)}">${m.funding == null ? "—" : pct(m.funding, 4)}</td>
      </tr>`).join("");
  }

  function renderSelected() {
    const m = S.byKey[S.sel];
    if (!m) return;
    const label = m.base || m.name;
    $("selIco").textContent = label.slice(0, 3);
    $("selIco").style.background = coinColor(label);
    $("selType").textContent = m.type === "perp" ? `Perpétuo · até ${m.maxLev}×` : "Spot";
    $("selName").textContent = m.name;
    $("selStar").textContent = S.favs.has(m.key) ? "★" : "☆";
    $("selStar").className = `star${S.favs.has(m.key) ? " on" : ""}`;
    $("selPx").textContent = fmtPx(m.px);
    $("selChg").className = `delta ${cls(m.chg)}`;
    $("selChg").textContent = `${pct(m.chg)} nas últimas 24h`;
    const day = S.candles.length ? S.candles : [];
    const hi = day.length ? Math.max(...day.map((k) => k.h)) : 0, lo = day.length ? Math.min(...day.map((k) => k.l)) : 0;
    const stat = (l, v, c = "") => `<div class="stat"><div class="label">${l}</div><div class="${c}">${v}</div></div>`;
    $("selStats").innerHTML = [
      stat("Volume 24h", usd0.format(m.vol)),
      m.type === "perp" ? stat("Open interest", usd0.format(m.oi)) : "",
      m.type === "perp" ? stat("Funding 1h", pct(m.funding, 4), cls(m.funding)) : "",
      stat(`Máximo (${S.interval} · janela)`, fmtPx(hi)),
      stat(`Mínimo (${S.interval} · janela)`, fmtPx(lo)),
    ].join("");

    // traders seguidos com posição nesta moeda
    const holders = S.leaders.map((l) => ({ l, p: S.snaps[l.address]?.positions[m.key] })).filter((x) => x.p);
    $("selWho").innerHTML = m.type !== "perp" ? "" : holders.length
      ? `<span class="muted small">Traders seguidos nesta moeda:</span>` + holders.map(({ l, p }) =>
        `<span class="chip ${p.notional > 0 ? "long" : "short"}">${p.notional > 0 ? "▲ long" : "▼ short"} ${esc(l.name || short(l.address))} · ${usd0.format(Math.abs(p.notional))}</span>`).join("")
      : `<span class="muted small">Nenhum dos traders seguidos tem posição em ${esc(m.name)}.</span>`;
  }

  async function refreshCandles() {
    const key = S.sel, iv = S.interval;
    try {
      const c = await loadCandles(key, iv);
      if (key !== S.sel || iv !== S.interval) return;
      S.candles = c;
      $("candleEmpty").hidden = c.length > 1;
      if (c.length < 2) $("candleEmpty").textContent = "Sem velas para esta moeda.";
      renderCandles();
      renderSelected();
    } catch (e) {
      $("candleEmpty").hidden = false;
      $("candleEmpty").textContent = `Não foi possível carregar o gráfico: ${e.message}`;
    }
  }

  function renderCandles() {
    const svg = $("candleSvg"), data = S.candles;
    if (data.length < 2) { svg.innerHTML = ""; return; }
    const W = svg.clientWidth || 900, H = svg.clientHeight || 380;
    svg.setAttribute("viewBox", `0 0 ${W} ${H}`);
    const padR = 64, volH = H * 0.18, priceH = H - volH - 10;
    const lo = Math.min(...data.map((k) => k.l)), hi = Math.max(...data.map((k) => k.h));
    const m = (hi - lo || hi * 0.01) * 0.06;
    const y0 = lo - m, y1 = hi + m;
    const vmax = Math.max(...data.map((k) => k.v)) || 1;
    const step = (W - padR) / data.length;
    const bw = Math.max(1, step * 0.65);
    const Y = (p) => 4 + (1 - (p - y0) / (y1 - y0)) * (priceH - 8);
    let grid = "";
    for (let i = 0; i <= 4; i++) {
      const p = y0 + ((y1 - y0) * i) / 4, y = Y(p);
      grid += `<line x1="0" x2="${W - padR}" y1="${y}" y2="${y}" stroke="rgba(255,255,255,.06)" stroke-dasharray="3 6"/>
        <text x="${W - padR + 8}" y="${y + 4}" fill="rgba(226,232,255,.5)" font-size="11" font-family="JetBrains Mono, monospace">${fmtPx(p)}</text>`;
    }
    let bars = "";
    data.forEach((k, i) => {
      const x = i * step + step / 2;
      const up = k.c >= k.o, col = up ? "#3ee6a8" : "#ff6b8b";
      const top = Y(Math.max(k.o, k.c)), bot = Y(Math.min(k.o, k.c));
      const vh = (k.v / vmax) * volH;
      bars += `<line x1="${x}" x2="${x}" y1="${Y(k.h)}" y2="${Y(k.l)}" stroke="${col}" stroke-width="1"/>
        <rect x="${x - bw / 2}" y="${top}" width="${bw}" height="${Math.max(1, bot - top)}" fill="${col}" rx="1"/>
        <rect x="${x - bw / 2}" y="${H - vh}" width="${bw}" height="${vh}" fill="${col}" opacity=".25"/>`;
    });
    const last = data[data.length - 1];
    const ly = Y(last.c), lc = last.c >= last.o ? "#3ee6a8" : "#ff6b8b";
    svg.innerHTML = `${grid}${bars}
      <line x1="0" x2="${W - padR}" y1="${ly}" y2="${ly}" stroke="${lc}" stroke-dasharray="2 3" opacity=".8"/>
      <rect x="${W - padR + 2}" y="${ly - 10}" width="${padR - 4}" height="20" rx="5" fill="${lc}"/>
      <text x="${W - padR + 8}" y="${ly + 4}" fill="#061019" font-size="11" font-weight="700" font-family="JetBrains Mono, monospace">${fmtPx(last.c)}</text>
      <line id="ccx" y1="0" y2="${H}" stroke="rgba(255,255,255,.25)" visibility="hidden"/>`;
    const tip = $("candleTip"), cx = svg.querySelector("#ccx");
    svg.onmousemove = (e) => {
      const r = svg.getBoundingClientRect();
      const i = Math.max(0, Math.min(data.length - 1, Math.floor(((e.clientX - r.left) / r.width) * W / step)));
      const k = data[i], x = i * step + step / 2;
      cx.setAttribute("x1", x); cx.setAttribute("x2", x); cx.setAttribute("visibility", "visible");
      tip.hidden = false;
      tip.style.left = `${(x / W) * r.width}px`; tip.style.top = `${(Y(k.h) / H) * r.height}px`;
      const ch = k.c / k.o - 1;
      tip.innerHTML = `<b>${fmtPx(k.c)} <span class="${cls(ch)}">${pct(ch)}</span></b>A ${fmtPx(k.o)} · M ${fmtPx(k.h)} · m ${fmtPx(k.l)}<br>${new Date(k.t).toLocaleString("pt-PT", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" })}`;
    };
    svg.onmouseleave = () => { tip.hidden = true; cx.setAttribute("visibility", "hidden"); };
  }

  function selectCoin(key) {
    if (!S.byKey[key] || key === S.sel) return;
    S.sel = key;
    S.candles = [];
    $("candleSvg").innerHTML = "";
    $("candleEmpty").hidden = false;
    $("candleEmpty").textContent = "A carregar velas…";
    renderSelected(); renderTiles(); renderMarketTable();
    refreshCandles();
  }

  // ============================================================ TRADERS
  function windows(row) {
    const out = {};
    for (const [name, p] of row.windowPerformances || []) out[name] = { pnl: +p.pnl || 0, roi: +p.roi || 0, vlm: +p.vlm || 0 };
    return out;
  }

  function scoreRow(row) {
    const address = (row.ethAddress || "").toLowerCase();
    const av = +row.accountValue || 0;
    const w = windows(row);
    if (!address || !w.week || !w.month || !w.allTime) return null;
    if (av < CFG.minAV) return null;
    if (w.month.pnl <= 0 || w.allTime.pnl <= 0 || w.week.pnl < 0) return null;
    if (w.month.vlm < CFG.minMonthVlm || w.month.vlm / av > CFG.maxTurnover) return null;
    const score = 0.45 * Math.tanh(w.month.roi) + 0.25 * Math.tanh(w.week.roi * 2) + 0.30 * Math.tanh(w.allTime.roi / 2) + 0.01 * Math.log10(Math.max(av, 1));
    if (score <= 0) return null;
    return { address, name: row.displayName || null, accountValue: av, weekRoi: w.week.roi, monthRoi: w.month.roi,
      allRoi: w.allTime.roi, monthPnl: w.month.pnl, allPnl: w.allTime.pnl, score };
  }

  async function loadLeaders() {
    const rows = (await (await fetch(LB_URL)).json()).leaderboardRows || [];
    S.lbTotal = rows.length;
    const scored = rows.map(scoreRow).filter(Boolean).sort((a, b) => b.score - a.score);
    const chosen = scored.slice(0, CFG.topN);
    const avg = chosen.reduce((a, c) => a + c.score, 0) / (chosen.length || 1);
    const byAddr = Object.fromEntries(rows.map((r) => [String(r.ethAddress).toLowerCase(), r]));
    for (const addr of S.pinned) {
      if (chosen.some((c) => c.address === addr)) { chosen.find((c) => c.address === addr).pinned = true; continue; }
      const r = byAddr[addr];
      const w = r ? windows(r) : {};
      chosen.push({ address: addr, name: r?.displayName || null, accountValue: +(r?.accountValue || 0),
        weekRoi: w.week?.roi || 0, monthRoi: w.month?.roi || 0, allRoi: w.allTime?.roi || 0, score: avg || 1, pinned: true });
    }
    const tot = chosen.reduce((a, c) => a + c.score, 0) || 1;
    chosen.forEach((c) => { c.weight = c.score / tot; });
    // mantém históricos já carregados
    const old = Object.fromEntries(S.leaders.map((l) => [l.address, l]));
    chosen.forEach((c) => { if (old[c.address]?.history) c.history = old[c.address].history; });
    S.leaders = chosen;
    S.lbAt = Date.now();
    chosen.forEach(loadHistory);
  }

  async function loadHistory(l) {
    if (l.history) return;
    try {
      const p = Object.fromEntries(await post({ type: "portfolio", user: l.address }));
      l.history = (p.month?.accountValueHistory || []).map(([t, v]) => [t, +v]);
      l.pnlMonth = p.month?.pnlHistory?.length ? +p.month.pnlHistory[p.month.pnlHistory.length - 1][1] : null;
      if (S.tab === "traders") renderLeaders();
    } catch { l.history = []; }
  }

  function parseState(st) {
    const equity = +(st.marginSummary?.accountValue || 0);
    const positions = {};
    for (const ap of st.assetPositions || []) {
      const p = ap.position || {};
      const szi = +p.szi || 0;
      if (!szi) continue;
      const val = Math.abs(+p.positionValue || 0);
      positions[p.coin] = { size: szi, entry: +p.entryPx || 0, notional: szi > 0 ? val : -val, upnl: +p.unrealizedPnl || 0, lev: p.leverage?.value };
    }
    return { equity, positions };
  }

  async function loadSnaps() {
    await Promise.all(S.leaders.map(async (l) => {
      try { S.snaps[l.address] = parseState(await post({ type: "clearinghouseState", user: l.address })); } catch { /* mantém o anterior */ }
    }));
  }

  function consensus() {
    const live = S.leaders.filter((l) => S.snaps[l.address]?.equity > 0);
    const wsum = live.reduce((a, l) => a + l.weight, 0);
    const exp = {}, votes = {};
    if (!wsum) return { exp, votes };
    for (const l of live) {
      const s = S.snaps[l.address], w = l.weight / wsum;
      for (const [coin, p] of Object.entries(s.positions)) {
        const f = p.notional / s.equity;
        exp[coin] = (exp[coin] || 0) + w * f;
        votes[coin] = votes[coin] || { long: 0, short: 0 };
        votes[coin][f > 0 ? "long" : "short"]++;
      }
    }
    return { exp, votes };
  }

  function lineSvg(pts, H = 90) {
    if (!pts || pts.length < 2) return `<div class="chart-empty muted small">${pts ? "Sem histórico" : "A carregar histórico…"}</div>`;
    const W = 340, xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
    const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
    const X = (t) => ((t - x0) / (x1 - x0 || 1)) * W, Y = (v) => H - 4 - ((v - y0) / (y1 - y0 || 1)) * (H - 8);
    const d = pts.map((p, i) => `${i ? "L" : "M"}${X(p[0]).toFixed(1)},${Y(p[1]).toFixed(1)}`).join(" ");
    const up = ys[ys.length - 1] >= ys[0], c = up ? "#50f2d0" : "#ff6b8b", id = `g${Math.random().toString(36).slice(2, 8)}`;
    return `<svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none"><defs><linearGradient id="${id}" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stop-color="${c}" stop-opacity=".35"/><stop offset="1" stop-color="${c}" stop-opacity="0"/></linearGradient></defs>
      <path d="${d} L${W},${H} L0,${H} Z" fill="url(#${id})"/><path d="${d}" fill="none" stroke="${c}" stroke-width="2"/></svg>`;
  }

  function renderLeaders() {
    $("lbInfo").textContent = S.lbAt
      ? `${S.leaders.length} carteiras reais escolhidas entre ${S.lbTotal.toLocaleString("pt-PT")} traders do leaderboard · atualizado ${ago(S.lbAt)}`
      : "A ler o leaderboard…";
    const el = $("leaders");
    if (!S.leaders.length) { el.innerHTML = `<div class="glass card empty muted">A escolher os melhores traders…</div>`; return; }
    el.innerHTML = S.leaders.map((l) => {
      const s = S.snaps[l.address];
      const pos = s ? Object.entries(s.positions).sort((a, b) => Math.abs(b[1].notional) - Math.abs(a[1].notional)) : [];
      const chips = pos.slice(0, 8).map(([c, p]) => `<span class="chip ${p.notional > 0 ? "long" : "short"}" data-k="${esc(c)}" style="cursor:pointer">${p.notional > 0 ? "▲" : "▼"} ${esc(c)} ${compact.format(Math.abs(p.notional))}$ <span class="${cls(p.upnl)}">${p.upnl >= 0 ? "+" : "−"}${compact.format(Math.abs(p.upnl))}</span></span>`).join("")
        + (pos.length > 8 ? `<span class="chip">+${pos.length - 8}</span>` : "");
      const upnl = pos.reduce((a, [, p]) => a + p.upnl, 0);
      const gross = pos.reduce((a, [, p]) => a + Math.abs(p.notional), 0);
      return `<article class="glass leader">
        <div class="leader-top">
          <div class="avatar" style="background:${avatar(l.address)}"></div>
          <div style="min-width:0">
            <div class="leader-name"><a href="https://app.hyperliquid.xyz/explorer/address/${esc(l.address)}" target="_blank" rel="noopener">${esc(l.name || short(l.address))}</a>${l.pinned ? `<span class="tag-pin">SEGUIDO</span><button class="rm" data-rm="${esc(l.address)}" title="Deixar de seguir">✕</button>` : ""}</div>
            <div class="leader-addr">${esc(l.address)}</div>
          </div>
          <div class="weight"><b>${(l.weight * 100).toFixed(0)}%</b><span class="muted small">peso</span></div>
        </div>
        <div class="stats">
          <div class="stat"><div class="label">Capital</div><div>${s ? compact.format(s.equity) : compact.format(l.accountValue)}$</div></div>
          <div class="stat"><div class="label">ROI semana</div><div class="${cls(l.weekRoi)}">${pct(l.weekRoi, 1)}</div></div>
          <div class="stat"><div class="label">ROI mês</div><div class="${cls(l.monthRoi)}">${pct(l.monthRoi, 1)}</div></div>
          <div class="stat"><div class="label">Alavancagem</div><div>${s && s.equity ? (gross / s.equity).toFixed(2) + "×" : "—"}</div></div>
          <div class="stat"><div class="label">PnL aberto</div><div class="${cls(upnl)}">${s ? signed(upnl) : "—"}</div></div>
          <div class="stat"><div class="label">ROI total</div><div class="${cls(l.allRoi)}">${pct(l.allRoi, 0)}</div></div>
        </div>
        <div><div class="label" style="margin-bottom:6px">Capital nos últimos 30 dias</div><div class="mini-chart">${lineSvg(l.history)}</div></div>
        <div class="chips">${chips || '<span class="muted small">Sem posições abertas agora</span>'}</div>
      </article>`;
    }).join("");
    renderConsensus();
  }

  function renderConsensus() {
    const { exp, votes } = consensus();
    const rows = Object.entries(exp).sort((a, b) => Math.abs(b[1]) - Math.abs(a[1])).slice(0, 14);
    if (!rows.length) { $("consensus").innerHTML = `<div class="empty muted">A ler as posições dos traders…</div>`; return; }
    const mx = Math.max(...rows.map(([, v]) => Math.abs(v))) || 1;
    $("consensus").innerHTML = rows.map(([c, v]) => `
      <div class="cons-row" data-k="${esc(c)}">
        <b>${esc(c)}</b>
        <div class="bar l"><i style="width:${v < 0 ? (Math.abs(v) / mx) * 100 : 0}%"></i></div>
        <div class="bar r"><i style="width:${v > 0 ? (v / mx) * 100 : 0}%"></i></div>
        <span class="num ${cls(v)}">${pct(v, 1)} <span class="muted small">${votes[c].long}▲ ${votes[c].short}▼</span></span>
      </div>`).join("");
  }

  // ============================================================ COPY BOT (simulação)
  const freshPaper = () => ({ cash: CFG.start, start: CFG.start, pos: {}, trades: [], hist: [], fees: 0, running: true, created: Date.now() });
  let P = (() => { try { return JSON.parse(localStorage.getItem("hc_paper")) || freshPaper(); } catch { return freshPaper(); } })();
  const savePaper = () => localStorage.setItem("hc_paper", JSON.stringify(P));
  const pxOf = (c, fallback) => S.perpPx[c] || fallback;
  const paperEquity = () => P.cash + Object.entries(P.pos).reduce((a, [c, p]) => a + p.size * (pxOf(c, p.entry) - p.entry), 0);

  function paperFill(coin, isBuy, size, px, reason) {
    const fill = px * (isBuy ? 1 + CFG.slip : 1 - CFG.slip);
    const fee = size * fill * CFG.fee;
    P.cash -= fee; P.fees += fee;
    const signedSz = isBuy ? size : -size;
    const p = P.pos[coin] || { size: 0, entry: 0 };
    const old = p.size, nw = old + signedSz;
    let entry = p.entry, realized = 0;
    if (old === 0 || (old > 0) === (signedSz > 0)) entry = (old * entry + signedSz * fill) / nw;
    else {
      realized = Math.min(Math.abs(signedSz), Math.abs(old)) * (fill - entry) * (old > 0 ? 1 : -1);
      if (Math.abs(signedSz) > Math.abs(old)) entry = fill;
    }
    P.cash += realized;
    if (Math.abs(nw) < 1e-12) delete P.pos[coin]; else P.pos[coin] = { size: nw, entry };
    P.trades.unshift({ t: Date.now(), coin, side: isBuy ? "buy" : "sell", size, px: fill, usd: size * fill, realized, reason });
    P.trades = P.trades.slice(0, 150);
  }

  function copyTick() {
    if (!P.running || !Object.keys(S.snaps).length) return;
    const eq = paperEquity();
    const { exp, votes } = consensus();
    const targets = {};
    for (const [c, f] of Object.entries(exp)) {
      if (!S.perpPx[c] || Math.abs(f) < 1e-9 || votes[c][f > 0 ? "long" : "short"] < 1) continue;
      targets[c] = Math.max(-CFG.maxPos * eq, Math.min(CFG.maxPos * eq, f * eq * CFG.copyScale));
    }
    const gross = Object.values(targets).reduce((a, v) => a + Math.abs(v), 0), cap = CFG.maxLev * eq;
    if (gross > cap) for (const c in targets) targets[c] *= cap / gross;
    P.targets = targets;
    const coins = new Set([...Object.keys(targets), ...Object.keys(P.pos)]);
    const orders = [];
    for (const c of coins) {
      const px = S.perpPx[c];
      if (!px) continue;
      const cur = P.pos[c]?.size || 0, tgt = targets[c] || 0, curUsd = cur * px;
      if (Math.abs(tgt) < CFG.minTrade && cur) { orders.push([0, c, cur < 0, Math.abs(cur), px, "fecho (traders saíram)"]); continue; }
      const diff = tgt - curUsd;
      if (Math.abs(diff) < Math.max(CFG.minTrade, CFG.rebalance * Math.abs(tgt))) continue;
      const q = 10 ** (S.byKey[c]?.szd ?? 4);
      const size = Math.floor((Math.abs(diff) / px) * q + 1e-9) / q;
      if (size <= 0) continue;
      const reduces = (cur > 0 && diff < 0) || (cur < 0 && diff > 0);
      orders.push([reduces ? 0 : 1, c, diff > 0, size, px, "rebalanceamento"]);
    }
    orders.sort((a, b) => a[0] - b[0]).forEach(([, c, b, sz, px, why]) => paperFill(c, b, sz, px, why));
    const now = Date.now();
    if (!P.hist.length || now - P.hist[P.hist.length - 1][0] >= 60000) P.hist.push([now, +paperEquity().toFixed(2)]);
    P.hist = P.hist.slice(-5000);
    savePaper();
  }

  function renderCopy() {
    const eq = paperEquity(), pnl = eq - P.start;
    $("cEquity").textContent = usd.format(eq);
    $("cPnl").className = `delta ${cls(pnl)}`;
    $("cPnl").textContent = `${signed(pnl)} (${pct(pnl / P.start)}) desde ${new Date(P.created).toLocaleString("pt-PT", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" })}`;
    $("cToggle").querySelector("span").textContent = P.running ? "Pausar" : "Retomar";
    const tg = P.targets || {};
    const rows = Object.entries(P.pos).map(([c, p]) => {
      const px = pxOf(c, p.entry);
      return { c, size: p.size, entry: p.entry, px, notional: p.size * px, upnl: p.size * (px - p.entry), tgt: tg[c] || 0 };
    });
    for (const [c, v] of Object.entries(tg)) if (!P.pos[c] && Math.abs(v) >= CFG.minTrade) rows.push({ c, size: 0, entry: 0, px: S.perpPx[c], notional: 0, upnl: 0, tgt: v });
    rows.sort((a, b) => Math.abs(b.notional || b.tgt) - Math.abs(a.notional || a.tgt));
    const gross = rows.reduce((a, r) => a + Math.abs(r.notional), 0), lev = eq ? gross / eq : 0;
    $("cLev").textContent = `${lev.toFixed(2)}×`;
    $("cLevBar").style.width = `${Math.min(1, lev / CFG.maxLev) * 100}%`;
    $("cPos").textContent = Object.keys(P.pos).length;
    $("cGross").textContent = `exposição ${usd0.format(gross)}`;
    $("cFees").textContent = usd.format(P.fees);
    $("cTrades").textContent = P.trades.length;
    $("cSince").textContent = P.trades[0] ? `última ${ago(P.trades[0].t)}` : "ainda nenhuma";
    $("cEmpty").hidden = rows.length > 0;
    $("cBody").innerHTML = rows.map((r) => {
      const side = r.size > 0 ? "long" : r.size < 0 ? "short" : "flat";
      const fill = r.tgt ? Math.max(0, Math.min(1, r.notional / r.tgt)) : 1;
      return `<tr>
        <td><div class="coin"><span class="coin-ico" style="background:${coinColor(r.c)}">${esc(r.c.slice(0, 3))}</span>${esc(r.c)}</div></td>
        <td><span class="side ${side}">${{ long: "LONG", short: "SHORT", flat: "—" }[side]}</span></td>
        <td class="r num">${usd0.format(Math.abs(r.notional))}</td>
        <td class="r num">${r.entry ? fmtPx(r.entry) : "—"}</td>
        <td class="r num">${fmtPx(r.px)}</td>
        <td class="r num ${cls(r.upnl)}">${r.size ? signed(r.upnl) : "—"}</td>
        <td><div class="fill"><div class="meter"><i style="width:${fill * 100}%"></i></div><span class="muted small num">${r.tgt ? `<span class="${r.tgt > 0 ? "up" : "down"}">${r.tgt > 0 ? "▲" : "▼"}</span> ${usd0.format(Math.abs(r.tgt))}` : "fechar"}</span></div></td>
      </tr>`;
    }).join("");
    $("cFeed").innerHTML = P.trades.length ? P.trades.map((x) => `<li>
        <span class="ico ${x.side}">${x.side === "buy" ? "↗" : "↘"}</span>
        <div><div><b>${x.side === "buy" ? "Compra" : "Venda"}</b> ${x.size} ${esc(x.coin)} <span class="muted">@ ${fmtPx(x.px)}</span></div>
        <div class="sub">${usd0.format(x.usd)} · ${esc(x.reason)}${x.realized ? ` · realizado <span class="${cls(x.realized)}">${signed(x.realized)}</span>` : ""}</div></div>
        <span class="time">${clock(x.t)}</span></li>`).join("")
      : `<li class="empty muted" style="display:block">O bot abre as primeiras posições assim que lê os traders.</li>`;
    renderEquity();
  }

  function renderEquity() {
    const svg = $("eqSvg"), pts = [...P.hist, [Date.now(), paperEquity()]];
    $("eqEmpty").hidden = P.hist.length >= 2;
    if (P.hist.length < 2) { svg.innerHTML = ""; return; }
    const W = svg.clientWidth || 800, H = svg.clientHeight || 260;
    svg.setAttribute("viewBox", `0 0 ${W} ${H}`);
    const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
    const x0 = xs[0], x1 = xs[xs.length - 1];
    let y0 = Math.min(...ys), y1 = Math.max(...ys);
    const m = (y1 - y0 || y1 * 0.002) * 0.2; y0 -= m; y1 += m;
    const X = (t) => 4 + ((t - x0) / (x1 - x0 || 1)) * (W - 8), Y = (v) => H - 6 - ((v - y0) / (y1 - y0)) * (H - 12);
    const d = pts.map((p, i) => `${i ? "L" : "M"}${X(p[0])},${Y(p[1])}`).join(" ");
    const up = ys[ys.length - 1] >= ys[0], c1 = up ? "#50f2d0" : "#ff6b8b";
    svg.innerHTML = `<defs><linearGradient id="eqa" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stop-color="${c1}" stop-opacity=".32"/><stop offset="1" stop-color="${c1}" stop-opacity="0"/></linearGradient></defs>
      <path d="${d} L${X(x1)},${H} L${X(x0)},${H} Z" fill="url(#eqa)"/><path d="${d}" fill="none" stroke="${c1}" stroke-width="2.4"/>`;
    const tip = $("eqTip");
    svg.onmousemove = (e) => {
      const r = svg.getBoundingClientRect(), t = x0 + ((e.clientX - r.left) / r.width) * (x1 - x0);
      let i = 0; xs.forEach((x, k) => { if (Math.abs(x - t) < Math.abs(xs[i] - t)) i = k; });
      tip.hidden = false; tip.style.left = `${(X(xs[i]) / W) * r.width}px`; tip.style.top = `${(Y(ys[i]) / H) * r.height}px`;
      tip.innerHTML = `<b>${usd.format(ys[i])}</b>${new Date(xs[i]).toLocaleString("pt-PT", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" })}`;
    };
    svg.onmouseleave = () => { tip.hidden = true; };
  }

  // ============================================================ UI geral
  function setStatus(ok, msg) {
    const p = $("statusPill");
    p.className = `pill status ${ok ? "live" : "offline"}`;
    p.querySelector("span").textContent = ok ? "Ao vivo · mainnet" : "Sem ligação";
    $("banner").hidden = ok;
    if (!ok) $("banner").textContent = `Não consegui ler a Hyperliquid: ${msg}. Volto a tentar sozinho.`;
  }

  function renderAll() {
    renderTiles(); renderSelected(); renderMarketTable();
    if (S.tab === "traders") renderLeaders();
    if (S.tab === "copy") renderCopy();
    $("lastTick").textContent = S.lastOk ? `atualizado ${ago(S.lastOk)}` : "";
  }

  function modal(title, text, ok) {
    return new Promise((res) => {
      $("modalTitle").textContent = title; $("modalText").textContent = text; $("modalOk").textContent = ok;
      $("modal").hidden = false; $("modalOk").focus();
      const done = (v) => { $("modal").hidden = true; res(v); };
      $("modalOk").onclick = () => done(true); $("modalCancel").onclick = () => done(false);
    });
  }

  function setTab(t) {
    S.tab = t;
    [...$("tabs").children].forEach((b) => b.classList.toggle("on", b.dataset.tab === t));
    for (const v of ["markets", "traders", "copy"]) $(`view-${v}`).hidden = v !== t;
    history.replaceState(null, "", `#${t}`);
    window.scrollTo({ top: 0 });
    renderAll();
    if (t === "markets") renderCandles();
  }

  $("tabs").onclick = (e) => { const b = e.target.closest("button"); if (b) setTab(b.dataset.tab); };
  $("tiles").onclick = (e) => { const t = e.target.closest("[data-k]"); if (t) selectCoin(t.dataset.k); };
  $("intervals").onclick = (e) => {
    const b = e.target.closest("button"); if (!b) return;
    S.interval = b.dataset.i;
    [...$("intervals").children].forEach((x) => x.classList.toggle("on", x === b));
    refreshCandles();
  };
  $("search").oninput = (e) => { S.query = e.target.value; renderMarketTable(); };
  $("mktFilter").onclick = (e) => {
    const b = e.target.closest("button"); if (!b) return;
    S.filter = b.dataset.f;
    [...$("mktFilter").children].forEach((x) => x.classList.toggle("on", x === b));
    renderMarketTable();
  };
  const toggleFav = (k) => {
    S.favs.has(k) ? S.favs.delete(k) : S.favs.add(k);
    localStorage.setItem("hc_favs", JSON.stringify([...S.favs]));
    renderMarketTable(); renderSelected();
  };
  $("selStar").onclick = () => toggleFav(S.sel);
  $("mktBody").onclick = (e) => {
    const f = e.target.closest("[data-fav]");
    if (f) { e.stopPropagation(); toggleFav(f.dataset.fav); return; }
    const tr = e.target.closest("tr[data-k]");
    if (tr) { selectCoin(tr.dataset.k); $("candleWrap").scrollIntoView({ behavior: "smooth", block: "center" }); }
  };
  document.querySelector(".mkt thead").onclick = (e) => {
    const th = e.target.closest("[data-s]"); if (!th) return;
    if (S.sort === th.dataset.s) S.asc = !S.asc; else { S.sort = th.dataset.s; S.asc = th.dataset.s === "name"; }
    document.querySelectorAll(".mkt [data-s]").forEach((x) => { x.classList.toggle("on", x === th); x.classList.toggle("asc", x === th && S.asc); });
    renderMarketTable();
  };
  const goCoin = (e) => {
    const k = e.target.closest("[data-k]"); if (!k || !S.byKey[k.dataset.k]) return;
    setTab("markets"); selectCoin(k.dataset.k); window.scrollTo({ top: 0, behavior: "smooth" });
  };
  $("leaders").addEventListener("click", (e) => {
    const rm = e.target.closest("[data-rm]");
    if (rm) {
      S.pinned = S.pinned.filter((a) => a !== rm.dataset.rm);
      localStorage.setItem("hc_pinned", JSON.stringify(S.pinned));
      loadLeaders().then(loadSnaps).then(renderAll);
      return;
    }
    goCoin(e);
  });
  $("consensus").onclick = goCoin;
  $("addBtn").onclick = async () => {
    const a = $("addAddr").value.trim().toLowerCase();
    if (!/^0x[0-9a-f]{40}$/.test(a)) { $("addAddr").focus(); $("addAddr").style.borderColor = "var(--down)"; return; }
    $("addAddr").style.borderColor = "";
    if (!S.pinned.includes(a)) S.pinned.push(a);
    localStorage.setItem("hc_pinned", JSON.stringify(S.pinned));
    $("addAddr").value = "";
    await loadLeaders(); await loadSnaps(); renderAll();
  };
  $("addAddr").onkeydown = (e) => { if (e.key === "Enter") $("addBtn").click(); };
  $("cToggle").onclick = () => { P.running = !P.running; savePaper(); renderCopy(); };
  $("cReset").onclick = async () => {
    if (await modal("Recomeçar a simulação?", "Apaga as posições, ordens e histórico simulados e recomeça com 10 000 US$.", "Recomeçar")) {
      P = freshPaper(); savePaper(); copyTick(); renderCopy();
    }
  };
  window.addEventListener("resize", () => { renderCandles(); if (S.tab === "copy") renderEquity(); });
  document.addEventListener("keydown", (e) => { if (e.key === "Escape" && !$("modal").hidden) $("modalCancel").click(); });

  // ============================================================ ciclos
  async function marketLoop() {
    try { await loadMarkets(); S.lastOk = Date.now(); setStatus(true); renderAll(); }
    catch (e) { setStatus(false, e.message); }
  }
  async function traderLoop() {
    try {
      if (!S.lbAt || Date.now() - S.lbAt > 3600e3) await loadLeaders();
      await loadSnaps();
      copyTick();
      renderAll();
    } catch (e) { setStatus(false, e.message); }
  }

  (async () => {
    const t = location.hash.slice(1);
    if (["markets", "traders", "copy"].includes(t)) setTab(t);
    await marketLoop();
    refreshCandles();
    loadSparks();
    traderLoop();
    setInterval(marketLoop, 10000);
    setInterval(traderLoop, 20000);
    setInterval(refreshCandles, 30000);
    setInterval(loadSparks, 300000);
    setInterval(() => { $("lastTick").textContent = S.lastOk ? `atualizado ${ago(S.lastOk)}` : ""; }, 1000);
  })();
})();
