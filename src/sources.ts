import { createPublicClient, http, type Address } from "viem";
import { mainnet } from "viem/chains";
import {
  canonicalUrl,
  cleanName,
  domainOf,
  newsId,
  parseCgCoin,
  parseCgDerivatives,
  parseCgHyperliquidTickers,
  parseCgOnchainToken,
  parseCgRwaDetail,
  parseCgRwaMarkets,
  parseCgSimplePrice,
  safeHttps,
  type CgAccess,
  type NewsItem,
  type TraderName,
} from "./intel.js";
import { Http, SourceError } from "./http.js";

/**
 * The readers behind the perps intelligence (built from 1-dic-2026 for the CoinGecko API × Superteam Solana hackathon). Every
 * request goes through `Http` (timeout, 2 MB cap, no redirects, per-source pace, 429 cooldown).
 *
 * CoinGecko: the Analyst key (COINGECKO_API_KEY, header x-cg-pro-api-key on pro-api.coingecko.com). Without
 * it — or while CoinGecko refuses it (401/403: the reader stops using it for 15 minutes) — the keyless public API answers the
 * endpoints it serves (derivatives, simple price, coins, RWA markets) at its own low rate, and `/news` (Analyst only) is
 * NOT_CONFIGURED. The key is never logged, returned or put in a URL.
 *
 * News (Adam's decisions of 8-dic-2026): headline + publisher + time + link to the original only, never the article; videos
 * only through YouTube's official iframe; public Telegram channel previews (t.me/s); X posts only by official oEmbed of URLs an
 * editor lists. CoinDesk (refuses automated readers, 403) and CryptoSlate (non-commercial terms) are not read.
 */
export const PERPS_INTEL_SOURCES_VERSION = "perps-intel-sources-v1" as const;
export const CG_PRO_ORIGIN = "https://pro-api.coingecko.com/api/v3";
export const CG_PUBLIC_ORIGIN = "https://api.coingecko.com/api/v3";
/** GeckoTerminal's free public API (CoinGecko's on-chain product): ~30 calls a minute, no key. */
export const GT_PUBLIC_ORIGIN = "https://api.geckoterminal.com/api/v2";
const UA = "bopzop-news/1.0 (+https://bopzop.trade)";

const transportFactory = (fetchImpl: typeof fetch | undefined, _now: () => number) => (provider: string, perMinute: number) => new Http(provider, perMinute, fetchImpl);

/* ------------------------------------------------------------------------------------------------------------------------
 * CoinGecko
 * --------------------------------------------------------------------------------------------------------------------- */
