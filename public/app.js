// bopzop perps intel — the page. Plain ES modules, no build step. Every number comes from /api/* (which reads Hyperliquid,
// CoinGecko and the public sources); an unknown figure is drawn as «—», never as 0.
const $ = (sel, el = document) => el.querySelector(sel);
const app = $("#app");
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const NONE = "—";
const usd = (v, d = 2) => (v == null ? NONE : `$${Math.abs(v) >= 1e9 ? (v / 1e9).toFixed(2) + "B" : Math.abs(v) >= 1e6 ? (v / 1e6).toFixed(2) + "M" : Math.abs(v) >= 1e4 ? (v / 1e3).toFixed(1) + "K" : v.toLocaleString("en-US", { maximumFractionDigits: v < 1 ? 6 : d })}`);
const px = (v) => (v == null ? NONE : `$${v.toLocaleString("en-US", { maximumFractionDigits: v < 1 ? 6 : v < 100 ? 4 : 2 })}`);
const pct = (v, d = 2) => (v == null ? NONE : `${v > 0 ? "+" : ""}${v.toFixed(d)}%`);
const cls = (v) => (v == null ? "" : v > 0 ? "up" : v < 0 ? "down" : "");
const ago = (t) => {
  if (!t) return NONE;
  const s = Math.max(0, (Date.now() - t) / 1000);
  return s < 60 ? `${Math.floor(s)}s` : s < 3600 ? `${Math.floor(s / 60)}m` : s < 86400 ? `${Math.floor(s / 3600)}h` : `${Math.floor(s / 86400)}d`;
};
const get = async (path) => {
  const r = await fetch(path);
  if (!r.ok) throw new Error(`${r.status}`);
  return r.json();
};
const cgNote = `<span class="attr">Data provided by <a href="https://www.coingecko.com/?utm_source=bopzop&utm_medium=referral" target="_blank" rel="noopener noreferrer">CoinGecko</a></span>`;
const gtNote = `<span class="attr">On-chain data provided by <a href="https://www.geckoterminal.com/?utm_source=bopzop&utm_medium=referral" target="_blank" rel="noopener noreferrer">GeckoTerminal</a></span>`;
const sourcesBox = (sources) =>
  `<details class="sources"><summary>Sources (${sources.filter((s) => s.status === "AVAILABLE").length}/${sources.length} answering)</summary><ul>${sources
    .map((s) => `<li><b class="st ${s.status}">${s.status.replace("_", " ").toLowerCase()}</b> ${esc(s.label)}${s.count != null ? ` · ${s.count}` : ""}${s.reason ? ` · <i>${esc(s.reason)}</i>` : ""}${s.observedAt ? ` · ${ago(s.observedAt)} ago` : ""}</li>`)
    .join("")}</ul></details>`;
const logo = (r) => (r.image ? `<img class="lg" src="${esc(r.image)}" alt="" loading="lazy" referrerpolicy="no-referrer">` : `<span class="lg mono">${esc((r.coin.split(":").pop() || "?").slice(0, 3))}</span>`);
const risk = (r) => (r === "high" ? `<span class="chip high">High</span>` : r === "warn" ? `<span class="chip warn">Watch</span>` : `<span class="chip ok">OK</span>`);

