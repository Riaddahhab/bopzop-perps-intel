import type { PerpMarket } from "./hyperliquid.js";

/**
 * perps-intel-v1 (CoinGecko API × Superteam Solana hackathon, built from 1-dic-2026): what bopzop's perps add on top of
 * Hyperliquid's own data, driven by CoinGecko's API. Pure: parsers of CoinGecko's answers and the arithmetic of the funding &
 * basis monitor, the asset pages, the news feed and the names. Nothing here reads the network.
 *
 * Rule 1 (no fake data): every figure is the source's own or computed from named inputs with the formula below; an input
 * that is missing makes the result null, never 0. Rule 2 (provenance): every row keeps its source and when it was observed;
 * CoinGecko's data is always drawn with its attribution («Data provided by CoinGecko», linked).
 *
 * Funding & basis monitor (`buildFundingMonitor`):
 * - Hyperliquid: its own hourly funding rate (metaAndAssetCtxs `funding`, a fraction per hour), mark and oracle prices.
 * - Other venues: CoinGecko `GET /derivatives` (each ticker's `funding_rate` in PERCENT per the venue's funding interval,
 *   its last price, open interest and 24 h volume). CoinGecko does not publish the interval: the APR uses the venue's
 *   documented default interval (`VENUE_FUNDING_INTERVAL_H`) and is labelled Estimated; a venue without a known interval has
 *   no APR and is left out of the consensus.
 * - Spot reference: CoinGecko `GET /simple/price` (crypto) or `GET /rwas/{id}` tokenized market price (stocks, ETFs,
 *   commodities).
 * - APR % = rate per interval × (24 ÷ interval hours) × 365 (simple, not compounded). Basis % = (perp price − spot) ÷ spot × 100.
 * - Consensus = the median APR of the other venues whose last trade is at most `VENUE_MAX_AGE_MS` old (at least 2 venues).
 * - Alerts: funding gap between Hyperliquid and the consensus, Hyperliquid's mark vs CoinGecko's spot, extreme funding, and
 *   a stale spot (compared only when the two observations are at most `SPOT_MAX_SKEW_MS` apart).
 */
export const PERPS_INTEL_VERSION = "perps-intel-v1" as const;
export const CG_REFERENCE = "https://docs.coingecko.com/reference/introduction";
/** CoinGecko's attribution guide (brand.coingecko.com/resources/attribution-guide): text linked to coingecko.com, close to the data. */
export const CG_ATTRIBUTION = { text: "Data provided by CoinGecko", href: "https://www.coingecko.com/?utm_source=bopzop&utm_medium=referral" } as const;
export const GT_ATTRIBUTION = { text: "On-chain data provided by GeckoTerminal", href: "https://www.geckoterminal.com/?utm_source=bopzop&utm_medium=referral" } as const;