export interface CoinGeckoHackOptions {
  apiKey: string | null;
  fetchImpl?: typeof fetch;
  now?: () => number;
}
export class CoinGeckoHackClient {
  private readonly pro: Http;
  private readonly pub: Http;
  private readonly gt: Http;
  private readonly key: string | null;
  private readonly now: () => number;
  private keyRefusedUntil = 0;
  constructor(opts: CoinGeckoHackOptions) {
    this.now = opts.now ?? Date.now;
    const make = transportFactory(opts.fetchImpl, this.now);
    // Analyst: 500 calls a minute (CoinGecko pricing, 8-dic-2026); bopzop keeps far below. Keyless: ~5–15 a minute.
    this.pro = make("coingecko-hackathon", 120);
    this.pub = make("coingecko-public", 12);
    this.gt = make("geckoterminal-public", 20);
    this.key = opts.apiKey && opts.apiKey.trim() ? opts.apiKey.trim() : null;
  }
  /** Which access the next read uses (the key when present and not refused in the last 15 minutes). */
  access(): CgAccess {
    return this.key && this.now() >= this.keyRefusedUntil ? "analyst" : "public";
  }
  /** Why the key is not used, or null. Never the key. */
  keyProblem(): string | null {
    if (!this.key) return "COINGECKO_API_KEY is not set: the keyless public API answers (no news).";
    if (this.now() < this.keyRefusedUntil) return "CoinGecko refused the hackathon key (401/403): the keyless public API answers until it is fixed.";
    return null;
  }
  private async get(path: string, query: Record<string, string | number | boolean | undefined>, opts: { analystOnly?: boolean } = {}): Promise<{ value: unknown; access: CgAccess }> {
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(query)) if (v !== undefined) qs.set(k, String(v));
    const q = qs.toString() ? `?${qs.toString()}` : "";
    if (this.access() === "analyst") {
      try {
        return { value: await this.pro.json(`${CG_PRO_ORIGIN}${path}${q}`, { headers: { accept: "application/json", "x-cg-pro-api-key": this.key! } }), access: "analyst" };
      } catch (e) {
        if (e instanceof SourceError && (e.status === 401 || e.status === 403)) this.keyRefusedUntil = this.now() + 15 * 60_000;
        else throw e;
      }
    }
    if (opts.analystOnly) throw new SourceError("ACCESS_UNAVAILABLE", 0, { local: true, retryable: false, detail: "COINGECKO_ANALYST_ONLY" });
    return { value: await this.pub.json(`${CG_PUBLIC_ORIGIN}${path}${q}`, { headers: { accept: "application/json" } }), access: "public" };
  }
  async derivatives() {
    const r = await this.get("/derivatives", {});
    return { tickers: parseCgDerivatives(r.value), access: r.access };
  }
  async hyperliquidTickers() {
    const r = await this.get("/derivatives/exchanges/hyperliquid", { include_tickers: "unexpired" });
    return { links: parseCgHyperliquidTickers(r.value), access: r.access };
  }
  /** `/coins/markets` for names and images of the listed coins (one call for up to 250 ids). */
  async coinsMarkets(ids: readonly string[]) {
    const r = await this.get("/coins/markets", { vs_currency: "usd", ids: ids.slice(0, 250).join(","), per_page: 250, page: 1, sparkline: false });
    const out: Record<string, { name: string; image: string | null; symbol: string }> = {};
    if (Array.isArray(r.value))
      for (const c of r.value as Array<Record<string, unknown>>)
        if (typeof c?.id === "string" && typeof c.name === "string") out[c.id] = { name: c.name.slice(0, 120), image: safeHttps(c.image), symbol: typeof c.symbol === "string" ? c.symbol.toUpperCase().slice(0, 20) : c.id };
    return { coins: out, access: r.access };
  }
  async simplePrice(ids: readonly string[]) {
    const r = await this.get("/simple/price", { ids: ids.slice(0, 250).join(","), vs_currencies: "usd", include_24hr_change: true, include_last_updated_at: true, include_market_cap: true, include_24hr_vol: true });
    return { spots: parseCgSimplePrice(r.value), access: r.access };
  }
  async rwaMarkets(ids: readonly string[]) {
    const r = await this.get("/rwas/markets", { ids: ids.slice(0, 250).join(","), per_page: 250, sparkline: true, price_change_percentage: "24h,7d" });
    return { rwas: parseCgRwaMarkets(r.value), access: r.access };
  }
  async rwa(id: string) {
    const r = await this.get(`/rwas/${encodeURIComponent(id)}`, { tokens: true, tokenized_market_data: true, perps_market_data: true, sparkline: true });
    return { rwa: parseCgRwaDetail(r.value), access: r.access };
  }
  async coin(id: string) {
    const r = await this.get(`/coins/${encodeURIComponent(id)}`, { localization: false, tickers: false, community_data: false, developer_data: false, sparkline: false });
    return { coin: parseCgCoin(r.value), access: r.access };
  }
  /** On-chain (GeckoTerminal) token on a network, with its top pools. */
  async onchainToken(network: string, address: string) {
    const path = `/networks/${encodeURIComponent(network)}/tokens/${encodeURIComponent(address)}?include=top_pools`;
    if (this.access() === "analyst") {
      const r = await this.get(`/onchain${path.split("?")[0]}`, { include: "top_pools" });
      return { token: parseCgOnchainToken(r.value, network), access: r.access };
    }
    // Keyless: CoinGecko's /onchain is paid-only; its free GeckoTerminal API serves the same answer (same JSON:API shape).
    const value = await this.gt.json(`${GT_PUBLIC_ORIGIN}${path}`, { headers: { accept: "application/json" } });
    return { token: parseCgOnchainToken(value, network), access: "public" as const };
  }
  /** `/news` (Analyst plan only): raw items, parsed by the caller with its coin map. */
  async news(coinId: string | null, page = 1) {
    const r = await this.get("/news", { ...(coinId ? { coin_id: coinId } : {}), per_page: 20, page, language: "en", type: "news" }, { analystOnly: true });
    return { raw: r.value, access: r.access };
  }
}