/* ---------------------------------------------------------------- monitor */
let monitorFilter = "all";
async function monitor() {
  app.innerHTML = `<div class="empty">Reading Hyperliquid and CoinGecko…</div>`;
  const v = await get("/api/monitor");
  const draw = () => {
    const rows = v.rows.filter((r) => (monitorFilter === "alerts" ? r.risk : monitorFilter === "all" ? true : monitorFilter === "rwa" ? r.category !== "crypto" && r.category !== "meme" : r.category === "crypto" || r.category === "meme"));
    app.innerHTML = `
      <section class="head"><div><h1>Funding &amp; basis monitor</h1><p class="sub">Hyperliquid's own funding and mark against every venue CoinGecko tracks, and against CoinGecko's spot price. ${cgNote}</p></div>
        <div class="pills">${["all", "crypto", "rwa", "alerts"].map((f) => `<button class="pill ${f === monitorFilter ? "on" : ""}" data-f="${f}">${{ all: "All", crypto: "Crypto", rwa: "Stocks & commodities", alerts: "Alerts only" }[f]}</button>`).join("")}</div></section>
      ${v.reason ? `<p class="warnline">${esc(v.reason)}</p>` : ""}
      <section class="alerts">${v.alerts.filter((a) => a.severity !== "info").slice(0, 6).map((a) => `<a class="alert ${a.severity}" href="#/asset/${encodeURIComponent(a.coin)}"><b>${esc(a.coin)}</b> ${esc(a.message)}</a>`).join("") || `<span class="muted">No funding or basis alert right now.</span>`}</section>
      <div class="tablewrap"><table class="t">
        <thead><tr><th>Market</th><th class="r">HL mark</th><th class="r">CG spot</th><th class="r">Basis</th><th class="r">HL funding APR</th><th class="r">Venues APR <i>median</i></th><th class="r">Gap</th><th class="r hide-s">Spread</th><th class="r hide-s">Carry/day $1k long <i>Est.</i></th><th class="r">Risk</th></tr></thead>
        <tbody>${rows
          .map(
            (r) => `<tr data-coin="${esc(r.coin)}"><td><a class="mk" href="#/asset/${encodeURIComponent(r.coin)}">${logo(r)}<span><b>${esc(r.coin)}</b><small>${esc(r.name)}</small></span></a></td>
          <td class="r">${px(r.hyperliquid.mark)}</td><td class="r">${px(r.spot.price)}</td><td class="r ${cls(r.hyperliquid.basisVsSpotPct)}">${pct(r.hyperliquid.basisVsSpotPct, 3)}</td>
          <td class="r ${cls(r.hyperliquid.fundingApr)}">${pct(r.hyperliquid.fundingApr, 1)}</td><td class="r">${r.consensus.medianApr == null ? NONE : `${pct(r.consensus.medianApr, 1)} <small>${r.consensus.venues}</small>`}</td>
          <td class="r ${cls(r.fundingGapApr)}">${r.fundingGapApr == null ? NONE : `${r.fundingGapApr > 0 ? "+" : ""}${r.fundingGapApr.toFixed(1)} pts`}</td><td class="r hide-s">${r.venueSpreadApr == null ? NONE : `${r.venueSpreadApr.toFixed(1)} pts`}</td>
          <td class="r hide-s ${cls(-(r.hyperliquid.carryPerDayPer1kLong ?? 0))}">${r.hyperliquid.carryPerDayPer1kLong == null ? NONE : `${r.hyperliquid.carryPerDayPer1kLong > 0 ? "pay" : "earn"} $${Math.abs(r.hyperliquid.carryPerDayPer1kLong).toFixed(2)}`}</td><td class="r">${risk(r.risk)}</td></tr>`,
          )
          .join("")}</tbody></table></div>
      <details class="method"><summary>How these numbers are computed</summary><p>${esc(v.methodology)}</p><p>Thresholds: funding gap ${v.thresholds.fundingGapWarn}/${v.thresholds.fundingGapHigh} APR points · basis ${v.thresholds.basisWarn}%/${v.thresholds.basisHigh}% · extreme ${v.thresholds.extremeApr}% APR.</p></details>
      ${sourcesBox(v.sources)}`;
    app.querySelectorAll("[data-f]").forEach((b) => b.addEventListener("click", () => ((monitorFilter = b.dataset.f), draw())));
  };
  draw();
}