/** Which CoinGecko access answered: the hackathon Analyst key (pro-api) or the keyless public API (fewer endpoints, no news). */
export type CgAccess = "analyst" | "public";
export type IntelStatus = "AVAILABLE" | "UNAVAILABLE" | "NOT_CONFIGURED" | "DISABLED";
export interface IntelSource {
  source: string;
  label: string;
  status: IntelStatus;
  reason: string | null;
  observedAt: number | null;
  /** Items this source gave to the answer (null = not counted). */
  count: number | null;
}
export interface IntelEnvelope {
  status: IntelStatus;
  reason: string | null;
  observedAt: number | null;
  methodology: string;
  sources: IntelSource[];
  attribution: { text: string; href: string } | null;
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
export const fin = (v: unknown): number | null => {
  const n = typeof v === "string" && v.trim() !== "" ? Number(v) : typeof v === "number" ? v : NaN;
  return Number.isFinite(n) ? n : null;
};
const str = (v: unknown, max = 400): string | null => (typeof v === "string" && v.trim() !== "" ? v.trim().slice(0, max) : null);
/** Epoch seconds or ms or an ISO date → ms; null when it is none of them. */
export function toMs(v: unknown): number | null {
  if (typeof v === "string" && /^\d{4}-\d{2}-\d{2}/.test(v)) {
    const t = Date.parse(v);
    return Number.isFinite(t) ? t : null;
  }
  const n = fin(v);
  if (n === null || n <= 0) return null;
  return n < 1e12 ? n * 1000 : n;
}
export function median(xs: readonly number[]): number | null {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
}

/* ------------------------------------------------------------------------------------------------------------------------
 * CoinGecko answers → rows
 * --------------------------------------------------------------------------------------------------------------------- */
export interface CgDerivTicker {
  exchangeId: string;
  market: string;
  symbol: string;
  indexId: string | null;
  coinId: string | null;
  rwaId: string | null;
  contractType: "perpetual" | "futures" | null;
  price: number | null;
  index: number | null;
  /** The venue's current funding rate, in percent per its funding interval (CoinGecko's `funding_rate`). */
  fundingRatePct: number | null;
  openInterestUsd: number | null;
  volume24hUsd: number | null;
  change24hPct: number | null;
  lastTradedAt: number | null;
}
/** CoinGecko `GET /derivatives` → tickers (perpetuals only; an entry without exchange or symbol is dropped). */
export function parseCgDerivatives(raw: unknown): CgDerivTicker[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((r): CgDerivTicker[] => {
    if (!isObj(r)) return [];
    const exchangeId = str(r.exchange_id, 80);
    const symbol = str(r.symbol, 80);
    if (!exchangeId || !symbol) return [];
    const ct = r.contract_type === "perpetual" ? "perpetual" : r.contract_type === "futures" ? "futures" : null;
    if (ct !== "perpetual") return [];
    return [
      {
        exchangeId,
        market: str(r.market, 80) ?? exchangeId,
        symbol,
        indexId: str(r.index_id, 40)?.toUpperCase() ?? null,
        coinId: str(r.coin_id, 120),
        rwaId: str(r.rwa_id, 120),
        contractType: ct,
        price: fin(r.price),
        index: fin(r.index),
        fundingRatePct: fin(r.funding_rate),
        openInterestUsd: fin(r.open_interest),
        volume24hUsd: fin(r.volume_24h),
        change24hPct: fin(r.price_percentage_change_24h),
        lastTradedAt: toMs(r.last_traded_at),
      },
    ];
  });
}

/**
 * CoinGecko `GET /derivatives/exchanges/hyperliquid?include_tickers=unexpired` → bopzop's Hyperliquid coin → CoinGecko ids.
 * CoinGecko writes the main dex as «BTC-USD» and HIP-3 dexes as «XYZ:NVDA-USD»; bopzop's coins are «BTC» and «xyz:NVDA».
 */
export interface CgHlLink {
  coin: string;
  coinId: string | null;
  rwaId: string | null;
  fundingRatePct: number | null;
  indexBasisPct: number | null;
  last: number | null;
  index: number | null;
  openInterestUsd: number | null;
  lastTradedAt: number | null;
}
export function cgSymbolToHlCoin(symbol: string): string | null {
  const m = /^(?:([A-Za-z0-9]{1,12}):)?([A-Za-z0-9]{1,24})-USD[CT]?$/.exec(symbol.trim());
  if (!m) return null;
  return m[1] ? `${m[1].toLowerCase()}:${m[2]}` : m[2]!;
}
export function parseCgHyperliquidTickers(raw: unknown): CgHlLink[] {
  const tickers = isObj(raw) && Array.isArray(raw.tickers) ? raw.tickers : [];
  return tickers.flatMap((t): CgHlLink[] => {
    if (!isObj(t) || t.contract_type !== "perpetual") return [];
    const coin = typeof t.symbol === "string" ? cgSymbolToHlCoin(t.symbol) : null;
    if (!coin) return [];
    return [
      {
        coin,
        coinId: str(t.coin_id, 120),
        rwaId: str(t.rwa_id, 120),
        fundingRatePct: fin(t.funding_rate),
        indexBasisPct: fin(t.index_basis_percentage),
        last: fin(t.last),
        index: fin(t.index),
        openInterestUsd: fin(t.open_interest_usd),
        lastTradedAt: toMs(t.last_traded),
      },
    ];
  });
}

export interface CgSpot {
  id: string;
  usd: number | null;
  change24hPct: number | null;
  marketCapUsd: number | null;
  volume24hUsd: number | null;
  updatedAt: number | null;
}
/** CoinGecko `GET /simple/price?…&include_24hr_change=true&include_last_updated_at=true` → spot rows. */
export function parseCgSimplePrice(raw: unknown): Record<string, CgSpot> {
  const out: Record<string, CgSpot> = {};
  if (!isObj(raw)) return out;
  for (const [id, v] of Object.entries(raw)) {
    if (!isObj(v)) continue;
    out[id] = { id, usd: fin(v.usd), change24hPct: fin(v.usd_24h_change), marketCapUsd: fin(v.usd_market_cap), volume24hUsd: fin(v.usd_24h_vol), updatedAt: toMs(v.last_updated_at) };
  }
  return out;
}

export type RwaAssetType = "stock" | "commodity" | "etf";
export interface CgRwaMarket {
  id: string;
  symbol: string;
  name: string;
  assetType: RwaAssetType | null;
  image: string | null;
  priceUsd: number | null;
  marketCapUsd: number | null;
  volume24hUsd: number | null;
  change24hPct: number | null;
  high24h: number | null;
  low24h: number | null;
  updatedAt: number | null;
  sparkline7d: number[];
}
const assetType = (v: unknown): RwaAssetType | null => (v === "stock" || v === "commodity" || v === "etf" ? v : null);
function rwaMarketData(id: string, r: Record<string, unknown>): CgRwaMarket {
  const m = isObj(r.tokenized_market_data) ? r.tokenized_market_data : {};
  const spark = isObj(m.sparkline_in_7d) && Array.isArray(m.sparkline_in_7d.price) ? m.sparkline_in_7d.price.map(fin).filter((x): x is number => x !== null) : [];
  const image = isObj(r.image) ? str(r.image.small, 600) ?? str(r.image.large, 600) : str(r.image, 600);
  return {
    id,
    symbol: (str(r.symbol, 40) ?? id).toUpperCase(),
    name: str(r.name, 120) ?? id,
    assetType: assetType(r.asset_type),
    image,
    priceUsd: fin(m.current_price),
    marketCapUsd: fin(m.market_cap),
    volume24hUsd: fin(m.total_volume),
    change24hPct: fin(m.price_change_percentage_24h),
    high24h: fin(m.high_24h),
    low24h: fin(m.low_24h),
    updatedAt: toMs(m.last_updated),
    sparkline7d: spark.slice(-168),
  };
}
/** CoinGecko `GET /rwas/markets` → rows. */
export function parseCgRwaMarkets(raw: unknown): CgRwaMarket[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((r) => (isObj(r) && typeof r.id === "string" ? [rwaMarketData(r.id, r)] : []));
}
export interface CgRwaToken {
  id: string;
  symbol: string;
  name: string;
  issuer: string | null;
  /** The token's Solana mint when CoinGecko lists one in `platforms.solana`. */
  solanaMint: string | null;
  platforms: string[];
}
export interface CgRwaDetail extends CgRwaMarket {
  tokens: CgRwaToken[];
  perpsVolume24hUsd: number | null;
  perpsOpenInterestUsd: number | null;
}
/** CoinGecko `GET /rwas/{id}?tokens=true&tokenized_market_data=true&perps_market_data=true` → detail. */
export function parseCgRwaDetail(raw: unknown): CgRwaDetail | null {
  if (!isObj(raw) || typeof raw.id !== "string") return null;
  const base = rwaMarketData(raw.id, raw);
  const perps = isObj(raw.perps_market_data) ? raw.perps_market_data : {};
  const tokens = (Array.isArray(raw.tokens) ? raw.tokens : []).flatMap((t): CgRwaToken[] => {
    if (!isObj(t) || typeof t.id !== "string") return [];
    const platforms = isObj(t.platforms) ? t.platforms : {};
    const sol = str(platforms.solana, 60);
    return [
      {
        id: t.id,
        symbol: (str(t.symbol, 40) ?? t.id).toUpperCase(),
        name: str(t.name, 120) ?? t.id,
        issuer: isObj(t.issuer_details) ? str(t.issuer_details.name, 80) : null,
        solanaMint: sol && /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(sol) ? sol : null,
        platforms: Object.keys(platforms).slice(0, 20),
      },
    ];
  });
  return { ...base, tokens, perpsVolume24hUsd: fin(perps.volume_24h), perpsOpenInterestUsd: fin(perps.open_interest_24h) };
}

export interface CgCoinDetail {
  id: string;
  symbol: string;
  name: string;
  image: string | null;
  rank: number | null;
  priceUsd: number | null;
  marketCapUsd: number | null;
  fdvUsd: number | null;
  volume24hUsd: number | null;
  change24hPct: number | null;
  change7dPct: number | null;
  change30dPct: number | null;
  athUsd: number | null;
  athAt: number | null;
  atlUsd: number | null;
  circulatingSupply: number | null;
  totalSupply: number | null;
  maxSupply: number | null;
  categories: string[];
  homepage: string | null;
  twitter: string | null;
  /** CoinGecko's own first sentence(s) of the description (≤ 320 characters, cut at a sentence end). */
  description: string | null;
  solanaMint: string | null;
  updatedAt: number | null;
}
const firstSentences = (text: string | null, max = 320): string | null => {
  if (!text) return null;
  const plain = text.replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim();
  if (plain.length <= max) return plain || null;
  const cut = plain.slice(0, max);
  const end = cut.lastIndexOf(". ");
  return end > 60 ? cut.slice(0, end + 1) : `${cut.slice(0, cut.lastIndexOf(" "))}…`;
};
/** CoinGecko `GET /coins/{id}?localization=false&tickers=false&community_data=false&developer_data=false` → detail. */
export function parseCgCoin(raw: unknown): CgCoinDetail | null {
  if (!isObj(raw) || typeof raw.id !== "string") return null;
  const md = isObj(raw.market_data) ? raw.market_data : {};
  const usd = (v: unknown) => (isObj(v) ? fin(v.usd) : null);
  const links = isObj(raw.links) ? raw.links : {};
  const home = Array.isArray(links.homepage) ? links.homepage.map((x) => str(x, 300)).find((x) => x && /^https:\/\//.test(x)) ?? null : null;
  const platforms = isObj(raw.platforms) ? raw.platforms : {};
  const sol = str(platforms.solana, 60);
  return {
    id: raw.id,
    symbol: (str(raw.symbol, 40) ?? raw.id).toUpperCase(),
    name: str(raw.name, 120) ?? raw.id,
    image: isObj(raw.image) ? str(raw.image.small, 600) ?? str(raw.image.large, 600) : null,
    rank: fin(raw.market_cap_rank),
    priceUsd: usd(md.current_price),
    marketCapUsd: usd(md.market_cap),
    fdvUsd: usd(md.fully_diluted_valuation),
    volume24hUsd: usd(md.total_volume),
    change24hPct: fin(md.price_change_percentage_24h),
    change7dPct: fin(md.price_change_percentage_7d),
    change30dPct: fin(md.price_change_percentage_30d),
    athUsd: usd(md.ath),
    athAt: isObj(md.ath_date) ? toMs(md.ath_date.usd) : null,
    atlUsd: usd(md.atl),
    circulatingSupply: fin(md.circulating_supply),
    totalSupply: fin(md.total_supply),
    maxSupply: fin(md.max_supply),
    categories: Array.isArray(raw.categories) ? raw.categories.flatMap((c) => (typeof c === "string" && c ? [c.slice(0, 60)] : [])).slice(0, 8) : [],
    homepage: home,
    twitter: str(links.twitter_screen_name, 40),
    description: firstSentences(isObj(raw.description) ? str(raw.description.en, 20_000) : null),
    solanaMint: sol && /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(sol) ? sol : null,
    updatedAt: toMs(raw.last_updated),
  };
}

export interface CgOnchainToken {
  network: string;
  address: string;
  name: string | null;
  symbol: string | null;
  priceUsd: number | null;
  fdvUsd: number | null;
  volume24hUsd: number | null;
  /** The token's top pool by liquidity as GeckoTerminal reports it (its id, name and reserve). */
  topPool: { address: string; name: string | null; dex: string | null; reserveUsd: number | null } | null;
}
/** CoinGecko on-chain `GET /onchain/networks/{network}/tokens/{address}?include=top_pools` → token (GeckoTerminal data). */
export function parseCgOnchainToken(raw: unknown, network: string): CgOnchainToken | null {
  const data = isObj(raw) && isObj(raw.data) ? raw.data : null;
  const a = data && isObj(data.attributes) ? data.attributes : null;
  if (!a || typeof a.address !== "string") return null;
  const included = isObj(raw) && Array.isArray(raw.included) ? raw.included : [];
  const pools = included.flatMap((p) => {
    if (!isObj(p) || p.type !== "pool" || !isObj(p.attributes)) return [];
    const pa = p.attributes;
    const dex = isObj(p.relationships) && isObj(p.relationships.dex) && isObj(p.relationships.dex.data) ? str(p.relationships.dex.data.id, 60) : null;
    return [{ address: str(pa.address, 80) ?? "", name: str(pa.name, 80), dex, reserveUsd: fin(pa.reserve_in_usd) }];
  });
  pools.sort((x, y) => (y.reserveUsd ?? -1) - (x.reserveUsd ?? -1));
  const vol = isObj(a.volume_usd) ? fin(a.volume_usd.h24) : null;
  return { network, address: a.address, name: str(a.name, 120), symbol: str(a.symbol, 40), priceUsd: fin(a.price_usd), fdvUsd: fin(a.fdv_usd), volume24hUsd: vol, topPool: pools[0] && pools[0].address ? pools[0] : null };
}

/* ------------------------------------------------------------------------------------------------------------------------
 * Funding & basis monitor
 * --------------------------------------------------------------------------------------------------------------------- */
/**
 * The venues' documented DEFAULT funding interval in hours (their own docs; several venues settle some symbols every 4 h or
 * 1 h, so an APR from this table is Estimated). A venue not here has no APR (rule 1).
 */
export const VENUE_FUNDING_INTERVAL_H: Readonly<Record<string, number>> = {
  hyperliquid: 1,
  binance_futures: 8,
  bybit: 8,
  okex_swap: 8,
  bitget_futures: 8,
  gate_futures: 8,
  mxc_futures: 8,
  kumex: 8,
  bingx_futures: 8,
};
export const VENUE_LABEL: Readonly<Record<string, string>> = {
  hyperliquid: "Hyperliquid",
  binance_futures: "Binance",
  bybit: "Bybit",
  okex_swap: "OKX",
  bitget_futures: "Bitget",
  gate_futures: "Gate",
  mxc_futures: "MEXC",
  kumex: "KuCoin",
  bingx_futures: "BingX",
  deribit: "Deribit",
};
/** A venue's last trade older than this is not in the consensus. */
export const VENUE_MAX_AGE_MS = 30 * 60_000;
/** Hyperliquid's mark is compared with CoinGecko's spot only when the two were observed at most this far apart. */
export const SPOT_MAX_SKEW_MS = 10 * 60_000;
export const MONITOR_THRESHOLDS = {
  /** |Hyperliquid APR − consensus APR| in APR points. */
  fundingGapWarn: 15,
  fundingGapHigh: 40,
  /** |Hyperliquid mark vs spot| in %. */
  basisWarn: 0.35,
  basisHigh: 1.0,
  /** |Hyperliquid APR| above this is extreme. */
  extremeApr: 100,
  /** |mark vs spot| above this is not a basis but two different instruments (a leveraged ETF, a re-based index…): not compared. */
  mismatchPct: 20,
} as const;

/** APR % (simple) from a rate in percent per interval. */
export function aprFromIntervalPct(ratePct: number | null, intervalH: number | null): number | null {
  if (ratePct === null || intervalH === null || intervalH <= 0) return null;
  return ratePct * (24 / intervalH) * 365;
}
/** Hyperliquid's funding (a fraction per hour) → APR %. */
export const aprFromHourlyFraction = (f: number | null): number | null => (f === null ? null : f * 100 * 24 * 365);
export const basisPct = (price: number | null, spot: number | null): number | null => (price === null || spot === null || spot <= 0 ? null : ((price - spot) / spot) * 100);
/** Estimated: funding paid (+) or received (−) in a day by a $1,000 LONG at the current Hyperliquid rate held 24 h. */
export const longCarryPerDayPer1k = (hourly: number | null): number | null => (hourly === null ? null : hourly * 24 * 1000);

export interface MonitorVenue {
  exchangeId: string;
  venue: string;
  symbol: string;
  price: number | null;
  fundingRatePct: number | null;
  intervalH: number | null;
  /** Estimated: aprFromIntervalPct(fundingRatePct, intervalH). */
  fundingApr: number | null;
  basisVsSpotPct: number | null;
  openInterestUsd: number | null;
  volume24hUsd: number | null;
  lastTradedAt: number | null;
  inConsensus: boolean;
  source: "coingecko";
}
export type MonitorAlertKind = "FUNDING_GAP" | "BASIS_GAP" | "EXTREME_FUNDING" | "SPOT_STALE" | "SPOT_MISMATCH";
export interface MonitorAlert {
  kind: MonitorAlertKind;
  severity: "warn" | "high" | "info";
  coin: string;
  message: string;
  value: number | null;
  threshold: number | null;
}
export interface MonitorRow {
  coin: string;
  name: string;
  category: PerpMarket["category"];
  cgId: string | null;
  rwaId: string | null;
  image: string | null;
  hyperliquid: {
    mark: number | null;
    oracle: number | null;
    fundingHourly: number | null;
    fundingApr: number | null;
    basisVsSpotPct: number | null;
    openInterestUsd: number | null;
    volume24hUsd: number | null;
    change24hPct: number | null;
    carryPerDayPer1kLong: number | null;
  };
  spot: { price: number | null; change24hPct: number | null; updatedAt: number | null; source: "coingecko:simple-price" | "coingecko:rwa" | null };
  venues: MonitorVenue[];
  consensus: { medianApr: number | null; venues: number; minApr: number | null; maxApr: number | null; minVenue: string | null; maxVenue: string | null };
  /** Hyperliquid APR − consensus APR (APR points). */
  fundingGapApr: number | null;
  /** Estimated, before fees: the widest APR spread between two venues in the consensus (Hyperliquid included). */
  venueSpreadApr: number | null;
  alerts: MonitorAlert[];
  /** The worst alert's severity, or null. */
  risk: "high" | "warn" | null;
}
export interface PerpsMonitorView extends IntelEnvelope {
  version: "perps-monitor-v1";
  hlObservedAt: number | null;
  cgObservedAt: number | null;
  rows: MonitorRow[];
  alerts: MonitorAlert[];
  thresholds: typeof MONITOR_THRESHOLDS;
}
export const MONITOR_METHODOLOGY =
  "perps-monitor-v1: Hyperliquid's own hourly funding and mark (metaAndAssetCtxs) against CoinGecko's derivatives tickers (funding_rate in % per the venue's interval) and CoinGecko's spot price (simple/price; RWA: rwas tokenized price). APR % = rate × 24 ÷ interval hours × 365, simple (Estimated: CoinGecko does not publish the interval; the venue's documented default is used). Basis % = (perp − spot) ÷ spot × 100. Consensus = median APR of venues traded in the last 30 min (≥ 2 venues). Alerts: funding gap ≥ 15 / 40 APR points, mark vs spot ≥ 0.35 % / 1 %, |APR| ≥ 100 %. A mark ≥ 20 % from the spot is two different instruments (a leveraged ETF, a re-based index): the spot is not used for that market.";

export interface MonitorInputs {
  markets: readonly PerpMarket[];
  hlObservedAt: number | null;
  links: readonly CgHlLink[];
  tickers: readonly CgDerivTicker[];
  spots: Readonly<Record<string, CgSpot>>;
  rwas: Readonly<Record<string, CgRwaMarket>>;
  images?: Readonly<Record<string, string>>;
  now: number;
}

/** One market's row. */
export function monitorRow(m: PerpMarket, inp: MonitorInputs): MonitorRow {
  const link = inp.links.find((l) => l.coin === m.coin) ?? null;
  const cgId = link?.coinId ?? null;
  const rwaId = link?.rwaId ?? null;
  const cgSpot = cgId ? inp.spots[cgId] ?? null : null;
  const rwa = rwaId ? inp.rwas[rwaId] ?? null : null;
  const spot: MonitorRow["spot"] = cgSpot
    ? { price: cgSpot.usd, change24hPct: cgSpot.change24hPct, updatedAt: cgSpot.updatedAt, source: "coingecko:simple-price" }
    : rwa
      ? { price: rwa.priceUsd, change24hPct: rwa.change24hPct, updatedAt: rwa.updatedAt, source: "coingecko:rwa" }
      : { price: null, change24hPct: null, updatedAt: null, source: null };
  const skewOk = spot.updatedAt !== null && inp.hlObservedAt !== null && Math.abs(spot.updatedAt - inp.hlObservedAt) <= SPOT_MAX_SKEW_MS;
  const hlApr = aprFromHourlyFraction(m.funding);
  const rawBasis = skewOk ? basisPct(m.markPx, spot.price) : null;
  // A gap this wide is two different instruments, not a basis: the spot is not used for this market (rule 1).
  const mismatch = rawBasis !== null && Math.abs(rawBasis) >= MONITOR_THRESHOLDS.mismatchPct;
  const hlBasis = mismatch ? null : rawBasis;
  // Other venues: CoinGecko tickers of the same underlying (coin id, else the index symbol for majors), never Hyperliquid's own.
  const base = m.coin.includes(":") ? null : m.coin.replace(/^k/, "").toUpperCase();
  const venues: MonitorVenue[] = inp.tickers
    .filter((t) => t.exchangeId !== "hyperliquid" && ((cgId !== null && t.coinId === cgId) || (rwaId !== null && t.rwaId === rwaId) || (cgId === null && rwaId === null && base !== null && t.indexId === base)))
    .map((t) => {
      const intervalH = VENUE_FUNDING_INTERVAL_H[t.exchangeId] ?? null;
      const fresh = t.lastTradedAt !== null && inp.now - t.lastTradedAt <= VENUE_MAX_AGE_MS;
      const apr = aprFromIntervalPct(t.fundingRatePct, intervalH);
      return {
        exchangeId: t.exchangeId,
        venue: VENUE_LABEL[t.exchangeId] ?? t.market.replace(/\s*\((Futures|Derivatives)\)\s*$/i, ""),
        symbol: t.symbol,
        price: t.price,
        fundingRatePct: t.fundingRatePct,
        intervalH,
        fundingApr: apr,
        basisVsSpotPct: mismatch ? null : basisPct(t.price, spot.price),
        openInterestUsd: t.openInterestUsd,
        volume24hUsd: t.volume24hUsd,
        lastTradedAt: t.lastTradedAt,
        inConsensus: fresh && apr !== null,
        source: "coingecko" as const,
      };
    })
    .sort((a, b) => (b.openInterestUsd ?? -1) - (a.openInterestUsd ?? -1));
  // One row per venue (the largest by open interest; a venue may list USDT and USDC contracts).
  const seen = new Set<string>();
  const uniq = venues.filter((v) => (seen.has(v.exchangeId) ? false : (seen.add(v.exchangeId), true)));
  const cons = uniq.filter((v) => v.inConsensus);
  const aprs = cons.map((v) => v.fundingApr!);
  const medianApr = cons.length >= 2 ? median(aprs) : null;
  const all = [...cons.map((v) => ({ venue: v.venue, apr: v.fundingApr! })), ...(hlApr !== null ? [{ venue: "Hyperliquid", apr: hlApr }] : [])];
  const lo = all.length >= 2 ? all.reduce((a, b) => (b.apr < a.apr ? b : a)) : null;
  const hi = all.length >= 2 ? all.reduce((a, b) => (b.apr > a.apr ? b : a)) : null;
  const gap = hlApr !== null && medianApr !== null ? hlApr - medianApr : null;
  const alerts: MonitorAlert[] = [];
  const T = MONITOR_THRESHOLDS;
  if (gap !== null && Math.abs(gap) >= T.fundingGapWarn)
    alerts.push({ kind: "FUNDING_GAP", severity: Math.abs(gap) >= T.fundingGapHigh ? "high" : "warn", coin: m.coin, message: `Hyperliquid funding is ${gap > 0 ? "above" : "below"} the other venues by ${Math.abs(gap).toFixed(1)} APR points`, value: gap, threshold: T.fundingGapWarn });
  if (hlBasis !== null && Math.abs(hlBasis) >= T.basisWarn)
    alerts.push({ kind: "BASIS_GAP", severity: Math.abs(hlBasis) >= T.basisHigh ? "high" : "warn", coin: m.coin, message: `Hyperliquid's mark is ${Math.abs(hlBasis).toFixed(2)} % ${hlBasis > 0 ? "above" : "below"} CoinGecko's spot`, value: hlBasis, threshold: T.basisWarn });
  if (hlApr !== null && Math.abs(hlApr) >= T.extremeApr)
    alerts.push({ kind: "EXTREME_FUNDING", severity: "high", coin: m.coin, message: `Funding at ${hlApr.toFixed(0)} % APR: ${hlApr > 0 ? "longs pay shorts" : "shorts pay longs"}`, value: hlApr, threshold: T.extremeApr });
  if (mismatch)
    alerts.push({ kind: "SPOT_MISMATCH", severity: "info", coin: m.coin, message: `CoinGecko's spot is ${Math.abs(rawBasis!).toFixed(0)} % away from the perp: likely a different instrument, not compared`, value: rawBasis, threshold: MONITOR_THRESHOLDS.mismatchPct });
  if (spot.price !== null && !skewOk) alerts.push({ kind: "SPOT_STALE", severity: "info", coin: m.coin, message: "CoinGecko's spot and Hyperliquid's mark were observed too far apart to compare", value: null, threshold: SPOT_MAX_SKEW_MS / 60_000 });
  const risk = alerts.some((a) => a.severity === "high") ? "high" : alerts.some((a) => a.severity === "warn") ? "warn" : null;
  return {
    coin: m.coin,
    name: rwa?.name ?? m.symbol,
    category: m.category,
    cgId,
    rwaId,
    image: (cgId && inp.images?.[cgId]) || rwa?.image || null,
    hyperliquid: {
      mark: m.markPx,
      oracle: m.oraclePx,
      fundingHourly: m.funding,
      fundingApr: hlApr,
      basisVsSpotPct: hlBasis,
      openInterestUsd: m.openInterestUsd,
      volume24hUsd: m.dayNtlVlm,
      change24hPct: m.change24hPct,
      carryPerDayPer1kLong: longCarryPerDayPer1k(m.funding),
    },
    spot,
    venues: uniq,
    consensus: { medianApr, venues: cons.length, minApr: lo?.apr ?? null, maxApr: hi?.apr ?? null, minVenue: lo?.venue ?? null, maxVenue: hi?.venue ?? null },
    fundingGapApr: gap,
    venueSpreadApr: lo && hi ? hi.apr - lo.apr : null,
    alerts,
    risk,
  };
}

/** The monitor for every listed market (the busiest first by Hyperliquid's 24 h volume); alerts sorted high → warn → info. */
export function buildFundingMonitor(inp: MonitorInputs, limit = 120): { rows: MonitorRow[]; alerts: MonitorAlert[] } {
  const rows = [...inp.markets]
    .filter((m) => !m.isDelisted)
    .sort((a, b) => (b.dayNtlVlm ?? -1) - (a.dayNtlVlm ?? -1))
    .slice(0, limit)
    .map((m) => monitorRow(m, inp));
  const rank = { high: 0, warn: 1, info: 2 } as const;
  const alerts = rows.flatMap((r) => r.alerts).sort((a, b) => rank[a.severity] - rank[b.severity] || Math.abs(b.value ?? 0) - Math.abs(a.value ?? 0));
  return { rows, alerts };
}

/* ------------------------------------------------------------------------------------------------------------------------
 * Asset page
 * --------------------------------------------------------------------------------------------------------------------- */
export interface SolanaLeg {
  /** The tokenized asset or wrapped coin on Solana (CoinGecko's platforms.solana). */
  mint: string;
  symbol: string;
  name: string;
  issuer: string | null;
  onchain: CgOnchainToken | null;
  /** (Hyperliquid mark − Solana token price) ÷ Solana token price × 100; null when either is unknown. */
  perpVsSolanaPct: number | null;
}
export interface PerpsAssetView extends IntelEnvelope {
  version: "perps-asset-v1";
  coin: string;
  kind: "crypto" | "rwa" | "unknown";
  cgId: string | null;
  rwaId: string | null;
  coingecko: CgCoinDetail | null;
  rwa: CgRwaDetail | null;
  monitor: MonitorRow | null;
  solana: SolanaLeg[];
}

/* ------------------------------------------------------------------------------------------------------------------------
 * News, videos, posts
 * --------------------------------------------------------------------------------------------------------------------- */
export type NewsKind = "article" | "video" | "post" | "announcement" | "filing";
export type NewsSourceId = "coingecko" | "rss" | "youtube" | "telegram" | "bybit" | "okx" | "sec" | "x";
export interface NewsItem {
  id: string;
  kind: NewsKind;
  source: NewsSourceId;
  /** Who published it: the medium, channel or exchange. */
  publisher: string;
  /** The publisher's domain (for its favicon), when known. */
  domain: string | null;
  url: string;
  title: string;
  /** Only an image the provider itself gives (CoinGecko's `image`, YouTube's official thumbnail): never copied. */
  image: string | null;
  /** YouTube's official iframe embed (never rehosted). */
  video: { provider: "youtube"; id: string } | null;
  /** A short text the source itself publishes (a Telegram post, an exchange's announcement line), ≤ 280 characters. */
  text: string | null;
  author: string | null;
  publishedAt: number;
  /** bopzop's Hyperliquid coins this item is about. */
  assets: string[];
  /** How the assets were found: the provider's own tags, or bopzop's alias dictionary on the title. */
  match: "provider" | "alias" | "none";
}
export interface PerpsNewsView extends IntelEnvelope {
  version: "perps-news-v1";
  coin: string | null;
  kind: NewsKind | "all";
  items: NewsItem[];
  byDay: Array<{ day: string; count: number }>;
}
export const NEWS_METHODOLOGY =
  "perps-news-v1: headlines, publisher, time and a link to the original only (never the article). Sources: CoinGecko /news (Analyst plan; related_coin_ids → coins), publishers' public RSS, Bybit and OKX announcement APIs, SEC EDGAR 8-K filings (stocks), public Telegram channel previews (t.me/s), YouTube channel RSS (official iframe embed, never rehosted) and curated X posts (official oEmbed). Assets: the provider's own tags, else bopzop's alias dictionary on the title (news-assets-v1).";

/** news-assets-v1: words that are tickers but also common English words (only matched as $TICKER). */
const AMBIGUOUS = new Set(["AI", "ONE", "GAS", "NEAR", "LINK", "OP", "ME", "IO", "W", "S", "ZK", "TON", "SUN", "ENA", "ARK", "BLUR", "MOVE", "BIO", "ANIME", "SAGA", "MAGIC", "PEOPLE", "TRUMP", "MEW", "BOME", "PENGU", "STRK", "SKY", "BERA", "INIT", "HOME", "SPX", "TST", "XYZ", "NIL", "LAYER", "VINE", "USUAL", "DOOD", "PUMP", "KAITO", "IP", "YZY", "WLD", "PROVE", "TURBO", "PNUT", "GOAT", "ZORA", "MON", "MET", "LIT", "AIXBT", "STABLE", "HYPER", "FORM", "NEO", "FIL", "BANANA", "MAV", "REZ", "OM", "UMA"]);
export interface AssetAlias {
  coin: string;
  /** Matched case-sensitively as a whole word (tickers). */
  tickers: string[];
  /** Matched case-insensitively as whole words (names). */
  names: string[];
}
/** The alias dictionary for the listed markets: the coin's ticker and the name CoinGecko gives it. */
export function assetAliases(markets: ReadonlyArray<{ coin: string; symbol: string }>, names: Readonly<Record<string, string>>): AssetAlias[] {
  return markets.map((m) => {
    const ticker = (m.coin.includes(":") ? m.coin.split(":")[1]! : m.coin).replace(/^k(?=[A-Z])/, "");
    const tickers = ticker.length >= 3 && !AMBIGUOUS.has(ticker) ? [ticker, `$${ticker}`] : [`$${ticker}`];
    const nm = names[m.coin];
    const clean = nm ? nm.replace(/\s*\((?:[^)]*)\)\s*$/, "").replace(/,?\s+(Inc\.?|Corp\.?|Corporation|Holdings|plc|Ltd\.?|N\.V\.|Group)$/i, "").trim() : null;
    return { coin: m.coin, tickers, names: clean && clean.length >= 4 && !AMBIGUOUS.has(clean.toUpperCase()) ? [clean] : [] };
  });
}
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** The coins a headline names (whole words; tickers case-sensitive, names case-insensitive). Pure. */
export function tagAssets(text: string, aliases: readonly AssetAlias[], max = 4): string[] {
  const out: string[] = [];
  for (const a of aliases) {
    if (out.length >= max) break;
    const hit =
      a.tickers.some((t) => new RegExp(`(?:^|[^A-Za-z0-9$])${esc(t)}(?![A-Za-z0-9])`).test(text)) ||
      a.names.some((n) => new RegExp(`(?:^|[^A-Za-z0-9])${esc(n)}(?![A-Za-z0-9])`, "i").test(text));
    if (hit) out.push(a.coin);
  }
  return out;
}
/** A stable id for an item: its source and canonical URL. */
export function newsId(source: string, url: string): string {
  let h = 2166136261;
  const s = `${source}|${canonicalUrl(url)}`;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return `${source}-${(h >>> 0).toString(36)}`;
}
/** https only, no tracking parameters, no fragment; null when not a public https URL. */
export function canonicalUrl(url: string): string {
  try {
    const u = new URL(url);
    if (u.protocol !== "https:") return url;
    for (const k of [...u.searchParams.keys()]) if (/^(utm_|ref$|ref_|fbclid|gclid|mc_)/i.test(k)) u.searchParams.delete(k);
    u.hash = "";
    return u.toString();
  } catch {
    return url;
  }
}
export const safeHttps = (url: unknown): string | null => {
  if (typeof url !== "string") return null;
  try {
    const u = new URL(url.trim());
    return u.protocol === "https:" && !u.username && !u.password ? u.toString() : null;
  } catch {
    return null;
  }
};
export const domainOf = (url: string): string | null => {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return null;
  }
};
/** Same story from several publishers: one item kept (the earliest), duplicates by canonical URL or identical title dropped. */
export function dedupeNews(items: readonly NewsItem[]): NewsItem[] {
  const byUrl = new Set<string>();
  const byTitle = new Set<string>();
  const out: NewsItem[] = [];
  for (const it of [...items].sort((a, b) => b.publishedAt - a.publishedAt)) {
    const u = canonicalUrl(it.url);
    const t = it.title.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
    if (byUrl.has(u) || (t.length > 20 && byTitle.has(t))) continue;
    byUrl.add(u);
    byTitle.add(t);
    out.push(it);
  }
  return out;
}
/** Items per UTC day (newest first). */
export function newsByDay(items: readonly NewsItem[]): Array<{ day: string; count: number }> {
  const m = new Map<string, number>();
  for (const it of items) {
    const d = new Date(it.publishedAt).toISOString().slice(0, 10);
    m.set(d, (m.get(d) ?? 0) + 1);
  }
  return [...m.entries()].sort((a, b) => (a[0] < b[0] ? 1 : -1)).map(([day, count]) => ({ day, count }));
}
/** CoinGecko `GET /news` → items; `coinOfCg` maps CoinGecko coin ids to bopzop's coins (from CoinGecko's Hyperliquid tickers). */
export function parseCgNews(raw: unknown, coinOfCg: Readonly<Record<string, string>>, aliases: readonly AssetAlias[]): NewsItem[] {
  const list = Array.isArray(raw) ? raw : isObj(raw) && Array.isArray(raw.data) ? raw.data : [];
  return list.flatMap((r): NewsItem[] => {
    if (!isObj(r)) return [];
    const url = safeHttps(r.url);
    const title = str(r.title, 300);
    const at = toMs(r.posted_at);
    if (!url || !title || at === null) return [];
    const related = Array.isArray(r.related_coin_ids) ? r.related_coin_ids.flatMap((id) => (typeof id === "string" && coinOfCg[id] ? [coinOfCg[id]!] : [])) : [];
    const assets = related.length ? [...new Set(related)].slice(0, 4) : tagAssets(title, aliases);
    return [
      {
        id: newsId("coingecko", url),
        kind: "article",
        source: "coingecko",
        publisher: str(r.source_name, 80) ?? domainOf(url) ?? "CoinGecko",
        domain: domainOf(url),
        url,
        title,
        image: safeHttps(r.image),
        video: null,
        text: null,
        author: str(r.author, 80),
        publishedAt: at,
        assets,
        match: related.length ? "provider" : assets.length ? "alias" : "none",
      },
    ];
  });
}

