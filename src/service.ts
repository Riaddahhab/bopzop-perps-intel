import {
  CG_ATTRIBUTION,
  GT_ATTRIBUTION,
  MONITOR_METHODOLOGY,
  MONITOR_THRESHOLDS,
  NEWS_METHODOLOGY,
  assetAliases,
  basisPct,
  buildFundingMonitor,
  dedupeNews,
  monitorRow,
  newsByDay,
  parseCgNews,
  tagAssets,
  type CgCoinDetail,
  type CgDerivTicker,
  type CgHlLink,
  type CgOnchainToken,
  type CgRwaDetail,
  type CgRwaMarket,
  type CgSpot,
  type DepositRoute,
  type IntelSource,
  type MonitorInputs,
  type NewsItem,
  type NewsKind,
  type PerpsAssetView,
  type PerpsDepositView,
  type PerpsMonitorView,
  type PerpsNewsView,
  type SolanaLeg,
} from "./intel.js";
import { readMarkets, type PerpMarket } from "./hyperliquid.js";
import { CCTP_REFERENCE, CoinGeckoHackClient, DepositQuotes, MAYAN_REFERENCE, PUBLISHER_RSS, PerpsNewsReaders, TELEGRAM_CHANNELS, YOUTUBE_CHANNELS, type NewsReadResult } from "./sources.js";

/**
 * The service behind the API: every upstream answer kept in memory for its TTL (and served past it, labelled by its age, while
 * the source fails); nothing is ever invented — a block whose source failed says so (status + reason).
 */
type Got<T> = { data: T; at: number } | { data: null; reason: string };
const TTL = { markets: 15_000, links: 600_000, derivatives: 180_000, spots: 120_000, rwas: 300_000, coins: 3_600_000, coin: 1_800_000, onchain: 300_000, cgNews: 600_000, rss: 600_000, youtube: 1_200_000, telegram: 600_000, exchanges: 900_000, sec: 1_800_000, secTickers: 86_400_000, mayan: 20_000, cctp: 300_000 };
const STALE = 6 * 3_600_000;

export interface ServiceOptions {
  coingeckoKey: string | null;
  xPosts?: string[];
  now?: () => number;
}
/** A gap of 20 % or more is a token on another basis (a different share ratio, a thin pool), not a basis: not compared. */
const comparable = (pct: number | null): number | null => (pct !== null && Math.abs(pct) >= MONITOR_THRESHOLDS.mismatchPct ? null : pct);

