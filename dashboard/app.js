/* HyperCopy dashboard — sem dependências. */
(() => {
  "use strict";

  const $ = (id) => document.getElementById(id);
  const DEMO = location.protocol === "file:" || new URLSearchParams(location.search).has("demo");
  const REFRESH_MS = 4000;

  const usd = new Intl.NumberFormat("pt-PT", { style: "currency", currency: "USD", maximumFractionDigits: 2 });
  const usd0 = new Intl.NumberFormat("pt-PT", { style: "currency", currency: "USD", maximumFractionDigits: 0 });
  const compact = new Intl.NumberFormat("pt-PT", { notation: "compact", maximumFractionDigits: 1 });
  const pct = (x, d = 1) => `${x >= 0 ? "+" : ""}${(x * 100).toFixed(d)}%`;
  const signed = (x) => `${x >= 0 ? "+" : "−"}${usd.format(Math.abs(x))}`;
  const cls = (x) => (x > 0 ? "up" : x < 0 ? "down" : "");
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const short = (a) => `${a.slice(0, 6)}…${a.slice(-4)}`;
  const fmtPx = (p) => (p >= 1000 ? p.toLocaleString("pt-PT", { maximumFractionDigits: 1 }) : p >= 1 ? p.toFixed(3) : p.toPrecision(4));
  const ago = (t) => {
    const s = Math.max(0, Date.now() / 1000 - t);
    if (s < 60) return `há ${Math.round(s)}s`;
    if (s < 3600) return `há ${Math.round(s / 60)} min`;
    if (s < 86400) return `há ${Math.round(s / 3600)} h`;
    return `há ${Math.round(s / 86400)} d`;
  };
  const clock = (t) => new Date(t * 1000).toLocaleTimeString("pt-PT", { hour: "2-digit", minute: "2-digit", second: "2-digit" });

  function hue(str) { let h = 0; for (const c of str) h = (h * 31 + c.charCodeAt(0)) % 360; return h; }
  const coinColor = (c) => `hsl(${hue(c)} 80% 68%)`;
  const avatar = (a) => { const h = hue(a); return `linear-gradient(135deg, hsl(${h} 85% 65%), hsl(${(h + 70) % 360} 80% 55%))`; };

  let state = null;
  let range = 86400;
  let feedTab = "trades";
  let token = localStorage.getItem("hc_token") || "";

  // ------------------------------------------------------------------ API
  async function api(path, opts = {}) {
    const res = await fetch(path, { ...opts, headers: { "Content-Type": "application/json", ...(token ? { "X-Token": token } : {}), ...(opts.headers || {}) } });
    if (res.status === 401) { await askToken(); throw new Error("auth"); }
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res.json();
  }

  async function load() {
    try {
      state = DEMO ? demoState() : await api("/api/state");
      render();
    } catch (e) {
      console.error(e);
      if (e.message !== "auth") setStatus("offline", "Sem ligação");
    }
  }

  async function command(action) {
    if (DEMO) { demoCommand(action); render(); return; }
    try { await api("/api/control", { method: "POST", body: JSON.stringify({ action }) }); await load(); }
    catch (e) { if (e.message !== "auth") showBanner(`Não foi possível executar: ${e.message}`, true); }
  }

  // --------------------------------------------------------------- render
  function setStatus(kind, text) {
    const p = $("statusPill");
    p.className = `pill status ${kind}`;
    p.querySelector("span").textContent = text;
  }

  function showBanner(msg, err) {
    const b = $("banner");
    if (!msg) { b.hidden = true; return; }
    b.hidden = false; b.className = `banner glass${err ? " err" : ""}`; b.textContent = msg;
  }

  function render() {
    const s = state;
    const mp = $("modePill");
    mp.className = `pill ${s.mode}`;
    mp.textContent = `${s.mode === "live" ? "LIVE" : "PAPER"} · ${s.network}`;

    const labels = { running: "Ativo", paused: "Em pausa", halted: "Parado" };
    setStatus(DEMO ? "demo" : s.status, DEMO ? "Demonstração" : labels[s.status] || s.status);
    $("lastTick").textContent = s.last_tick ? `atualizado ${ago(s.last_tick)}` : "";

    if (DEMO) showBanner("Modo demonstração: dados fictícios. Corre `python -m bot` para ver o teu bot real.");
    else if (s.status === "halted") showBanner("Kill-switch ativo: a perda diária máxima foi atingida. O bot fechou as posições e retoma amanhã (ou carrega em Retomar).", true);
    else if (s.last_error) showBanner(`Último erro: ${s.last_error}`, true);
    else showBanner("");

    const running = s.status === "running";
    $("btnToggle").querySelector("span").textContent = running ? "Pausar" : "Retomar";
    $("toggleIcon").innerHTML = running ? '<path d="M9 6v12M15 6v12"/>' : '<path d="M7 5l12 7-12 7z"/>';

    // KPIs
    $("equity").textContent = usd.format(s.equity);
    const retTotal = s.start_equity ? s.pnl_total / s.start_equity : 0;
    $("pnlTotal").className = `delta ${cls(s.pnl_total)}`;
    $("pnlTotal").textContent = `${signed(s.pnl_total)} (${pct(retTotal, 2)}) desde o início`;
    $("pnlDay").className = `kpi-val ${cls(s.pnl_day)}`;
    $("pnlDay").textContent = signed(s.pnl_day);
    const maxLev = s.settings.max_leverage;
    $("lev").textContent = `${s.leverage.toFixed(2)}×`;
    const levFrac = Math.min(1, s.leverage / maxLev);
    $("levBar").style.width = `${levFrac * 100}%`;
    $("levBar").className = levFrac > 0.85 ? "hot" : "";
    $("levCap").textContent = `limite ${maxLev}× · máx ${Math.round(s.settings.max_position_pct * 100)}% por ativo`;
    const open = s.positions.filter((p) => p.size !== 0);
    $("posCount").textContent = open.length;
    $("grossExp").textContent = `exposição ${usd0.format(s.gross_exposure)}`;
    $("leaderCount").textContent = s.leaders.length;
    $("leadersUpd").textContent = s.leaders_updated ? `lista ${ago(s.leaders_updated)}` : "a carregar…";

    renderChart();
    renderPositions();
    renderLeaders();
    renderFeed();
  }

  function renderPositions() {
    const rows = state.positions;
    $("posEmpty").hidden = rows.length > 0;
    $("posBody").innerHTML = rows.map((p) => {
      const side = p.size > 0 ? "long" : p.size < 0 ? "short" : "flat";
      const sideTxt = { long: "LONG", short: "SHORT", flat: "—" }[side];
      const tgt = p.target || 0;
      const fill = tgt ? Math.max(0, Math.min(1, p.notional / tgt)) : p.size ? 1 : 0;
      const tgtSide = tgt > 0 ? "long" : tgt < 0 ? "short" : "flat";
      return `<tr>
        <td><div class="coin"><span class="coin-ico" style="background:${coinColor(p.coin)}">${esc(p.coin.slice(0, 3))}</span>${esc(p.coin)}</div></td>
        <td><span class="side ${side}">${sideTxt}</span></td>
        <td class="r num">${usd0.format(Math.abs(p.notional))}</td>
        <td class="r num">${p.entry ? fmtPx(p.entry) : "—"}</td>
        <td class="r num">${p.mark ? fmtPx(p.mark) : "—"}</td>
        <td class="r num ${cls(p.upnl)}">${p.size ? signed(p.upnl) : "—"}</td>
        <td><div class="fill"><div class="meter"><i style="width:${fill * 100}%"></i></div>
          <span class="muted small num" title="Posição-alvo">${tgt ? `<span class="${tgtSide === "long" ? "up" : "down"}">${tgt > 0 ? "▲" : "▼"}</span> ${usd0.format(Math.abs(tgt))}` : "fechar"}</span></div></td>
      </tr>`;
    }).join("");
  }

  function renderLeaders() {
    const el = $("leaders");
    if (!state.leaders.length) { el.innerHTML = `<div class="glass card empty muted">A escolher os melhores traders do leaderboard…</div>`; return; }
    el.innerHTML = state.leaders.map((l) => {
      const name = l.name ? esc(l.name) : short(l.address);
      const pos = l.positions.slice(0, 6).map((p) => `<span class="chip ${p.notional > 0 ? "long" : "short"}">${p.notional > 0 ? "▲" : "▼"} ${esc(p.coin)} ${compact.format(Math.abs(p.notional))}</span>`).join("");
      const more = l.positions.length > 6 ? `<span class="chip">+${l.positions.length - 6}</span>` : "";
      return `<article class="glass leader">
        <div class="leader-top">
          <div class="avatar" style="background:${avatar(l.address)}"></div>
          <div style="min-width:0">
            <div class="leader-name"><a href="https://app.hyperliquid.xyz/explorer/address/${esc(l.address)}" target="_blank" rel="noopener">${name}</a>${l.pinned ? '<span class="tag-pin">FIXO</span>' : ""}</div>
            <div class="leader-addr">${short(l.address)}</div>
          </div>
          <div class="weight"><b>${(l.weight * 100).toFixed(0)}%</b><span class="muted small">peso</span></div>
        </div>
        <div class="stats">
          <div class="stat"><div class="label">Semana</div><div class="${cls(l.week_roi)}">${pct(l.week_roi)}</div></div>
          <div class="stat"><div class="label">Mês</div><div class="${cls(l.month_roi)}">${pct(l.month_roi)}</div></div>
          <div class="stat"><div class="label">Capital</div><div>${compact.format(l.live_equity || l.account_value)}$</div></div>
        </div>
        <div class="chips">${pos || more ? pos + more : '<span class="muted small">Sem posições abertas</span>'}</div>
      </article>`;
    }).join("");
  }

  function renderFeed() {
    const el = $("feed");
    if (feedTab === "trades") {
      const t = state.trades;
      if (!t.length) { el.innerHTML = `<li class="empty muted" style="display:block">Ainda sem ordens.</li>`; return; }
      el.innerHTML = t.map((x) => `<li>
        <span class="ico ${x.ok ? x.side : "error"}">${x.ok ? (x.side === "buy" ? "↗" : "↘") : "!"}</span>
        <div><div><b>${x.side === "buy" ? "Compra" : "Venda"}</b> ${x.size} ${esc(x.coin)} <span class="muted">@ ${fmtPx(x.px)}</span></div>
          <div class="sub">${x.ok ? `${usd0.format(x.usd)} · ${esc(x.reason)}${x.realized ? ` · realizado <span class="${cls(x.realized)}">${signed(x.realized)}</span>` : ""}` : `<span class="down">${esc(x.error)}</span>`}</div></div>
        <span class="time">${clock(x.t)}</span></li>`).join("");
    } else {
      const ev = state.events;
      const icons = { info: "i", warn: "!", error: "×", trade: "⇄" };
      el.innerHTML = ev.map((x) => `<li><span class="ico ${x.level}">${icons[x.level] || "•"}</span><div>${esc(x.msg)}</div><span class="time">${clock(x.t)}</span></li>`).join("");
    }
  }

  // ---------------------------------------------------------------- chart
  function renderChart() {
    const svg = $("chartSvg");
    const all = state.equity_history;
    const now = Date.now() / 1000;
    const pts = range ? all.filter((p) => p[0] >= now - range) : all;
    $("chartEmpty").hidden = pts.length >= 2;
    if (pts.length < 2) { svg.innerHTML = ""; return; }

    const W = svg.clientWidth || 800, H = svg.clientHeight || 260, pad = 6;
    svg.setAttribute("viewBox", `0 0 ${W} ${H}`);
    const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
    const x0 = Math.min(...xs), x1 = Math.max(...xs);
    let y0 = Math.min(...ys), y1 = Math.max(...ys);
    const m = (y1 - y0 || y1 * 0.01 || 1) * 0.15; y0 -= m; y1 += m;
    const X = (t) => pad + ((t - x0) / (x1 - x0 || 1)) * (W - pad * 2);
    const Y = (v) => H - pad - ((v - y0) / (y1 - y0)) * (H - pad * 2);
    const up = ys[ys.length - 1] >= ys[0];
    const c1 = up ? "#50f2d0" : "#ff6b8b", c2 = up ? "#4aa8ff" : "#8b6cff";

    let d = `M${X(xs[0])},${Y(ys[0])}`;
    for (let i = 1; i < pts.length; i++) d += ` L${X(xs[i])},${Y(ys[i])}`;
    const area = `${d} L${X(x1)},${H} L${X(x0)},${H} Z`;
    const grid = [0.25, 0.5, 0.75].map((f) => `<line x1="0" x2="${W}" y1="${H * f}" y2="${H * f}" stroke="rgba(255,255,255,.06)" stroke-dasharray="3 6"/>`).join("");

    svg.innerHTML = `
      <defs>
        <linearGradient id="gl" x1="0" x2="1"><stop offset="0" stop-color="${c1}"/><stop offset="1" stop-color="${c2}"/></linearGradient>
        <linearGradient id="ga" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stop-color="${c1}" stop-opacity=".32"/><stop offset="1" stop-color="${c1}" stop-opacity="0"/></linearGradient>
        <filter id="glow"><feGaussianBlur stdDeviation="4" result="b"/><feMerge><feMergeNode in="b"/><feMergeNode in="SourceGraphic"/></feMerge></filter>
      </defs>
      ${grid}
      <path d="${area}" fill="url(#ga)"/>
      <path d="${d}" fill="none" stroke="url(#gl)" stroke-width="2.4" stroke-linejoin="round" filter="url(#glow)"/>
      <line id="cx" y1="0" y2="${H}" stroke="rgba(255,255,255,.25)" visibility="hidden"/>
      <circle id="cd" r="5" fill="${c1}" stroke="#fff" stroke-width="2" visibility="hidden"/>`;

    const tip = $("chartTip"), cx = svg.querySelector("#cx"), cd = svg.querySelector("#cd");
    svg.onmousemove = (e) => {
      const r = svg.getBoundingClientRect();
      const t = x0 + ((e.clientX - r.left - pad) / (r.width - pad * 2)) * (x1 - x0);
      let i = 0, best = Infinity;
      xs.forEach((x, k) => { const dd = Math.abs(x - t); if (dd < best) { best = dd; i = k; } });
      const px = X(xs[i]), py = Y(ys[i]);
      cx.setAttribute("x1", px); cx.setAttribute("x2", px); cx.setAttribute("visibility", "visible");
      cd.setAttribute("cx", px); cd.setAttribute("cy", py); cd.setAttribute("visibility", "visible");
      tip.hidden = false;
      tip.style.left = `${(px / W) * r.width}px`; tip.style.top = `${(py / H) * r.height}px`;
      const ch = ys[i] - ys[0];
      tip.innerHTML = `<b>${usd.format(ys[i])}</b><span class="${cls(ch)}">${signed(ch)}</span> · ${new Date(xs[i] * 1000).toLocaleString("pt-PT", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" })}`;
    };
    svg.onmouseleave = () => { tip.hidden = true; cx.setAttribute("visibility", "hidden"); cd.setAttribute("visibility", "hidden"); };
  }

  // ---------------------------------------------------------------- modal
  function modal({ title, text, ok = "Confirmar", input = false }) {
    return new Promise((resolve) => {
      $("modalTitle").textContent = title; $("modalText").textContent = text;
      $("modalOk").textContent = ok;
      const inp = $("modalInput"); inp.hidden = !input; inp.value = "";
      $("modal").hidden = false;
      (input ? inp : $("modalOk")).focus();
      const done = (v) => { $("modal").hidden = true; $("modalOk").onclick = $("modalCancel").onclick = inp.onkeydown = null; resolve(v); };
      $("modalOk").onclick = () => done(input ? inp.value : true);
      $("modalCancel").onclick = () => done(null);
      inp.onkeydown = (e) => { if (e.key === "Enter") done(inp.value); };
    });
  }

  let asking = false;
  async function askToken() {
    if (asking) return; asking = true;
    const v = await modal({ title: "Dashboard protegido", text: "Introduz o DASHBOARD_TOKEN definido no .env do bot.", ok: "Entrar", input: true });
    asking = false;
    if (v) { token = v.trim(); localStorage.setItem("hc_token", token); load(); }
  }

  // --------------------------------------------------------------- eventos
  $("btnToggle").onclick = () => command(state && state.status === "running" ? "pause" : "resume");
  $("btnRefresh").onclick = () => command("refresh_leaders");
  $("btnClose").onclick = async () => {
    const ok = await modal({ title: "Fechar todas as posições?", text: "O bot envia ordens de mercado para fechar tudo e fica em pausa até carregares em Retomar.", ok: "Fechar tudo" });
    if (ok) command("close_all");
  };
  $("range").onclick = (e) => {
    const b = e.target.closest("button"); if (!b) return;
    range = Number(b.dataset.r);
    [...$("range").children].forEach((x) => x.classList.toggle("on", x === b));
    if (state) renderChart();
  };
  $("feedTabs").onclick = (e) => {
    const b = e.target.closest("button"); if (!b) return;
    feedTab = b.dataset.f;
    [...$("feedTabs").children].forEach((x) => x.classList.toggle("on", x === b));
    if (state) renderFeed();
  };
  window.addEventListener("resize", () => state && renderChart());
  document.addEventListener("keydown", (e) => { if (e.key === "Escape" && !$("modal").hidden) $("modalCancel").click(); });

  // ------------------------------------------------------------------ demo
  let demo = null;
  function demoCommand(a) {
    if (a === "pause") demo.status = "paused";
    if (a === "resume") demo.status = "running";
    if (a === "close_all") { demo.status = "paused"; demo.positions.forEach((p) => { p.size = 0; p.notional = 0; p.upnl = 0; }); }
    demo.events.unshift({ t: Date.now() / 1000, level: "info", msg: `Comando: ${a}` });
  }
  function demoState() {
    const now = Date.now() / 1000;
    if (!demo) {
      let r = 42; const rnd = () => ((r = (r * 9301 + 49297) % 233280) / 233280);
      const hist = []; let eq = 10000;
      for (let i = 0; i < 7 * 24 * 12; i++) { eq *= 1 + (rnd() - 0.47) * 0.004; hist.push([now - (7 * 24 * 12 - i) * 300, +eq.toFixed(2)]); }
      const addr = (s) => "0x" + [...Array(40)].map((_, i) => "0123456789abcdef"[(hue(`${s}-${i}`) + i) % 16]).join("");
      const L = (name, w, wr, mr, av, pos) => ({ address: addr(`${name}${w}`), name, weight: w, week_roi: wr, month_roi: mr, alltime_roi: mr * 3, account_value: av, live_equity: av, pinned: false,
        positions: pos.map(([coin, n]) => ({ coin, notional: n, upnl: n * 0.03 })) });
      const mk = (coin, size, entry, mark, target) => ({ coin, size, entry, mark, notional: size * mark, upnl: size * (mark - entry), target });
      demo = {
        mode: "paper", network: "mainnet", status: "running", halt_reason: "", last_error: "",
        start_equity: 10000, settings: { max_leverage: 3, max_position_pct: 0.35, top_n: 5 },
        positions: [mk("BTC", 0.031, 96120, 97480, 3100), mk("ETH", 0.62, 3655, 3602, 2300), mk("SOL", -7.4, 238.1, 231.9, -1750), mk("HYPE", 41, 27.4, 29.15, 1300), mk("XRP", 0, 0, 2.31, -380)],
        leaders: [
          L("Moonshot", 0.27, 0.084, 0.41, 4.2e6, [["BTC", 2.1e6], ["ETH", 1.3e6], ["HYPE", 6e5]]),
          L(null, 0.22, 0.051, 0.33, 1.9e6, [["SOL", -8e5], ["BTC", 9e5]]),
          L("whale.eth", 0.19, 0.022, 0.27, 12.5e6, [["ETH", 6.1e6], ["XRP", -1.4e6], ["BTC", 4e6], ["DOGE", 3e5]]),
          L("deltaNeutral", 0.17, 0.035, 0.22, 860000, [["HYPE", 4.1e5], ["SOL", -2e5]]),
          L(null, 0.15, 0.018, 0.19, 2.3e6, []),
        ],
        trades: [], events: [
          { t: now - 40, level: "trade", msg: "Compra 0.004 BTC ≈ $390" },
          { t: now - 900, level: "info", msg: "Líderes atualizados: 5 seguidos (1 novos) de 25 431 no leaderboard." },
          { t: now - 3600, level: "info", msg: "Bot iniciado em modo PAPER (mainnet)." },
        ],
        equity_history: hist, leaders_updated: now - 900,
      };
      demo.trades = [
        { t: now - 40, coin: "BTC", side: "buy", size: 0.004, px: 97480, usd: 390, ok: true, reason: "rebalanceamento" },
        { t: now - 420, coin: "SOL", side: "sell", size: 2.1, px: 232.4, usd: 488, ok: true, reason: "rebalanceamento" },
        { t: now - 1600, coin: "AVAX", side: "sell", size: 12, px: 51.2, usd: 614, ok: true, reason: "fecho (líderes saíram)", realized: 38.4 },
        { t: now - 2500, coin: "HYPE", side: "buy", size: 41, px: 27.4, usd: 1123, ok: true, reason: "rebalanceamento" },
        { t: now - 5200, coin: "kPEPE", side: "buy", size: 9000, px: 0.0212, usd: 191, ok: false, error: "Order has invalid size.", reason: "erro" },
      ];
    }
    const s = demo;
    const last = s.equity_history[s.equity_history.length - 1];
    if (now - last[0] > 3) s.equity_history.push([now, +(last[1] * (1 + (Math.random() - 0.48) * 0.0015)).toFixed(2)]);
    s.equity = s.equity_history[s.equity_history.length - 1][1];
    s.pnl_total = s.equity - s.start_equity;
    const dayAgo = s.equity_history.find((p) => p[0] >= now - 86400);
    s.pnl_day = s.equity - dayAgo[1];
    s.gross_exposure = s.positions.reduce((a, p) => a + Math.abs(p.notional), 0);
    s.leverage = s.gross_exposure / s.equity;
    s.last_tick = now - 2;
    return s;
  }

  load();
  setInterval(load, REFRESH_MS);
})();