/* ------------------------------------------------------------------------------------------------------------------------
 * Names (names-v1): a name, never a wallet, when any source knows one
 * --------------------------------------------------------------------------------------------------------------------- */
export type NameSource = "bopzop" | "hyperliquid" | "metastreams" | "ens";
/** Which source wins when several know the address (the spec's order: bopzop users first, then the trader's own HL name…). */
export const NAME_PRIORITY: readonly NameSource[] = ["bopzop", "hyperliquid", "metastreams", "ens"];
export const NAME_SOURCE_LABEL: Readonly<Record<NameSource, string>> = {
  bopzop: "bopzop",
  hyperliquid: "Hyperliquid name",
  metastreams: "Metastreams",
  ens: "ENS",
};
export interface TraderName {
  address: string;
  name: string;
  source: NameSource;
  /** The upstream label Metastreams reports (fomo, pump, gmgn, arkham…), when the source is Metastreams. */
  via: string | null;
  avatar: string | null;
  xHandle: string | null;
  observedAt: number;
}
export interface PerpsNamesView {
  version: "perps-names-v1";
  names: Record<string, TraderName | null>;
  sources: IntelSource[];
}
/** A name is shown only when it is plausible text (not an e-mail, not an address, 1–32 visible characters). */
export function cleanName(v: unknown): string | null {
  if (typeof v !== "string") return null;
  // eslint-disable-next-line no-control-regex
  const s = v.replace(/[\u0000-\u001f\u007f​-‏‪-‮]/g, "").trim();
  if (!s || s.length > 32) return null;
  if (/@[a-z0-9-]+\.[a-z]{2,}/i.test(s) || /^0x[0-9a-f]{6,}/i.test(s) || /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(s)) return null;
  return s;
}
export function pickName(candidates: ReadonlyArray<TraderName | null | undefined>): TraderName | null {
  const ok = candidates.filter((c): c is TraderName => !!c && cleanName(c.name) !== null);
  ok.sort((a, b) => NAME_PRIORITY.indexOf(a.source) - NAME_PRIORITY.indexOf(b.source));
  return ok[0] ?? null;
}