export function createService(opts: ServiceOptions) {
  const now = opts.now ?? Date.now;
  const cg = new CoinGeckoHackClient({ apiKey: opts.coingeckoKey });
  const readers = new PerpsNewsReaders();
  const deposit = new DepositQuotes();
  const store = new Map<string, { at: number; data: unknown }>();
  const inflight = new Map<string, Promise<{ at: number; data: unknown }>>();
  async function cached<T>(key: string, ttl: number, read: () => Promise<T>): Promise<Got<T>> {
    const kept = store.get(key) as { at: number; data: T } | undefined;
    if (kept && now() - kept.at < ttl) return kept;
    const run =
      (inflight.get(key) as Promise<{ at: number; data: T }> | undefined) ??
      (async () => {
        const data = await read();
        const fresh = { at: now(), data };
        store.set(key, fresh);
        return fresh;
      })().finally(() => inflight.delete(key));
    inflight.set(key, run);
    try {
      return await run;
    } catch (e) {
      if (kept && now() - kept.at < ttl + STALE) return kept;
      const err = e as { code?: string; detail?: string };
      return { data: null, reason: err.detail === "COINGECKO_ANALYST_ONLY" ? "CoinGecko news needs the Analyst plan (COINGECKO_API_KEY)." : err.code === "RATE_LIMITED" ? "The source is at its request limit right now." : "The source does not answer right now." };
    }
  }
  const src = (source: string, label: string, g: Got<unknown>, count: number | null = null): IntelSource => ({ source, label, status: g.data !== null ? "AVAILABLE" : "UNAVAILABLE", reason: "reason" in g ? g.reason : null, observedAt: "reason" in g ? null : g.at, count });
  const cgLabel = (what: string) => `${cg.access() === "analyst" ? "CoinGecko API (Analyst)" : "CoinGecko public API (keyless)"} · ${what}`;
  const ids = (xs: string[]) => [...new Set(xs)].sort();

  const markets = () => cached<PerpMarket[]>("hl:markets", TTL.markets, readMarkets);
  const links = () => cached<CgHlLink[]>("cg:links", TTL.links, async () => (await cg.hyperliquidTickers()).links);
  const derivatives = () => cached<CgDerivTicker[]>("cg:deriv", TTL.derivatives, async () => (await cg.derivatives()).tickers);
  const spots = (list: string[]) => cached<Record<string, CgSpot>>(`cg:spots:${list.join(",")}`, TTL.spots, async () => (list.length ? (await cg.simplePrice(list)).spots : {}));
  const rwaMarkets = (list: string[]) => cached<CgRwaMarket[]>(`cg:rwas:${list.join(",")}`, TTL.rwas, async () => (list.length ? (await cg.rwaMarkets(list)).rwas : []));
  const coinsMeta = (list: string[]) => cached<Record<string, { name: string; image: string | null; symbol: string }>>(`cg:coins:${list.join(",")}`, TTL.coins, async () => (list.length ? (await cg.coinsMarkets(list)).coins : {}));

  async function inputs(extra: string | null = null) {
    const m = await markets();
    const list = m.data ?? [];
    const [l, d] = await Promise.all([links(), derivatives()]);
    const linkOf = new Map((l.data ?? []).map((x) => [x.coin, x]));
    const top = [...list].sort((a, b) => (b.dayNtlVlm ?? -1) - (a.dayNtlVlm ?? -1)).slice(0, 80);
    const wanted = extra ? [...top, ...list.filter((x) => x.coin === extra && !top.includes(x))] : top;
    const cgIds = ids(wanted.flatMap((x) => (linkOf.get(x.coin)?.coinId ? [linkOf.get(x.coin)!.coinId!] : [])));
    const rwaIds = ids(wanted.flatMap((x) => (linkOf.get(x.coin)?.rwaId ? [linkOf.get(x.coin)!.rwaId!] : [])));
    const [sp, rw, meta] = await Promise.all([spots(cgIds), rwaMarkets(rwaIds), coinsMeta(cgIds)]);
    const rwas = Object.fromEntries((rw.data ?? []).map((r) => [r.id, r]));
    const images: Record<string, string> = {};
    const names: Record<string, string> = {};
    for (const [id, c] of Object.entries(meta.data ?? {})) if (c.image) images[id] = c.image;
    for (const mk of list) {
      const lk = linkOf.get(mk.coin);
      const nm = lk?.coinId ? meta.data?.[lk.coinId]?.name : lk?.rwaId ? rwas[lk.rwaId]?.name : null;
      if (nm) names[mk.coin] = nm;
    }
    const inp: MonitorInputs = { markets: wanted, hlObservedAt: m.data ? m.at : null, links: l.data ?? [], tickers: d.data ?? [], spots: sp.data ?? {}, rwas, images, now: now() };
    const sources = [src("hyperliquid", "Hyperliquid info API", m, list.length), src("coingecko:links", cgLabel("Hyperliquid tickers map"), l, l.data?.length ?? null), src("coingecko:derivatives", cgLabel("derivatives tickers"), d, d.data?.length ?? null), src("coingecko:spots", cgLabel("spot prices"), sp), src("coingecko:rwas", cgLabel("RWA tokenized prices"), rw, rw.data?.length ?? null)];
    return { inp, list, names, sources, keyProblem: cg.keyProblem() };
  }
  const env = (status: PerpsMonitorView["status"], reason: string | null, observedAt: number | null, methodology: string, sources: IntelSource[]) => ({ status, reason, observedAt, methodology, sources, attribution: CG_ATTRIBUTION });

  return {
    async monitor(): Promise<PerpsMonitorView> {
      const b = await inputs();
      if (!b.inp.markets.length) return { version: "perps-monitor-v1", ...env("UNAVAILABLE", "Hyperliquid does not answer right now.", null, MONITOR_METHODOLOGY, b.sources), hlObservedAt: null, cgObservedAt: null, rows: [], alerts: [], thresholds: MONITOR_THRESHOLDS };
      const { rows, alerts } = buildFundingMonitor(b.inp);
      return { version: "perps-monitor-v1", ...env("AVAILABLE", b.keyProblem, b.inp.hlObservedAt, MONITOR_METHODOLOGY, b.sources), hlObservedAt: b.inp.hlObservedAt, cgObservedAt: b.sources.find((s) => s.source === "coingecko:derivatives")?.observedAt ?? null, rows: rows.map((r) => ({ ...r, name: b.names[r.coin] ?? r.name })), alerts, thresholds: MONITOR_THRESHOLDS };
    },
    async asset(coin: string): Promise<PerpsAssetView> {
      const b = await inputs(coin);
      const market = b.inp.markets.find((x) => x.coin === coin);
      const empty = { coin, kind: "unknown" as const, cgId: null, rwaId: null, coingecko: null, rwa: null, monitor: null, solana: [] };
      if (!market) return { version: "perps-asset-v1", ...env("UNAVAILABLE", "Unknown market.", null, MONITOR_METHODOLOGY, b.sources), ...empty };
      const link = b.inp.links.find((l) => l.coin === coin) ?? null;
      const sources = [...b.sources];
      let coinDetail: CgCoinDetail | null = null;
      let rwa: CgRwaDetail | null = null;
      if (link?.coinId) {
        const g = await cached<CgCoinDetail | null>(`cg:coin:${link.coinId}`, TTL.coin, async () => (await cg.coin(link.coinId!)).coin);
        coinDetail = g.data ?? null;
        sources.push(src("coingecko:coin", cgLabel("coin data"), g));
      } else if (link?.rwaId) {
        const g = await cached<CgRwaDetail | null>(`cg:rwa:${link.rwaId}`, TTL.coin, async () => (await cg.rwa(link.rwaId!)).rwa);
        // the RWA detail may be refused (keyless rate): the tokenized market row the monitor already read still answers
        const row = b.inp.rwas[link.rwaId];
        rwa = g.data ?? (row ? { ...row, tokens: [], perpsVolume24hUsd: null, perpsOpenInterestUsd: null } : null);
        sources.push(src("coingecko:rwa", cgLabel("RWA data"), g));
      }
      const legs: Array<{ mint: string; symbol: string; name: string; issuer: string | null }> = [];
      if (coinDetail?.solanaMint) legs.push({ mint: coinDetail.solanaMint, symbol: coinDetail.symbol, name: coinDetail.name, issuer: null });
      for (const t of rwa?.tokens ?? []) if (t.solanaMint && legs.length < 4) legs.push({ mint: t.solanaMint, symbol: t.symbol, name: t.name, issuer: t.issuer });
      const solana: SolanaLeg[] = [];
      for (const l of legs) {
        const g = await cached<CgOnchainToken | null>(`cg:onchain:${l.mint}`, TTL.onchain, async () => (await cg.onchainToken("solana", l.mint)).token);
        solana.push({ ...l, onchain: g.data ?? null, perpVsSolanaPct: comparable(basisPct(market.markPx, g.data?.priceUsd ?? null)) });
      }
      if (legs.length) sources.push({ source: "geckoterminal", label: GT_ATTRIBUTION.text, status: solana.some((s) => s.onchain) ? "AVAILABLE" : "UNAVAILABLE", reason: null, observedAt: now(), count: solana.filter((s) => s.onchain).length });
      let inp = b.inp;
      if (link?.coinId && !inp.spots[link.coinId]) {
        const sp = await spots([link.coinId]);
        if (sp.data) inp = { ...inp, spots: { ...inp.spots, ...sp.data } };
      }
      const row = monitorRow(market, inp);
      return { version: "perps-asset-v1", ...env("AVAILABLE", link ? null : "CoinGecko does not map this market yet.", inp.hlObservedAt, MONITOR_METHODOLOGY, sources), coin, kind: link?.coinId ? "crypto" : link?.rwaId ? "rwa" : "unknown", cgId: link?.coinId ?? null, rwaId: link?.rwaId ?? null, coingecko: coinDetail, rwa, monitor: { ...row, name: b.names[coin] ?? row.name }, solana };
    },
    async news(coin: string | null, kind: NewsKind | "all", limit: number): Promise<PerpsNewsView> {
      const b = await inputs(coin);
      const aliases = assetAliases(b.list, b.names);
      const cgIdOf: Record<string, string> = {};
      for (const l of b.inp.links) if (l.coinId) cgIdOf[l.coin] = l.coinId;
      const coinOfCg: Record<string, string> = {};
      for (const [c, id] of Object.entries(cgIdOf)) if (!coinOfCg[id]) coinOfCg[id] = c;
      const read = (key: string, ttl: number, label: string, fn: () => Promise<NewsReadResult>) =>
        cached<NewsItem[]>(`news:${key}`, ttl, async () => {
          const r = await fn();
          if (r.error) throw Object.assign(new Error(r.error), { code: r.error });
          return r.items;
        }).then((got) => ({ got, label, key }));
      const jobs = [
        ...PUBLISHER_RSS.map((f) => read(`rss:${f.id}`, TTL.rss, `${f.publisher} RSS`, () => readers.publisherRss(f))),
        ...YOUTUBE_CHANNELS.map((c) => read(`yt:${c.id}`, TTL.youtube, `${c.name} (YouTube)`, () => readers.youtube(c))),
        ...TELEGRAM_CHANNELS.map((c) => read(`tg:${c.handle}`, TTL.telegram, `${c.name} (Telegram)`, () => readers.telegram(c))),
        read("bybit", TTL.exchanges, "Bybit announcements", () => readers.bybit()),
        read("okx", TTL.exchanges, "OKX announcements", () => readers.okx()),
        ...(opts.xPosts ?? []).slice(0, 20).map((u, i) => read(`x:${i}`, 3_600_000, "X post (oEmbed)", () => readers.xPost(u))),
      ];
      const stocks = coin ? b.list.filter((x) => x.coin === coin && x.category === "stock") : b.list.filter((x) => x.category === "stock").sort((x, y) => (y.dayNtlVlm ?? -1) - (x.dayNtlVlm ?? -1)).slice(0, 6);
      if (stocks.length) {
        const t = await cached("sec:tickers", TTL.secTickers, () => readers.secTickers());
        for (const s of stocks) {
          const cik = t.data?.[s.symbol.toUpperCase()];
          if (cik) jobs.push(read(`sec:${s.coin}`, TTL.sec, `SEC EDGAR 8-K (${s.symbol})`, () => readers.sec8k(cik, s.coin)));
        }
      }
      const cgId = coin ? (cgIdOf[coin] ?? null) : null;
      const cgJobs = [cached<unknown>("cg:news:all", TTL.cgNews, async () => (await cg.news(null)).raw), ...(cgId ? [cached<unknown>(`cg:news:${cgId}`, TTL.cgNews, async () => (await cg.news(cgId)).raw)] : [])];
      const [free, cgs] = await Promise.all([Promise.all(jobs), Promise.all(cgJobs)]);
      const items: NewsItem[] = [];
      const sources: IntelSource[] = [];
      for (const j of free) {
        if (j.got.data) items.push(...j.got.data);
        sources.push(src(j.key, j.label, j.got, j.got.data?.length ?? null));
      }
      for (const g of cgs) {
        const parsed = g.data ? parseCgNews(g.data, coinOfCg, aliases) : [];
        items.push(...parsed);
        const s = src("coingecko:news", cgLabel("news"), g, g.data ? parsed.length : null);
        sources.push("reason" in g && /Analyst/.test(g.reason) ? { ...s, status: "NOT_CONFIGURED" } : s);
      }
      for (const it of items)
        if (!it.assets.length) {
          const a = tagAssets(`${it.title} ${it.kind === "post" ? (it.text ?? "") : ""}`, aliases);
          if (a.length) Object.assign(it, { assets: a, match: "alias" });
        }
      let list = dedupeNews(items);
      if (coin) list = list.filter((x) => x.assets.includes(coin));
      if (kind !== "all") list = list.filter((x) => x.kind === kind);
      return { version: "perps-news-v1", status: items.length ? "AVAILABLE" : "UNAVAILABLE", reason: items.length ? null : "No news source answered right now.", observedAt: now(), methodology: NEWS_METHODOLOGY, sources, attribution: CG_ATTRIBUTION, coin, kind, items: list.slice(0, Math.min(200, Math.max(1, limit))), byDay: newsByDay(list) };
    },
    async deposit(amount: number, token: "USDC" | "SOL"): Promise<PerpsDepositView> {
      const routes: DepositRoute[] = [];
      const off = (id: DepositRoute["id"], label: string, reference: string, reason: string, status: DepositRoute["status"] = "UNAVAILABLE"): DepositRoute => ({ id, label, from: { chain: "solana", token }, to: "hypercore", status, reason, amountIn: amount, expectedOut: null, minOut: null, feeUsd: null, etaSeconds: null, observedAt: null, reference });
      const sol = token === "SOL" ? await spots(["solana"]) : null;
      const solUsd = sol?.data?.solana?.usd ?? null;
      const m = await cached(`dep:mayan:${token}:${amount}`, TTL.mayan, () => deposit.mayanQuote(amount, token, solUsd));
      if (m.data === null) routes.push(off("mayan", "Mayan (Solana → Hyperliquid)", MAYAN_REFERENCE, m.reason));
      else if ("error" in m.data) routes.push(off("mayan", "Mayan (Solana → Hyperliquid)", MAYAN_REFERENCE, `Mayan: ${m.data.error}`));
      else routes.push({ id: "mayan", label: "Mayan (Solana → Hyperliquid)", from: { chain: "solana", token }, to: "hypercore", status: "AVAILABLE", reason: token === "SOL" ? "Fee estimated from CoinGecko's SOL price (Estimated)." : null, amountIn: amount, expectedOut: m.data.expectedOut, minOut: m.data.minOut, feeUsd: m.data.feeUsd, etaSeconds: m.data.etaSeconds, observedAt: m.at, reference: MAYAN_REFERENCE });
      if (token !== "USDC") routes.push(off("cctp", "Circle CCTP (USDC only)", CCTP_REFERENCE, "CCTP moves USDC only: swap SOL to USDC first.", "NOT_CONFIGURED"));
      else {
        const f = await cached("dep:cctp", TTL.cctp, () => deposit.cctpFastFeeBps());
        if (f.data === null) routes.push(off("cctp", "Circle CCTP fast transfer", CCTP_REFERENCE, "reason" in f ? f.reason : "No answer."));
        else routes.push({ id: "cctp", label: "Circle CCTP fast transfer", from: { chain: "solana", token }, to: "hypercore", status: "AVAILABLE", reason: "Circle's own fast-transfer fee only; Hyperliquid's forwarding fee into HyperCore is not part of this quote.", amountIn: amount, expectedOut: amount - (amount * f.data) / 10_000, minOut: null, feeUsd: (amount * f.data) / 10_000, etaSeconds: null, observedAt: f.at, reference: CCTP_REFERENCE });
      }
      return { version: "perps-deposit-v1", amount, token, routes, buyback: { shareOfFeePct: 30, builderFeePct: 0.05, note: "In bopzop, 30 % of the perps builder fee funds $BOPZOP buybacks (shown, not collected in this demo)." } };
    },
  };
}
export type Service = ReturnType<typeof createService>;
