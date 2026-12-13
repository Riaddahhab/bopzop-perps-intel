import { describe, expect, it } from "vitest";
import {
  CoinGeckoHackClient,
  decodeEntities,
  parseBybitAnnouncements,
  parseHlSpotBalances,
  parseHlSpotPrices,
  parseMayanQuote,
  parseOkxAnnouncements,
  parseRss,
  parseSecSubmissions,
  parseSecTickers,
  parseTelegramPreview,
  parseXOembed,
  parseYoutubeFeed,
  xStatusId,
} from "../src/sources.js";

// Shapes as the sources answered on 8-dic-2026 (trimmed).
const RSS = `<?xml version="1.0"?><rss><channel><item>
  <title><![CDATA[Google Launches Nano Banana 3 &amp; More]]></title>
  <link>https://decrypt.co/384843/google-launches-nano-banana-3?utm_source=rss</link>
  <pubDate>Tue, 08 Dec 2026 19:46:03 +0000</pubDate>
  <description>Long article text that must never be kept.</description>
  <dc:creator>Jose Antonio Lanz</dc:creator></item>
  <item><title>No link</title><pubDate>Tue, 08 Dec 2026 19:46:03 +0000</pubDate></item>
  <item><title>Insecure</title><link>http://x.com/a</link><pubDate>Tue, 08 Dec 2026 19:46:03 +0000</pubDate></item></channel></rss>`;
const YT = `<feed><entry>
  <id>yt:video:kPMXtUMcpRA</id><yt:videoId>kPMXtUMcpRA</yt:videoId><yt:channelId>UCvJJ_dzjViJCoLf5uKUTwoA</yt:channelId>
  <title>Why young airplanes are being torn apart for scrap</title>
  <link rel="alternate" href="https://www.youtube.com/shorts/kPMXtUMcpRA"/>
  <author><name>CNBC</name><uri>https://www.youtube.com/channel/UCvJJ_dzjViJCoLf5uKUTwoA</uri></author>
  <published>2026-12-08T15:00:14+00:00</published></entry>
  <entry><yt:videoId>bad</yt:videoId><title>x</title><published>2026-12-08T15:00:14+00:00</published></entry></feed>`;
const TG = `<html><div class="tgme_widget_message_wrap js-widget_message_wrap"><div class="tgme_widget_message" data-post="hyperliquid_announcements/608">
<div class="tgme_widget_message_text js-message_text" dir="auto">Based on community request, max leverage was reduced to 5x for XPL. Note that max leverage decreases do not affect the liquidation price.</div>
<a class="tgme_widget_message_date"><time datetime="2026-12-08T03:49:45+00:00" class="time">03:49</time></a></div></div></html>`;

describe("news parsers", () => {
  it("RSS: headline, link without tracking, time; never the description", () => {
    const items = parseRss(RSS, "Decrypt");
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ kind: "article", source: "rss", publisher: "Decrypt", domain: "decrypt.co", url: "https://decrypt.co/384843/google-launches-nano-banana-3", title: "Google Launches Nano Banana 3 & More", text: null, image: null });
    expect(JSON.stringify(items)).not.toContain("Long article text");
    expect(items[0]!.publishedAt).toBe(Date.UTC(2026, 11, 8, 19, 46, 3));
  });
  it("YouTube: official thumbnail + iframe id, Shorts marked", () => {
    const v = parseYoutubeFeed(YT);
    expect(v).toHaveLength(1);
    expect(v[0]).toMatchObject({ kind: "video", publisher: "CNBC", video: { provider: "youtube", id: "kPMXtUMcpRA" }, image: "https://i.ytimg.com/vi/kPMXtUMcpRA/hqdefault.jpg", text: "short", url: "https://www.youtube.com/shorts/kPMXtUMcpRA" });
  });
  it("Telegram preview: post text ≤ 280 with its t.me link", () => {
    const p = parseTelegramPreview(TG, "hyperliquid_announcements", "Hyperliquid Announcements");
    expect(p[0]).toMatchObject({ kind: "post", url: "https://t.me/hyperliquid_announcements/608", author: "@hyperliquid_announcements", title: "Based on community request, max leverage was reduced to 5x for XPL." });
    expect(p[0]!.text!.length).toBeLessThanOrEqual(280);
  });
  it("Bybit and OKX announcements", () => {
    expect(parseBybitAnnouncements({ result: { list: [{ title: "New listing: XYZ", url: "https://announcements.bybit.com/a", publishTime: 1796302370000, type: { title: "New Listings" } }, { title: "bad" }] } })).toEqual([
      expect.objectContaining({ kind: "announcement", publisher: "Bybit", title: "New listing: XYZ", text: "New Listings", publishedAt: 1796302370000 }),
    ]);
    expect(parseOkxAnnouncements({ data: [{ details: [{ annType: "announcements-new-listings", title: "OKX to list ABC", url: "https://www.okx.com/help/abc", pTime: "1796714831408" }] }] })[0]).toMatchObject({ publisher: "OKX", text: "new listings", publishedAt: 1796714831408 });
  });
  it("SEC 8-K: items in words, link to the filing", () => {
    const items = parseSecSubmissions(
      { cik: "1045810", name: "NVIDIA CORP", filings: { recent: { form: ["10-Q", "8-K"], accessionNumber: ["0001045810-26-000091", "0001045810-26-000090"], primaryDocument: ["q.htm", "nvda-20261122.htm"], acceptanceDateTime: ["2026-11-24T16:00:00.000Z", "2026-11-23T16:05:00.000Z"], items: ["", "5.02,9.01"] } } },
      "xyz:NVDA",
    );
    expect(items).toEqual([
      expect.objectContaining({ kind: "filing", title: "NVIDIA CORP 8-K: Officers or directors change", url: "https://www.sec.gov/Archives/edgar/data/1045810/000104581026000090/nvda-20261122.htm", assets: ["xyz:NVDA"], match: "provider" }),
    ]);
    expect(parseSecTickers({ "0": { cik_str: 1045810, ticker: "NVDA", title: "NVIDIA CORP" } })).toEqual({ NVDA: "0001045810" });
  });
  it("X: only x.com/twitter.com status URLs; oEmbed text and author", () => {
    expect(xStatusId("https://x.com/HyperliquidX/status/1866000000000000000")).toBe("1866000000000000000");
    expect(xStatusId("https://evil.com/x/status/1")).toBeNull();
    const it = parseXOembed(
      { author_name: "Hyperliquid", author_url: "https://twitter.com/HyperliquidX", html: '<blockquote class="twitter-tweet"><p lang="en" dir="ltr">Trailing stops are now live &amp; ready</p>&mdash; Hyperliquid (@HyperliquidX) <a href="https://twitter.com/HyperliquidX/status/1866000000000000000">December 8, 2026</a></blockquote>' },
      "https://x.com/HyperliquidX/status/1866000000000000000",
    );
    expect(it).toMatchObject({ kind: "post", source: "x", publisher: "Hyperliquid", author: "@HyperliquidX", title: "Trailing stops are now live & ready", url: "https://x.com/i/status/1866000000000000000" });
  });
  it("decodes entities", () => {
    expect(decodeEntities("A &amp; B &#8217; &#x2014;")).toBe("A & B ’ —");
  });
});