/* ------------------------------------------------------------------------------------------------------------------------
 * Free sources: catalogue
 * --------------------------------------------------------------------------------------------------------------------- */
export const PUBLISHER_RSS: ReadonlyArray<{ id: string; publisher: string; url: string }> = [
  { id: "decrypt", publisher: "Decrypt", url: "https://decrypt.co/feed" },
  { id: "cointelegraph", publisher: "Cointelegraph", url: "https://cointelegraph.com/rss" },
  { id: "theblock", publisher: "The Block", url: "https://www.theblock.co/rss.xml" },
  { id: "blockworks", publisher: "Blockworks", url: "https://blockworks.com/feed" },
  { id: "bitcoinmagazine", publisher: "Bitcoin Magazine", url: "https://bitcoinmagazine.com/feed" },
];
/** Official YouTube channels (ids checked against their RSS on 8-dic-2026). */
export const YOUTUBE_CHANNELS: ReadonlyArray<{ id: string; name: string; focus: "markets" | "crypto" }> = [
  { id: "UCIALMKvObZNtJ6AmdCLP7Lg", name: "Bloomberg Television", focus: "markets" },
  { id: "UCvJJ_dzjViJCoLf5uKUTwoA", name: "CNBC", focus: "markets" },
  { id: "UCrp_UI8XtuYfpiqluWLD7Lw", name: "CNBC Television", focus: "markets" },
  { id: "UCEAZeUIeJs0IjQiqTCdVSIg", name: "Yahoo Finance", focus: "markets" },
  { id: "UCqoSrYgusd8ZddtMoWhjHYA", name: "Schwab Network", focus: "markets" },
  { id: "UC7TghOL755nBk7HelHoi9LQ", name: "CoinDesk", focus: "crypto" },
  { id: "UCRqBu-grVX1p97WaX4d-OuQ", name: "Cointelegraph", focus: "crypto" },
  { id: "UCAl9Ld79qaZxp9JzEOwd3aA", name: "Bankless", focus: "crypto" },
  { id: "UCL0J4MLEdLP0-UyLu0hCktg", name: "The Defiant", focus: "crypto" },
];
/** Public Telegram channels read through their public preview (Adam's decision of 8-dic-2026). */
export const TELEGRAM_CHANNELS: ReadonlyArray<{ handle: string; name: string }> = [
  { handle: "hyperliquid_announcements", name: "Hyperliquid Announcements" },
  { handle: "the_block_crypto", name: "The Block" },
  { handle: "cointelegraph", name: "Cointelegraph" },
  { handle: "WatcherGuru", name: "Watcher.Guru" },
];

/* ------------------------------------------------------------------------------------------------------------------------
 * Parsers (pure)
 * --------------------------------------------------------------------------------------------------------------------- */
const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", "#39": "'", hellip: "…", mdash: "—", ndash: "–", rsquo: "’", lsquo: "‘", rdquo: "”", ldquo: "“" };
export function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z0-9]+);/gi, (m, e: string) => {
    if (e[0] === "#") {
      const code = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code < 0x110000 ? String.fromCodePoint(code) : m;
    }
    return ENTITIES[e.toLowerCase()] ?? m;
  });
}
const stripCdata = (s: string) => s.replace(/^\s*<!\[CDATA\[([\s\S]*?)\]\]>\s*$/, "$1");
/** Plain text of an XML/HTML fragment: tags dropped, entities decoded, whitespace collapsed. */
export const plainText = (s: string): string => decodeEntities(stripCdata(s).replace(/<br\s*\/?>/gi, " ").replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim();
const tag = (block: string, name: string): string | null => {
  const m = new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`, "i").exec(block);
  return m ? plainText(m[1]!) : null;
};
const attr = (block: string, name: string, a: string): string | null => {
  const m = new RegExp(`<${name}\\s[^>]*${a}="([^"]+)"`, "i").exec(block);
  return m ? decodeEntities(m[1]!) : null;
};

