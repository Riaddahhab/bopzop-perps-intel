import { describe, expect, it } from "vitest";
import { categoryOf, parseMetaAndAssetCtxs } from "../src/hyperliquid.js";

describe("Hyperliquid markets", () => {
  it("parses metaAndAssetCtxs with funding, OI in USD and 24 h change; HIP-3 categories", () => {
    const m = parseMetaAndAssetCtxs(
      [{ universe: [{ name: "BTC", szDecimals: 5, maxLeverage: 40 }, { name: "OLD", szDecimals: 1, maxLeverage: 3, isDelisted: true }] }, [{ markPx: "50000", prevDayPx: "49000", openInterest: "10", funding: "0.0000125", dayNtlVlm: "1000000" }, {}]],
      0,
    );
    expect(m[0]).toMatchObject({ coin: "BTC", markPx: 50000, openInterestUsd: 500000, funding: 0.0000125, category: "crypto" });
    expect(m[0]!.change24hPct).toBeCloseTo(2.0408, 3);
    expect(m[0]!.fundingAprPct).toBeCloseTo(10.95, 2);
    expect(m[1]!.isDelisted).toBe(true);
    expect(categoryOf("xyz:NVDA")).toBe("stock");
    expect(categoryOf("xyz:GOLD")).toBe("commodity");
    expect(categoryOf("kPEPE")).toBe("meme");
  });
});