describe("deposit, spot", () => {
  it("Mayan quote → expected, min, eta, fee from the input's USD value", () => {
    const q = parseMayanQuote({ quotes: [{ expectedAmountOut: 99.638137, minReceived: 99.638137, etaSeconds: 3 }] }, 100, 1);
    expect(q).toMatchObject({ expectedOut: 99.638137, minOut: 99.638137, etaSeconds: 3 });
    expect((q as { feeUsd: number }).feeUsd).toBeCloseTo(0.361863, 6);
    expect(parseMayanQuote({ code: "ROUTE_NOT_FOUND", msg: "For now only usdc deposits available to hypercore" }, 1, 1)).toEqual({ error: "For now only usdc deposits available to hypercore" });
    expect((parseMayanQuote({ quotes: [{ expectedAmountOut: 5 }] }, 1, null) as { feeUsd: unknown }).feeUsd).toBeNull();
  });
  it("Hyperliquid spot prices and balances", () => {
    const px = parseHlSpotPrices([{ tokens: [{ name: "USDC", index: 0 }, { name: "HYPE", index: 150 }], universe: [{ tokens: [150, 0], index: 107 }] }, Object.assign([], { 107: { midPx: "59.5" } })]);
    expect(px).toEqual({ USDC: 1, HYPE: 59.5 });
    expect(parseHlSpotBalances({ balances: [{ coin: "HYPE", total: "2.5" }, { coin: "X", total: "0" }] })).toEqual([{ coin: "HYPE", total: 2.5 }]);
  });
});

describe("CoinGecko client", () => {
  const ok = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
  it("uses the key on pro-api in a header (never the URL); falls back to keyless after a 401; news is Analyst-only", async () => {
    const calls: Array<{ url: string; key: string | null }> = [];
    let refuse = true;
    const fetchImpl = (async (url: string, init?: RequestInit) => {
      const key = new Headers(init?.headers).get("x-cg-pro-api-key");
      calls.push({ url: String(url), key });
      if (String(url).startsWith("https://pro-api") && refuse) return new Response("{}", { status: 401 });
      return ok({ bitcoin: { usd: 1 } });
    }) as typeof fetch;
    const cg = new CoinGeckoHackClient({ apiKey: "dummy-key", fetchImpl, now: () => 1000 });
    expect(cg.access()).toBe("analyst");
    const r = await cg.simplePrice(["bitcoin"]);
    expect(r.access).toBe("public");
    expect(calls[0]!.url.startsWith("https://pro-api.coingecko.com/api/v3/simple/price")).toBe(true);
    expect(calls[0]!.key).toBe("dummy-key");
    expect(calls.every((c) => !c.url.includes("dummy-key"))).toBe(true);
    expect(calls[1]!.url.startsWith("https://api.coingecko.com/api/v3/simple/price")).toBe(true);
    expect(calls[1]!.key).toBeNull();
    expect(cg.access()).toBe("public");
    expect(cg.keyProblem()).toMatch(/refused/);
    await expect(cg.news(null)).rejects.toMatchObject({ code: "ACCESS_UNAVAILABLE" });
    refuse = false;
  });
  it("no key: keyless public API", async () => {
    const fetchImpl = (async () => ok([])) as unknown as typeof fetch;
    const cg = new CoinGeckoHackClient({ apiKey: null, fetchImpl });
    expect(cg.access()).toBe("public");
    expect(cg.keyProblem()).toMatch(/not set/);
    expect((await cg.derivatives()).tickers).toEqual([]);
  });
});