/** RSS 2.0 → headline items (title, link, time; never the description's article text). */
export function parseRss(xml: string, publisher: string, max = 30): NewsItem[] {
  const out: NewsItem[] = [];
  for (const m of xml.matchAll(/<item[\s>][\s\S]*?<\/item>/gi)) {
    if (out.length >= max) break;
    const b = m[0];
    const title = tag(b, "title");
    const url = safeHttps(tag(b, "link") ?? "");
    const at = Date.parse(tag(b, "pubDate") ?? tag(b, "dc:date") ?? "");
    if (!title || !url || !Number.isFinite(at)) continue;
    out.push({ id: newsId("rss", url), kind: "article", source: "rss", publisher, domain: domainOf(url), url: canonicalUrl(url), title: title.slice(0, 300), image: null, video: null, text: null, author: tag(b, "dc:creator")?.slice(0, 80) ?? null, publishedAt: at, assets: [], match: "none" });
  }
  return out;
}
/** A YouTube channel's Atom feed → video items (official thumbnail and iframe id). */
export function parseYoutubeFeed(xml: string, max = 15): NewsItem[] {
  const out: NewsItem[] = [];
  for (const m of xml.matchAll(/<entry>[\s\S]*?<\/entry>/gi)) {
    if (out.length >= max) break;
    const b = m[0];
    const vid = tag(b, "yt:videoId");
    const title = tag(b, "title");
    const at = Date.parse(tag(b, "published") ?? "");
    if (!vid || !/^[A-Za-z0-9_-]{11}$/.test(vid) || !title || !Number.isFinite(at)) continue;
    const author = /<author>[\s\S]*?<name>([\s\S]*?)<\/name>/i.exec(b)?.[1];
    const link = attr(b, "link", "href") ?? `https://www.youtube.com/watch?v=${vid}`;
    const isShort = /\/shorts\//.test(link);
    out.push({
      id: newsId("youtube", vid),
      kind: "video",
      source: "youtube",
      publisher: author ? plainText(author) : "YouTube",
      domain: "youtube.com",
      url: isShort ? `https://www.youtube.com/shorts/${vid}` : `https://www.youtube.com/watch?v=${vid}`,
      title: title.slice(0, 300),
      image: `https://i.ytimg.com/vi/${vid}/hqdefault.jpg`,
      video: { provider: "youtube", id: vid },
      // A Short is vertical: the Watch feed shows those first.
      text: isShort ? "short" : null,
      author: null,
      publishedAt: at,
      assets: [],
      match: "none",
    });
  }
  return out;
}
/** A public Telegram channel preview (t.me/s/<handle>) → posts (text ≤ 280, link to the post). */
export function parseTelegramPreview(html: string, handle: string, name: string, max = 20): NewsItem[] {
  const out: NewsItem[] = [];
  const parts = html.split(/<div class="tgme_widget_message_wrap/).slice(1);
  for (const p of parts.reverse()) {
    if (out.length >= max) break;
    const post = /data-post="([A-Za-z0-9_]+\/\d+)"/.exec(p)?.[1];
    const textHtml = /<div class="tgme_widget_message_text[^"]*"[^>]*>([\s\S]*?)<\/div>/.exec(p)?.[1];
    const at = Date.parse(/<time datetime="([^"]+)"/.exec(p)?.[1] ?? "");
    if (!post || !textHtml || !Number.isFinite(at)) continue;
    const text = plainText(textHtml);
    if (!text) continue;
    const url = `https://t.me/${post}`;
    const first = text.split(/(?<=[.!?])\s/)[0] ?? text;
    out.push({ id: newsId("telegram", url), kind: "post", source: "telegram", publisher: name, domain: "t.me", url, title: (first.length > 160 ? `${first.slice(0, 157)}…` : first), image: null, video: null, text: text.length > 280 ? `${text.slice(0, 277)}…` : text, author: `@${handle}`, publishedAt: at, assets: [], match: "none" });
  }
  return out;
}
/** Bybit `GET /v5/announcements/index` → announcements. */
export function parseBybitAnnouncements(raw: unknown): NewsItem[] {
  const list = (raw as { result?: { list?: unknown } } | null)?.result?.list;
  if (!Array.isArray(list)) return [];
  return list.flatMap((r: Record<string, unknown>): NewsItem[] => {
    const url = safeHttps(r?.url);
    const title = typeof r?.title === "string" ? r.title.trim().slice(0, 300) : null;
    const at = typeof r?.publishTime === "number" ? r.publishTime : null;
    if (!url || !title || !at) return [];
    const type = (r.type as { title?: unknown } | undefined)?.title;
    return [{ id: newsId("bybit", url), kind: "announcement", source: "bybit", publisher: "Bybit", domain: "bybit.com", url, title, image: null, video: null, text: typeof type === "string" ? type.slice(0, 80) : null, author: null, publishedAt: at, assets: [], match: "none" }];
  });
}
/** OKX `GET /api/v5/support/announcements` → announcements. */
export function parseOkxAnnouncements(raw: unknown): NewsItem[] {
  const data = (raw as { data?: unknown } | null)?.data;
  if (!Array.isArray(data)) return [];
  return data.flatMap((d: { details?: unknown }) =>
    (Array.isArray(d?.details) ? d.details : []).flatMap((r: Record<string, unknown>): NewsItem[] => {
      const url = safeHttps(r?.url);
      const title = typeof r?.title === "string" ? r.title.trim().slice(0, 300) : null;
      const at = Number(r?.pTime);
      if (!url || !title || !Number.isFinite(at) || at <= 0) return [];
      return [{ id: newsId("okx", url), kind: "announcement", source: "okx", publisher: "OKX", domain: "okx.com", url, title, image: null, video: null, text: typeof r.annType === "string" ? r.annType.replace(/^announcements-/, "").replace(/-/g, " ").slice(0, 80) : null, author: null, publishedAt: at, assets: [], match: "none" }];
    }),
  );
}
/** SEC 8-K item codes → plain words (Form 8-K instructions). */
export const SEC_8K_ITEMS: Readonly<Record<string, string>> = {
  "1.01": "Material agreement",
  "1.02": "Agreement terminated",
  "2.01": "Acquisition or disposition",
  "2.02": "Results of operations",
  "2.03": "New financial obligation",
  "2.05": "Exit or restructuring costs",
  "3.01": "Listing notice",
  "5.02": "Officers or directors change",
  "5.03": "Bylaws amendment",
  "5.07": "Shareholder vote",
  "7.01": "Regulation FD disclosure",
  "8.01": "Other events",
  "9.01": "Financial statements and exhibits",
};
/** data.sec.gov submissions JSON → the company's recent 8-K filings (link to the filing on sec.gov). */
export function parseSecSubmissions(raw: unknown, coin: string, max = 10): NewsItem[] {
  const d = raw as { cik?: unknown; name?: unknown; filings?: { recent?: Record<string, unknown[]> } } | null;
  const r = d?.filings?.recent;
  const cik = typeof d?.cik === "string" || typeof d?.cik === "number" ? String(d.cik).replace(/^0+/, "") : null;
  if (!r || !cik || !Array.isArray(r.form)) return [];
  const out: NewsItem[] = [];
  for (let i = 0; i < r.form.length && out.length < max; i++) {
    if (r.form[i] !== "8-K") continue;
    const acc = String(r.accessionNumber?.[i] ?? "");
    const doc = String(r.primaryDocument?.[i] ?? "");
    const date = String(r.acceptanceDateTime?.[i] ?? r.filingDate?.[i] ?? "");
    const at = Date.parse(date);
    if (!/^\d{10}-\d{2}-\d{6}$/.test(acc) || !/^[\w.-]+$/.test(doc) || !Number.isFinite(at)) continue;
    const items = String(r.items?.[i] ?? "")
      .split(",")
      .map((x) => x.trim())
      .filter((x) => x && x !== "9.01");
    const what = items.map((x) => SEC_8K_ITEMS[x] ?? `Item ${x}`).join(" · ") || "Current report";
    const company = typeof d?.name === "string" ? d.name : coin;
    const url = `https://www.sec.gov/Archives/edgar/data/${cik}/${acc.replace(/-/g, "")}/${doc}`;
    out.push({ id: newsId("sec", url), kind: "filing", source: "sec", publisher: "SEC EDGAR", domain: "sec.gov", url, title: `${company} 8-K: ${what}`, image: null, video: null, text: items.length ? `Items ${items.join(", ")}` : null, author: null, publishedAt: at, assets: [coin], match: "provider" });
  }
  return out;
}
/** sec.gov company_tickers.json → ticker → CIK (10 digits). */
export function parseSecTickers(raw: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (!raw || typeof raw !== "object") return out;
  for (const v of Object.values(raw as Record<string, { ticker?: unknown; cik_str?: unknown }>)) {
    if (typeof v?.ticker === "string" && (typeof v.cik_str === "number" || typeof v.cik_str === "string")) out[v.ticker.toUpperCase()] = String(v.cik_str).padStart(10, "0");
  }
  return out;
}
/** An X post URL an editor listed → its status id (x.com / twitter.com only). */
export function xStatusId(url: string): string | null {
  const m = /^https:\/\/(?:www\.)?(?:x|twitter)\.com\/[A-Za-z0-9_]{1,15}\/status\/(\d{5,25})(?:[/?#].*)?$/.exec(url.trim());
  return m ? m[1]! : null;
}
/** X's official oEmbed answer → a post item (author and the post's text from the embed blockquote, ≤ 280). */
export function parseXOembed(raw: unknown, url: string): NewsItem | null {
  const r = raw as { author_name?: unknown; author_url?: unknown; html?: unknown } | null;
  const id = xStatusId(url);
  if (!r || !id || typeof r.html !== "string") return null;
  const p = /<p[^>]*>([\s\S]*?)<\/p>/i.exec(r.html)?.[1];
  const text = p ? plainText(p) : null;
  const dateText = /<a href="[^"]+">([A-Z][a-z]+ \d{1,2}, \d{4})<\/a>\s*<\/blockquote>/.exec(r.html)?.[1];
  const at = dateText ? Date.parse(`${dateText} 12:00 UTC`) : NaN;
  const author = typeof r.author_name === "string" ? r.author_name.slice(0, 80) : "X";
  if (!Number.isFinite(at)) return null;
  return { id: newsId("x", url), kind: "post", source: "x", publisher: author, domain: "x.com", url: `https://x.com/i/status/${id}`, title: text ? (text.length > 160 ? `${text.slice(0, 157)}…` : text) : `Post by ${author}`, image: null, video: null, text: text && text.length > 280 ? `${text.slice(0, 277)}…` : text, author: typeof r.author_url === "string" ? `@${r.author_url.split("/").pop()}` : null, publishedAt: at, assets: [], match: "none" };
}

/* ------------------------------------------------------------------------------------------------------------------------
 * Free sources: readers
 * --------------------------------------------------------------------------------------------------------------------- */
export interface NewsReadResult {
  source: string;
  label: string;
  items: NewsItem[];
  error: string | null;
}
export class PerpsNewsReaders {
  private readonly rss: Http;
  private readonly yt: Http;
  private readonly tg: Http;
  private readonly ex: Http;
  private readonly sec: Http;
  private readonly xo: Http;
  constructor(opts: { fetchImpl?: typeof fetch; now?: () => number } = {}) {
    const make = transportFactory(opts.fetchImpl, opts.now ?? Date.now);
    this.rss = make("news-rss", 30);
    this.yt = make("news-youtube", 30);
    this.tg = make("news-telegram", 10);
    this.ex = make("news-exchanges", 20);
    // SEC asks for at most 10 requests a second and a declared User-Agent.
    this.sec = make("news-sec", 60);
    this.xo = make("news-x-oembed", 20);
  }
  private async wrap(source: string, label: string, run: () => Promise<NewsItem[]>): Promise<NewsReadResult> {
    try {
      return { source, label, items: await run(), error: null };
    } catch (e) {
      return { source, label, items: [], error: e instanceof SourceError ? e.code : "PROVIDER_UNAVAILABLE" };
    }
  }
  publisherRss(feed: { id: string; publisher: string; url: string }) {
    return this.wrap(`rss:${feed.id}`, `${feed.publisher} RSS`, async () => parseRss(await this.rss.text(feed.url, { headers: { "user-agent": UA, accept: "application/rss+xml, application/xml" } }), feed.publisher));
  }
  youtube(channel: { id: string; name: string }) {
    return this.wrap(`youtube:${channel.id}`, `${channel.name} on YouTube`, async () => parseYoutubeFeed(await this.yt.text(`https://www.youtube.com/feeds/videos.xml?channel_id=${channel.id}`, { headers: { "user-agent": UA } })));
  }
  telegram(ch: { handle: string; name: string }) {
    return this.wrap(`telegram:${ch.handle}`, `${ch.name} (Telegram)`, async () => parseTelegramPreview(await this.tg.text(`https://t.me/s/${ch.handle}`, { headers: { "user-agent": UA } }), ch.handle, ch.name));
  }
  bybit() {
    return this.wrap("bybit", "Bybit announcements", async () => parseBybitAnnouncements(await this.ex.json("https://api.bybit.com/v5/announcements/index?locale=en-US&limit=20", { headers: { "user-agent": UA, accept: "application/json" } })));
  }
  okx() {
    return this.wrap("okx", "OKX announcements", async () => parseOkxAnnouncements(await this.ex.json("https://www.okx.com/api/v5/support/announcements", { headers: { "user-agent": UA, accept: "application/json" } })));
  }
  async secTickers(): Promise<Record<string, string>> {
    return parseSecTickers(await this.sec.json("https://www.sec.gov/files/company_tickers.json", { headers: { "user-agent": UA, accept: "application/json" } }));
  }
  sec8k(cik: string, coin: string) {
    return this.wrap(`sec:${coin}`, "SEC EDGAR 8-K", async () => parseSecSubmissions(await this.sec.json(`https://data.sec.gov/submissions/CIK${cik}.json`, { headers: { "user-agent": UA, accept: "application/json" } }), coin));
  }
  xPost(url: string) {
    return this.wrap("x", "X (oEmbed)", async () => {
      const id = xStatusId(url);
      if (!id) return [];
      const item = parseXOembed(await this.xo.json(`https://publish.x.com/oembed?url=${encodeURIComponent(`https://x.com/i/status/${id}`)}&omit_script=true&dnt=true`, { headers: { accept: "application/json" } }), url);
      return item ? [item] : [];
    });
  }
}

/* ------------------------------------------------------------------------------------------------------------------------
 * Names: ENS (reverse + forward check)
 * --------------------------------------------------------------------------------------------------------------------- */
/** ENS reverse name of an address, forward-verified by viem (getEnsName), over a public Ethereum node. */
export class EnsNames {
  private readonly url: string;
  constructor(opts: { url?: string } = {}) {
    this.url = opts.url ?? "https://ethereum-rpc.publicnode.com";
  }
  async nameOf(address: string, now: number): Promise<TraderName | null> {
    const client = createPublicClient({ chain: mainnet, transport: http(this.url, { timeout: 10_000 }) });
    const name = await client.getEnsName({ address: address as Address }).catch(() => null);
    const clean = cleanName(name);
    return clean ? { address: address.toLowerCase(), name: clean, source: "ens", via: null, avatar: null, xHandle: null, observedAt: now } : null;
  }
}
/* ------------------------------------------------------------------------------------------------------------------------
 * Deposit routes from Solana to Hyperliquid (quotes only)
 * --------------------------------------------------------------------------------------------------------------------- */
export const SOLANA_USDC_MINT = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
export const MAYAN_REFERENCE = "https://docs.mayan.finance/";
export const CCTP_REFERENCE = "https://developers.circle.com/cctp";
export interface MayanQuote {
  expectedOut: number | null;
  minOut: number | null;
  etaSeconds: number | null;
  /** The relayer/refund fees Mayan states for the route, in USD where it says so (clientRelayerFeeRefund is the refund cost). */
  feeUsd: number | null;
}
/** Mayan `GET /v3/quote` (toChain hypercore) → the best quote. */
export function parseMayanQuote(raw: unknown, amountIn: number, inputUsdPrice: number | null): MayanQuote | { error: string } {
  const r = raw as { quotes?: Array<Record<string, unknown>>; code?: unknown; msg?: unknown } | null;
  if (!r || !Array.isArray(r.quotes) || !r.quotes.length) return { error: typeof r?.msg === "string" ? r.msg.slice(0, 160) : "No route" };
  const q = r.quotes[0]!;
  const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : typeof v === "string" && v.trim() !== "" && Number.isFinite(Number(v)) ? Number(v) : null);
  const out = num(q.expectedAmountOut);
  const inUsd = inputUsdPrice !== null ? amountIn * inputUsdPrice : null;
  return { expectedOut: out, minOut: num(q.minReceived) ?? num(q.minAmountOut), etaSeconds: num(q.etaSeconds), feeUsd: inUsd !== null && out !== null ? Math.max(0, inUsd - out) : null };
}
export class DepositQuotes {
  private readonly mayan: Http;
  private readonly circle: Http;
  constructor(opts: { fetchImpl?: typeof fetch; now?: () => number } = {}) {
    const make = transportFactory(opts.fetchImpl, opts.now ?? Date.now);
    this.mayan = make("deposit-mayan", 30);
    this.circle = make("deposit-circle", 10);
  }
  /** Mayan: USDC or SOL on Solana → USDC on HyperCore (Hyperliquid's perps balance). */
  async mayanQuote(amount: number, token: "USDC" | "SOL", solUsd: number | null): Promise<MayanQuote | { error: string }> {
    const from = token === "USDC" ? SOLANA_USDC_MINT : "0x0000000000000000000000000000000000000000";
    const url = `https://price-api.mayan.finance/v3/quote?amountIn=${encodeURIComponent(String(amount))}&fromToken=${from}&fromChain=solana&toToken=0x0000000000000000000000000000000000000000&toChain=hypercore&slippageBps=auto&swift=true&mctp=true&fastMctp=true&wormhole=true&sdkVersion=14_0_0`;
    const raw = await this.mayan.json(url, { headers: { accept: "application/json" } });
    return parseMayanQuote(raw, amount, token === "USDC" ? 1 : solUsd);
  }
  /** Circle CCTP v2: the fast-transfer fee in basis points from Solana (domain 5) to HyperEVM (domain 19), Circle's own API. */
  async cctpFastFeeBps(): Promise<number | null> {
    const raw = await this.circle.json("https://iris-api.circle.com/v2/burn/USDC/fees/5/19", { headers: { accept: "application/json" } });
    if (!Array.isArray(raw)) return null;
    const fast = (raw as Array<{ finalityThreshold?: unknown; minimumFee?: unknown }>).find((x) => x.finalityThreshold === 1000);
    return typeof fast?.minimumFee === "number" ? fast.minimumFee : null;
  }
}

/* ------------------------------------------------------------------------------------------------------------------------
 * Hyperliquid spot balances (for the trader profile's «Tokens»)
 * --------------------------------------------------------------------------------------------------------------------- */
/** spotMetaAndAssetCtxs → token name → USD mid (USDC = 1; a token without a USDC pair has none). */
export function parseHlSpotPrices(raw: unknown): Record<string, number> {
  const out: Record<string, number> = { USDC: 1 };
  if (!Array.isArray(raw) || raw.length < 2) return out;
  const meta = raw[0] as { tokens?: Array<{ name?: unknown; index?: unknown }>; universe?: Array<{ tokens?: unknown; index?: unknown }> };
  const ctxs = raw[1] as Array<{ midPx?: unknown; markPx?: unknown }>;
  if (!Array.isArray(meta?.tokens) || !Array.isArray(meta.universe) || !Array.isArray(ctxs)) return out;
  const nameOf = new Map<number, string>();
  for (const t of meta.tokens) if (typeof t.name === "string" && typeof t.index === "number") nameOf.set(t.index, t.name);
  for (const u of meta.universe) {
    if (!Array.isArray(u.tokens) || u.tokens.length !== 2 || u.tokens[1] !== 0 || typeof u.index !== "number") continue;
    const name = nameOf.get(u.tokens[0] as number);
    const ctx = ctxs[u.index];
    const px = Number(ctx?.midPx ?? ctx?.markPx);
    if (name && Number.isFinite(px) && px > 0 && out[name] === undefined) out[name] = px;
  }
  return out;
}
/** spotClearinghouseState → balances (zero balances dropped). */
export function parseHlSpotBalances(raw: unknown): Array<{ coin: string; total: number }> {
  const b = (raw as { balances?: Array<{ coin?: unknown; total?: unknown }> } | null)?.balances;
  if (!Array.isArray(b)) return [];
  return b.flatMap((x) => {
    const total = Number(x.total);
    return typeof x.coin === "string" && Number.isFinite(total) && total > 0 ? [{ coin: x.coin.slice(0, 20), total }] : [];
  });
}