/* ---------------------------------------------------------------- asset */
async function asset(coin) {
  app.innerHTML = `<div class="empty">Reading ${esc(coin)}…</div>`;
  const [v, n] = await Promise.all([get(`/api/asset?coin=${encodeURIComponent(coin)}`), get(`/api/news?coin=${encodeURIComponent(coin)}&limit=12`).catch(() => null)]);
  const m = v.monitor;
  const c = v.coingecko;
  const r = v.rwa;
  const name = c?.name ?? r?.name ?? m?.name ?? coin;
  const image = c?.image ?? r?.image ?? m?.image;
  const stat = (k, val, x = "") => `<div class="stat"><span>${k}</span><b class="${x}">${val}</b></div>`;
  app.innerHTML = `
    <section class="ahead">${image ? `<img class="lg big" src="${esc(image)}" alt="" referrerpolicy="no-referrer">` : ""}<div><h1>${esc(name)} <small>${esc(coin)} perp</small></h1><p class="sub">${v.kind === "rwa" ? `Real-world asset${r?.assetType ? ` (${esc(r.assetType)})` : ""} · tokenized market` : v.kind === "crypto" ? `Crypto · CoinGecko rank ${c?.rank ?? NONE}` : "Not mapped by CoinGecko yet"} · ${cgNote}</p></div>
      <a class="btn" href="https://app.hyperliquid.xyz/trade/${encodeURIComponent(coin)}" target="_blank" rel="noopener noreferrer">Open on Hyperliquid</a></section>
    <section class="stats">
      ${stat("HL mark", px(m?.hyperliquid.mark))}${stat("CoinGecko price", px(c?.priceUsd ?? r?.priceUsd ?? m?.spot.price))}${stat("Basis vs spot", pct(m?.hyperliquid.basisVsSpotPct, 3), cls(m?.hyperliquid.basisVsSpotPct))}
      ${stat("24h", pct(c?.change24hPct ?? r?.change24hPct), cls(c?.change24hPct ?? r?.change24hPct))}${stat(c ? "Market cap" : "Tokenized mcap", usd(c?.marketCapUsd ?? r?.marketCapUsd))}${stat("24h volume", usd(c?.volume24hUsd ?? r?.volume24hUsd))}
      ${stat("HL funding APR", pct(m?.hyperliquid.fundingApr, 1), cls(m?.hyperliquid.fundingApr))}${stat("Venues median APR", pct(m?.consensus.medianApr, 1))}${stat("HL open interest", usd(m?.hyperliquid.openInterestUsd))}
      ${c ? stat("ATH", px(c.athUsd)) + stat("Circulating", c.circulatingSupply == null ? NONE : c.circulatingSupply.toLocaleString("en-US", { maximumFractionDigits: 0 })) : r ? stat("Perps OI (all venues)", usd(r.perpsOpenInterestUsd)) + stat("Perps volume", usd(r.perpsVolume24hUsd)) : ""}
    </section>
    ${c?.description ? `<p class="desc">${esc(c.description)} <span class="muted">— CoinGecko</span></p>` : ""}
    ${(m?.alerts ?? []).filter((a) => a.severity !== "info").map((a) => `<p class="alert ${a.severity}">${esc(a.message)}</p>`).join("")}
    <section class="grid2">
      <div class="card"><h3>Venues <small>CoinGecko derivatives tickers</small></h3>
        ${m && m.venues.length ? `<table class="t sm"><thead><tr><th>Venue</th><th class="r">Price</th><th class="r">Funding</th><th class="r">APR <i>Est.</i></th><th class="r">Basis</th><th class="r">OI</th><th class="r">Traded</th></tr></thead><tbody>${m.venues
          .map((x) => `<tr class="${x.inConsensus ? "" : "dim"}"><td>${esc(x.venue)}</td><td class="r">${px(x.price)}</td><td class="r">${x.fundingRatePct == null ? NONE : `${x.fundingRatePct.toFixed(4)}%${x.intervalH ? `/${x.intervalH}h` : ""}`}</td><td class="r ${cls(x.fundingApr)}">${pct(x.fundingApr, 1)}</td><td class="r">${pct(x.basisVsSpotPct, 3)}</td><td class="r">${usd(x.openInterestUsd)}</td><td class="r">${ago(x.lastTradedAt)}</td></tr>`)
          .join("")}</tbody></table>` : `<p class="muted">No other venue for this market in CoinGecko's derivatives tickers.</p>`}
        ${cgNote}</div>
      <div class="card"><h3>On Solana <small>the spot leg</small></h3>
        ${v.solana.length ? v.solana.map((s) => `<div class="leg"><b>${esc(s.symbol)}</b> <span class="muted">${esc(s.name)}${s.issuer ? ` · ${esc(s.issuer)}` : ""}</span><div class="row"><span>Price on Solana</span><b>${px(s.onchain?.priceUsd)}</b></div><div class="row"><span>Perp vs Solana token</span><b class="${cls(s.perpVsSolanaPct)}">${pct(s.perpVsSolanaPct, 3)}</b></div><div class="row"><span>Top pool</span><b>${esc(s.onchain?.topPool?.name ?? NONE)} ${s.onchain?.topPool ? `· ${usd(s.onchain.topPool.reserveUsd)}` : ""}</b></div><a class="mint" href="https://solscan.io/token/${esc(s.mint)}" target="_blank" rel="noopener noreferrer">${esc(s.mint.slice(0, 6))}…${esc(s.mint.slice(-4))}</a></div>`).join("") + gtNote : `<p class="muted">CoinGecko lists no Solana token for this asset.</p>`}
        <a class="btn ghost" href="#/deposit">Fund Hyperliquid from Solana →</a></div>
    </section>
    <section class="card"><h3>News <small>${n ? n.items.length : 0} for ${esc(coin)}</small></h3>${n && n.items.length ? n.items.map(newsRow).join("") : `<p class="muted">No headline names this market right now.</p>`}</section>
    ${sourcesBox(v.sources)}`;
}

/* ---------------------------------------------------------------- news & watch */
const ytEmbed = (id, vertical = false) => `<div class="yt ${vertical ? "v" : ""}" data-id="${esc(id)}"><img src="https://i.ytimg.com/vi/${esc(id)}/hqdefault.jpg" alt="" loading="lazy"><button aria-label="Play">▶</button></div>`;
const chips = (assets) => assets.map((a) => `<a class="chip" href="#/asset/${encodeURIComponent(a)}">${esc(a)}</a>`).join("");
const newsRow = (it) =>
  `<article class="news ${it.kind}"><div class="meta"><span class="src">${esc(it.publisher)}</span><span class="muted">${esc(it.kind)} · ${ago(it.publishedAt)}${it.source === "coingecko" ? " · via CoinGecko News" : ""}</span></div>
   <a class="title" href="${esc(it.url)}" target="_blank" rel="noopener noreferrer">${esc(it.kind === "post" && it.text ? it.text : it.title)}</a>
   ${it.video ? ytEmbed(it.video.id) : ""}<div class="chips">${chips(it.assets)}</div></article>`;
let newsKind = "all";
async function news() {
  app.innerHTML = `<div class="empty">Reading the sources…</div>`;
  const v = await get(`/api/news?kind=${newsKind}&limit=80`);
  // the lead video is one about a market (tagged), else the newest video
  const videos = v.items.filter((i) => i.video);
  const hero = videos.find((i) => i.assets.length) ?? videos[0];
  const rest = v.items.filter((i) => i !== hero);
  const press = rest.filter((i) => i.kind === "article");
  const other = rest.filter((i) => i.kind !== "article");
  let html = "";
  let p = 0;
  other.forEach((it, i) => {
    html += newsRow(it);
    if (i % 4 === 3 && p < press.length) {
      html += `<div class="band"><h4>From the press</h4><div class="bandrow">${press.slice(p, p + 3).map(newsRow).join("")}</div></div>`;
      p += 3;
    }
  });
  html += press.slice(p).map(newsRow).join("");
  app.innerHTML = `
    <section class="head"><div><h1>News</h1><p class="sub">Headlines link to the original; videos play in YouTube's own player; posts from public Telegram channels and exchange announcements. ${cgNote}</p></div>
      <div class="pills">${["all", "video", "article", "post", "announcement", "filing"].map((k) => `<button class="pill ${k === newsKind ? "on" : ""}" data-k="${k}">${{ all: "All", video: "Videos", article: "Press", post: "Posts", announcement: "Exchanges", filing: "SEC 8-K" }[k]}</button>`).join("")}</div></section>
    ${hero ? `<section class="hero">${ytEmbed(hero.video.id)}<div><span class="src">${esc(hero.publisher)}</span><h2><a href="${esc(hero.url)}" target="_blank" rel="noopener noreferrer">${esc(hero.title)}</a></h2><p class="muted">${ago(hero.publishedAt)} ago</p><div class="chips">${chips(hero.assets)}</div></div></section>` : ""}
    <section class="latest"><h3>Latest</h3>${html || `<p class="muted">Nothing from the sources right now.</p>`}</section>
    <section class="card"><h3>By day</h3>${v.byDay.slice(0, 10).map((d) => `<span class="day">${esc(d.day)} · ${d.count}</span>`).join("")}</section>
    ${sourcesBox(v.sources)}`;
  app.querySelectorAll("[data-k]").forEach((b) => b.addEventListener("click", () => ((newsKind = b.dataset.k), news())));
}
let watchIdx = 0;
async function watch() {
  app.innerHTML = `<div class="empty">Reading the channels…</div>`;
  const v = await get(`/api/news?kind=video&limit=60`);
  const tagged = v.items.filter((i) => i.assets.length);
  const list = [...tagged.filter((i) => i.text === "short"), ...tagged.filter((i) => i.text !== "short")];
  const draw = () => {
    const it = list[watchIdx];
    app.innerHTML = it
      ? `<section class="watch"><div class="reel">${ytEmbed(it.video.id, it.text === "short")}</div><div class="wside"><span class="src">${esc(it.publisher)}</span><h2>${esc(it.title)}</h2><p class="muted">${ago(it.publishedAt)} ago · ${watchIdx + 1}/${list.length}</p><div class="chips">${chips(it.assets)}</div>
         <div class="arrows"><button class="pill" id="up" ${watchIdx === 0 ? "disabled" : ""}>↑ Previous</button><button class="pill" id="down" ${watchIdx >= list.length - 1 ? "disabled" : ""}>↓ Next</button></div><p class="muted small">Official YouTube embeds only: nothing is copied or rehosted.</p></div></section>`
      : `<div class="empty">No videos from the channels right now.</div>`;
    $("#up")?.addEventListener("click", () => ((watchIdx = Math.max(0, watchIdx - 1)), draw()));
    $("#down")?.addEventListener("click", () => ((watchIdx = Math.min(list.length - 1, watchIdx + 1)), draw()));
  };
  draw();
}
document.addEventListener("click", (e) => {
  const box = e.target.closest?.(".yt");
  if (!box || box.querySelector("iframe")) return;
  const id = box.dataset.id;
  box.innerHTML = `<iframe src="https://www.youtube-nocookie.com/embed/${encodeURIComponent(id)}?autoplay=1&mute=1&playsinline=1&rel=0" title="YouTube video" allow="autoplay; encrypted-media; picture-in-picture" allowfullscreen></iframe>`;
});

/* ---------------------------------------------------------------- deposit from Solana */
const USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
async function solanaUsdc(owner) {
  const r = await fetch("https://api.mainnet-beta.solana.com", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "getTokenAccountsByOwner", params: [owner, { mint: USDC }, { encoding: "jsonParsed" }] }) });
  const j = await r.json();
  if (!Array.isArray(j?.result?.value)) return null;
  return j.result.value.reduce((s, a) => s + (Number(a.account?.data?.parsed?.info?.tokenAmount?.uiAmount) || 0), 0);
}
async function deposit() {
  const state = { amount: 100, token: "USDC", wallet: null, usdc: null };
  const draw = async () => {
    app.innerHTML = `<section class="head"><div><h1>Fund Hyperliquid from Solana</h1><p class="sub">Live quotes for moving USDC or SOL from a Solana wallet into a Hyperliquid perps balance. Quotes only: you would sign in your own wallet.</p></div></section>
      <section class="grid2"><div class="card"><h3>Amount</h3><div class="amt"><input id="amt" type="number" min="1" step="any" value="${state.amount}"><select id="tok"><option ${state.token === "USDC" ? "selected" : ""}>USDC</option><option ${state.token === "SOL" ? "selected" : ""}>SOL</option></select></div>
        <button class="btn" id="phantom">${state.wallet ? `Connected ${esc(state.wallet.slice(0, 4))}…${esc(state.wallet.slice(-4))}` : "Connect a Solana wallet (read balance)"}</button>
        ${state.wallet ? `<p class="muted">USDC on Solana: <b>${state.usdc == null ? NONE : state.usdc.toLocaleString("en-US", { maximumFractionDigits: 2 })}</b> ${state.usdc ? `<button class="pill" id="useall">Use all</button>` : ""}</p>` : ""}</div>
        <div class="card" id="routes"><div class="empty">Quoting…</div></div></section>`;
    $("#amt").addEventListener("change", (e) => ((state.amount = Number(e.target.value) || 0), quote()));
    $("#tok").addEventListener("change", (e) => ((state.token = e.target.value), quote()));
    $("#useall")?.addEventListener("click", () => ((state.amount = Math.floor(state.usdc * 100) / 100), (state.token = "USDC"), draw()));
    $("#phantom").addEventListener("click", async () => {
      const p = window.phantom?.solana ?? window.solana;
      if (!p) return alert("No Solana wallet extension found in this browser.");
      const r = await p.connect();
      state.wallet = r.publicKey.toString();
      state.usdc = await solanaUsdc(state.wallet).catch(() => null);
      draw();
    });
    quote();
  };
  const quote = async () => {
    const box = $("#routes");
    if (!(state.amount > 0)) return (box.innerHTML = `<p class="muted">Enter an amount.</p>`);
    const v = await get(`/api/deposit?amount=${state.amount}&token=${state.token}`);
    box.innerHTML = `<h3>Routes <small>${state.amount} ${state.token} → Hyperliquid USDC</small></h3>${v.routes
      .map((r) => `<div class="route ${r.status}"><div class="rh"><b>${esc(r.label)}</b><span class="st ${r.status}">${r.status.replace("_", " ").toLowerCase()}</span></div>${r.status === "AVAILABLE" ? `<div class="row"><span>You receive</span><b>${r.expectedOut == null ? NONE : `${r.expectedOut.toFixed(2)} USDC`}</b></div><div class="row"><span>Minimum</span><b>${r.minOut == null ? NONE : `${r.minOut.toFixed(2)} USDC`}</b></div><div class="row"><span>Fee</span><b>${usd(r.feeUsd, 4)}</b></div><div class="row"><span>Time</span><b>${r.etaSeconds == null ? NONE : `~${r.etaSeconds}s`}</b></div>` : ""}${r.reason ? `<p class="muted small">${esc(r.reason)}</p>` : ""}<a class="small" href="${esc(r.reference)}" target="_blank" rel="noopener noreferrer">How it works</a></div>`)
      .join("")}<p class="muted small">${esc(v.buyback.note)}</p>`;
  };
  draw();
}

/* ---------------------------------------------------------------- router */
async function route() {
  const [, r, arg] = (location.hash || "#/monitor").split("/");
  document.querySelectorAll("#nav a").forEach((a) => a.classList.toggle("on", a.dataset.r === r));
  try {
    if (r === "asset" && arg) await asset(decodeURIComponent(arg));
    else if (r === "news") await news();
    else if (r === "watch") await watch();
    else if (r === "deposit") await deposit();
    else await monitor();
  } catch (e) {
    app.innerHTML = `<div class="empty">The server did not answer (${esc(e.message)}). Try again in a moment.</div>`;
  }
}
window.addEventListener("hashchange", route);
route();
