import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  aprFromHourlyFraction,
  aprFromIntervalPct,
  assetAliases,
  basisPct,
  buildFundingMonitor,
  cgSymbolToHlCoin,
  cleanName,
  dedupeNews,
  newsByDay,
  parseCgDerivatives,
  parseCgHyperliquidTickers,
  parseCgNews,
  parseCgRwaDetail,
  parseCgRwaMarkets,
  parseCgSimplePrice,
  pickName,
  positionChip,
  tagAssets,
  type NewsItem,
} from "../src/intel.js";
import type { PerpMarket } from "../src/hyperliquid.js";

// Real CoinGecko answers (keyless public API, 8-dic-2026 ~19:50 UTC), trimmed.
const fx = (name: string): unknown => JSON.parse(readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8"));
const NOW = 1796760000_000;

const market = (coin: string, over: Partial<PerpMarket> = {}): PerpMarket => ({
  coin,
  symbol: coin.includes(":") ? coin.split(":")[1]! : coin,
  dex: coin.includes(":") ? coin.split(":")[0]! : "",
  assetId: 0,
  szDecimals: 5,
  maxLeverage: 40,
  onlyIsolated: false,
  isDelisted: false,
  category: coin.includes(":") ? "stock" : "crypto",
  solana: false,
  spotMint: null,
  markPx: null,
  midPx: null,
  oraclePx: null,
  prevDayPx: null,
  change24hPct: null,
  dayNtlVlm: null,
  openInterest: null,
  openInterestUsd: null,
  funding: null,
  fundingAprPct: null,
  premium: null,
  impactBid: null,
  impactAsk: null,
  ...over,
});

describe("CoinGecko parsers", () => {
  it("reads /derivatives perpetual tickers with funding in % per interval", () => {
    const t = parseCgDerivatives(fx("cg-derivatives.json"));
    expect(t.length).toBe(14);
    const bin = t.find((x) => x.exchangeId === "binance_futures" && x.indexId === "BTC")!;
    expect(bin).toMatchObject({ coinId: "bitcoin", contractType: "perpetual", price: 47622.01, fundingRatePct: 0.002092 });
    expect(bin.lastTradedAt).toBe(1796759449_000);
  });
  it("maps CoinGecko's Hyperliquid symbols to bopzop's coins (main dex and HIP-3)", () => {
    expect(cgSymbolToHlCoin("BTC-USD")).toBe("BTC");
    expect(cgSymbolToHlCoin("XYZ:NVDA-USD")).toBe("xyz:NVDA");
    expect(cgSymbolToHlCoin("not a symbol")).toBeNull();
    const links = parseCgHyperliquidTickers(fx("cg-hl.json"));
    expect(links.find((l) => l.coin === "BTC")).toMatchObject({ coinId: "bitcoin", rwaId: null });
    expect(links.find((l) => l.coin === "xyz:NVDA")?.rwaId).toBe("nvidia");
    expect(links.find((l) => l.coin === "PAXG")?.rwaId).toBe("gold");
  });
  it("reads simple/price and rwas/markets", () => {
    const sp = parseCgSimplePrice(fx("cg-simple.json"));
    expect(sp.bitcoin).toMatchObject({ usd: 47608, updatedAt: 1796760001_000 });
    const r = parseCgRwaMarkets(fx("cg-rwas.json"));
    expect(r[0]).toMatchObject({ id: "nvidia", symbol: "NVDA", assetType: "stock", priceUsd: 130.48 });
  });
  it("reads an RWA detail with its Solana token", () => {
    const d = parseCgRwaDetail({
      id: "nvidia",
      symbol: "nvda",
      name: "Nvidia",
      asset_type: "stock",
      image: { small: "https://x/s.png" },
      tokens: [{ id: "nvidia-xstock", symbol: "nvdax", name: "NVIDIA xStock", platforms: { solana: "Xsc9qvGR1efVDFGLrVsmkzv3qi45LTBjeUKSPmx9qEh", ethereum: "0x1" }, issuer_details: { id: "backed", name: "Backed" } }],
      tokenized_market_data: { current_price: 130.5 },
      perps_market_data: { volume_24h: 1e9, open_interest_24h: 2e8 },
    })!;
    expect(d.tokens[0]).toMatchObject({ symbol: "NVDAX", issuer: "Backed", solanaMint: "Xsc9qvGR1efVDFGLrVsmkzv3qi45LTBjeUKSPmx9qEh" });
    expect(d.perpsOpenInterestUsd).toBe(2e8);
    expect(d.image).toBe("https://x/s.png");
  });
});

describe("funding & basis arithmetic", () => {
  it("annualises per-interval and hourly rates (simple)", () => {
    expect(aprFromIntervalPct(0.01, 8)).toBeCloseTo(10.95, 2);
    expect(aprFromIntervalPct(0.01, null)).toBeNull();
    expect(aprFromHourlyFraction(0.0000125)).toBeCloseTo(10.95, 2);
    expect(basisPct(101, 100)).toBeCloseTo(1, 9);
    expect(basisPct(101, null)).toBeNull();
  });
  it("builds a row: consensus of fresh venues, gap, alerts, never a number from nothing", () => {
    const links = parseCgHyperliquidTickers(fx("cg-hl.json"));
    const tickers = parseCgDerivatives(fx("cg-derivatives.json"));
    const spots = parseCgSimplePrice(fx("cg-simple.json"));
    const btc = market("BTC", { markPx: 47671, oraclePx: 47698, funding: 0.0001, dayNtlVlm: 1e9 });
    const { rows, alerts } = buildFundingMonitor({ markets: [btc, market("NOPE")], hlObservedAt: NOW, links, tickers, spots, rwas: {}, now: NOW });
    const r = rows.find((x) => x.coin === "BTC")!;
    expect(r.cgId).toBe("bitcoin");
    expect(r.spot.price).toBe(47608);
    expect(r.hyperliquid.fundingApr).toBeCloseTo(87.6, 1);
    expect(r.consensus.venues).toBeGreaterThanOrEqual(2);
    expect(r.venues.every((v) => v.exchangeId !== "hyperliquid")).toBe(true);
    expect(new Set(r.venues.map((v) => v.exchangeId)).size).toBe(r.venues.length);
    expect(r.fundingGapApr).not.toBeNull();
    expect(alerts.some((a) => a.kind === "FUNDING_GAP" && a.coin === "BTC")).toBe(true);
    expect(r.hyperliquid.carryPerDayPer1kLong).toBeCloseTo(2.4, 6);
    const none = rows.find((x) => x.coin === "NOPE")!;
    expect(none).toMatchObject({ cgId: null, fundingGapApr: null, risk: null });
    expect(none.spot.price).toBeNull();
  });
  it("does not compare mark and spot observed too far apart", () => {
    const spots = parseCgSimplePrice(fx("cg-simple.json"));
    const links = parseCgHyperliquidTickers(fx("cg-hl.json"));
    const { rows } = buildFundingMonitor({ markets: [market("BTC", { markPx: 50000 })], hlObservedAt: NOW + 3_600_000, links, tickers: [], spots, rwas: {}, now: NOW });
    expect(rows[0]!.hyperliquid.basisVsSpotPct).toBeNull();
    expect(rows[0]!.alerts.map((a) => a.kind)).toEqual(["SPOT_STALE"]);
  });
  it("a mark 20 % or more from the spot is a different instrument: not compared, an info note instead", () => {
    const spots = parseCgSimplePrice(fx("cg-simple.json"));
    const links = parseCgHyperliquidTickers(fx("cg-hl.json"));
    const { rows } = buildFundingMonitor({ markets: [market("BTC", { markPx: 95000 })], hlObservedAt: NOW, links, tickers: parseCgDerivatives(fx("cg-derivatives.json")), spots, rwas: {}, now: NOW });
    expect(rows[0]!.hyperliquid.basisVsSpotPct).toBeNull();
    expect(rows[0]!.venues.every((v) => v.basisVsSpotPct === null)).toBe(true);
    expect(rows[0]!.alerts.map((a) => a.kind)).toEqual(["SPOT_MISMATCH"]);
    expect(rows[0]!.risk).toBeNull();
  });
  it("uses the RWA tokenized price as the spot of a stock perp", () => {
    const links = parseCgHyperliquidTickers(fx("cg-hl.json"));
    const rwas = Object.fromEntries(parseCgRwaMarkets(fx("cg-rwas.json")).map((r) => [r.id, r]));
    const nvdaAt = rwas.nvidia!.updatedAt!;
    const { rows } = buildFundingMonitor({ markets: [market("xyz:NVDA", { markPx: 131.79 })], hlObservedAt: nvdaAt, links, tickers: [], spots: {}, rwas, now: nvdaAt });
    expect(rows[0]).toMatchObject({ rwaId: "nvidia", name: "Nvidia", spot: { price: 130.48, source: "coingecko:rwa" } });
    expect(rows[0]!.hyperliquid.basisVsSpotPct).toBeCloseTo(1.004, 2);
    expect(rows[0]!.risk).toBe("high");
  });
});

describe("news", () => {
  const aliases = assetAliases(
    [
      { coin: "BTC", symbol: "BTC" },
      { coin: "LINK", symbol: "LINK" },
      { coin: "xyz:NVDA", symbol: "NVDA" },
      { coin: "SOL", symbol: "SOL" },
    ],
    { BTC: "Bitcoin", "xyz:NVDA": "NVIDIA Corporation", SOL: "Solana" },
  );
  it("tags by ticker (case-sensitive) and name (case-insensitive), never ambiguous words", () => {
    expect(tagAssets("Bitcoin tops $50K as ETF flows return", aliases)).toEqual(["BTC"]);
    expect(tagAssets("Nvidia earnings beat; NVDA up 4%", aliases)).toEqual(["xyz:NVDA"]);
    expect(tagAssets("A link to the solar report", aliases)).toEqual([]);
    expect(tagAssets("$LINK and SOL rally", aliases)).toEqual(["LINK", "SOL"]);
    expect(tagAssets("SOLANA", aliases)).toEqual(["SOL"]);
    expect(tagAssets("CONSOLE", aliases)).toEqual([]);
  });
  it("reads CoinGecko /news with its related coins, https only", () => {
    const items = parseCgNews(
      [
        { title: "BTC breaks out", url: "https://www.coindesk.com/a?utm_source=x", image: "https://img/x.jpg", author: "A", posted_at: "2026-12-08T19:00:00Z", type: "news", source_name: "CoinDesk", related_coin_ids: ["bitcoin"] },
        { title: "No url", url: "javascript:alert(1)", posted_at: "2026-12-08T19:00:00Z" },
        { title: "Solana upgrade ships", url: "https://decrypt.co/b", posted_at: "2026-12-08T18:00:00Z", related_coin_ids: [] },
      ],
      { bitcoin: "BTC" },
      aliases,
    );
    expect(items.length).toBe(2);
    expect(items[0]).toMatchObject({ source: "coingecko", publisher: "CoinDesk", domain: "coindesk.com", assets: ["BTC"], match: "provider", image: "https://img/x.jpg" });
    expect(items[1]).toMatchObject({ assets: ["SOL"], match: "alias", image: null });
  });
  it("dedupes by canonical URL and title, and counts by day", () => {
    const base: NewsItem = { id: "a", kind: "article", source: "rss", publisher: "X", domain: null, url: "https://a.com/1?utm_source=t", title: "Same headline about bitcoin today", image: null, video: null, text: null, author: null, publishedAt: Date.UTC(2026, 11, 8, 10), assets: [], match: "none" };
    const out = dedupeNews([base, { ...base, id: "b", url: "https://a.com/1" }, { ...base, id: "c", url: "https://b.com/2" }, { ...base, id: "d", url: "https://c.com/3", title: "Other", publishedAt: Date.UTC(2026, 11, 7, 10) }]);
    expect(out.map((x) => x.id)).toEqual(["a", "d"]);
    expect(newsByDay(out)).toEqual([
      { day: "2026-12-08", count: 1 },
      { day: "2026-12-07", count: 1 },
    ]);
  });
});

describe("names", () => {
  it("keeps plausible names only and picks by priority", () => {
    expect(cleanName("  Whale🐳 ")).toBe("Whale🐳");
    expect(cleanName("me@mail.com")).toBeNull();
    expect(cleanName("0x1c49aa00cc3f")).toBeNull();
    expect(cleanName("x".repeat(40))).toBeNull();
    const a = "0x1";
    const pick = pickName([
      { address: a, name: "ens.eth", source: "ens", via: null, avatar: null, xHandle: null, observedAt: 1 },
      { address: a, name: "HLName", source: "hyperliquid", via: null, avatar: null, xHandle: null, observedAt: 1 },
      null,
    ]);
    expect(pick?.name).toBe("HLName");
    expect(positionChip("short", 3)).toBe("3x Short");
    expect(positionChip("long", null)).toBe("Long");
  });
});