/* ------------------------------------------------------------------------------------------------------------------------
 * Holders / top traders of a market (public Hyperliquid positions of the tracked accounts)
 * --------------------------------------------------------------------------------------------------------------------- */
export interface MarketHolder {
  address: string;
  name: TraderName | null;
  side: "long" | "short";
  leverage: number | null;
  sizeCoin: number;
  valueUsd: number | null;
  entryPx: number | null;
  liquidationPx: number | null;
  unrealizedPnl: number | null;
  roePct: number | null;
  accountValue: number | null;
  /** The trader's PnL in the leaderboard window the tracked set comes from (Hyperliquid's figure). */
  leaderPnl: number | null;
}
export interface PerpsHoldersView {
  version: "perps-holders-v1";
  status: IntelStatus;
  reason: string | null;
  coin: string;
  observedAt: number | null;
  /** How many accounts were read (coverage: holders are among these only, never «all of Hyperliquid»). */
  tracked: number;
  read: number;
  holders: MarketHolder[];
  /** Estimated from these holders only: long vs short value and the liquidation prices of their positions. */
  summary: { longUsd: number; shortUsd: number; longs: number; shorts: number };
  methodology: string;
}
export const HOLDERS_METHODOLOGY =
  "perps-holders-v1: the public positions (Hyperliquid clearinghouseState) of the tracked accounts — the top of Hyperliquid's own 30-day leaderboard plus bopzop's users — read every few minutes. Coverage: only these accounts, never the whole market. Names by names-v1 (bopzop users, the trader's Hyperliquid name, Metastreams identities, ENS); an address without one is shown short.";

