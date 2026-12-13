/**
 * Hyperliquid's public info API (keyless): every perp market of the main dex and of the HIP-3 dex «xyz» (stocks, indices,
 * commodities), with mark, oracle, hourly funding, open interest and 24 h volume. https://hyperliquid.gitbook.io/hyperliquid-docs
 */
export type PerpCategory = "crypto" | "meme" | "stock" | "index" | "commodity" | "fx";
export interface PerpMarket {
  coin: string;
  symbol: string;
  dex: string;
  assetId: number;
  szDecimals: number;
  maxLeverage: number;
  onlyIsolated: boolean;
  isDelisted: boolean;
  category: PerpCategory;
  solana: boolean;
  spotMint: string | null;
  markPx: number | null;
  midPx: number | null;
  oraclePx: number | null;
  prevDayPx: number | null;
  change24hPct: number | null;
  dayNtlVlm: number | null;
  openInterest: number | null;
  openInterestUsd: number | null;
  /** Hourly funding rate (a fraction). */
  funding: number | null;
  fundingAprPct: number | null;
  premium: number | null;
  impactBid: number | null;
  impactAsk: number | null;
}
export const HL_INFO = "https://api.hyperliquid.xyz/info";
const n = (v: unknown): number | null => {
  const x = typeof v === "string" && v.trim() !== "" ? Number(v) : typeof v === "number" ? v : NaN;
  return Number.isFinite(x) ? x : null;
};
const INDEX = new Set(["SP500", "XYZ100", "NDX", "SPX", "DJI", "VIX", "DXY", "JP225", "KR200", "US500"]);
const COMMODITY = new Set(["GOLD", "SILVER", "CL", "BRENTOIL", "NATGAS", "COPPER", "PLATINUM", "URANIUM", "PALLADIUM", "XAU", "XAG", "WTI"]);
const FX = new Set(["EUR", "JPY", "GBP", "CHF", "AUD", "CAD", "MXN", "KRW"]);
export function categoryOf(coin: string): PerpCategory {
  if (!coin.includes(":")) return /^k[A-Z]/.test(coin) ? "meme" : "crypto";
  const s = coin.split(":")[1]!.toUpperCase();
  if (INDEX.has(s)) return "index";
  if (COMMODITY.has(s)) return "commodity";
  if (FX.has(s)) return "fx";
  return "stock";
}
/** metaAndAssetCtxs → markets. HIP-3 asset ids: 100000 + dexIndex × 10000 + index (Hyperliquid docs «Asset IDs»). */
export function parseMetaAndAssetCtxs(raw: unknown, dexIndex: number, dex = ""): PerpMarket[] {
  if (!Array.isArray(raw) || raw.length < 2) return [];
  const universe = (raw[0] as { universe?: unknown })?.universe;
  const ctxs = raw[1];
  if (!Array.isArray(universe) || !Array.isArray(ctxs)) return [];
  return universe.flatMap((u: Record<string, unknown>, i: number): PerpMarket[] => {
    const c = (ctxs[i] ?? {}) as Record<string, unknown>;
    if (typeof u?.name !== "string") return [];
    const coin = u.name;
    const mark = n(c.markPx);
    const prev = n(c.prevDayPx);
    const oi = n(c.openInterest);
    const funding = n(c.funding);
    return [
      {
        coin,
        symbol: coin.includes(":") ? coin.split(":")[1]! : coin,
        dex,
        assetId: dexIndex === 0 ? i : 100000 + dexIndex * 10000 + i,
        szDecimals: n(u.szDecimals) ?? 0,
        maxLeverage: n(u.maxLeverage) ?? 1,
        onlyIsolated: u.onlyIsolated === true,
        isDelisted: u.isDelisted === true,
        category: categoryOf(coin),
        solana: false,
        spotMint: null,
        markPx: mark,
        midPx: n(c.midPx),
        oraclePx: n(c.oraclePx),
        prevDayPx: prev,
        change24hPct: mark !== null && prev ? ((mark - prev) / prev) * 100 : null,
        dayNtlVlm: n(c.dayNtlVlm),
        openInterest: oi,
        openInterestUsd: oi !== null && mark !== null ? oi * mark : null,
        funding,
        fundingAprPct: funding !== null ? funding * 24 * 365 * 100 : null,
        premium: n(c.premium),
        impactBid: Array.isArray(c.impactPxs) ? n(c.impactPxs[0]) : null,
        impactAsk: Array.isArray(c.impactPxs) ? n(c.impactPxs[1]) : null,
      },
    ];
  });
}
async function info(body: unknown): Promise<unknown> {
  const r = await fetch(HL_INFO, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(10_000) });
  if (!r.ok) throw new Error(`Hyperliquid answered ${r.status}`);
  return r.json();
}
/** Every listed market of the main dex and the «xyz» HIP-3 dex. */
export async function readMarkets(): Promise<PerpMarket[]> {
  const dexs = (await info({ type: "perpDexs" })) as Array<{ name?: string } | null>;
  const xyz = Array.isArray(dexs) ? dexs.findIndex((d) => d?.name === "xyz") : -1;
  const [main, x] = await Promise.all([info({ type: "metaAndAssetCtxs" }), xyz > 0 ? info({ type: "metaAndAssetCtxs", dex: "xyz" }) : Promise.resolve(null)]);
  return [...parseMetaAndAssetCtxs(main, 0), ...(x ? parseMetaAndAssetCtxs(x, xyz, "xyz") : [])].filter((m) => !m.isDelisted);
}