/** «3x Long» chip text. */
export const positionChip = (side: "long" | "short", leverage: number | null): string => `${leverage !== null ? `${Math.round(leverage)}x ` : ""}${side === "long" ? "Long" : "Short"}`;

/* ------------------------------------------------------------------------------------------------------------------------
 * Deposit from Solana (quotes only; the person signs in their own wallet)
 * --------------------------------------------------------------------------------------------------------------------- */
export interface DepositRoute {
  id: "mayan" | "cctp";
  label: string;
  from: { chain: "solana"; token: "USDC" | "SOL" };
  to: "hypercore";
  status: IntelStatus;
  reason: string | null;
  amountIn: number;
  /** USDC credited on Hyperliquid, as the route's own quote says. */
  expectedOut: number | null;
  minOut: number | null;
  feeUsd: number | null;
  etaSeconds: number | null;
  observedAt: number | null;
  reference: string;
}
export interface PerpsDepositView {
  version: "perps-deposit-v1";
  amount: number;
  token: "USDC" | "SOL";
  routes: DepositRoute[];
  /** bopzop's share of perps fees that funds $BOPZOP buybacks (the same 30 % rule as spot; shown, not a promise of price). */
  buyback: { shareOfFeePct: number; builderFeePct: number; note: string };
}

/* ------------------------------------------------------------------------------------------------------------------------
 * Trader profile extras (spot balances on Hyperliquid, leaderboard rank, name)
 * --------------------------------------------------------------------------------------------------------------------- */
export interface PerpsProfileView {
  version: "perps-profile-v1";
  status: IntelStatus;
  reason: string | null;
  user: string;
  name: TraderName | null;
  /** The account's place in Hyperliquid's own leaderboard for the window (its source: never a bopzop score). */
  rank: { window: "day" | "week" | "month" | "allTime"; rank: number | null; of: number | null; pnl: number | null; roi: number | null; vlm: number | null };
  /** Hyperliquid spot balances (spotClearinghouseState); valueUsd = total × the pair's mid (null when the pair has no price). */
  spot: { status: IntelStatus; balances: Array<{ coin: string; total: number; valueUsd: number | null }>; totalUsd: number | null };
  observedAt: number | null;
  methodology: string;
}
