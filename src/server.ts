import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";
import { createService } from "./service.js";
import type { NewsKind } from "./intel.js";

/**
 * A small read-only server: the JSON API under /api/* and the static page in public/. No key ever reaches the browser: the
 * CoinGecko key (optional, COINGECKO_API_KEY) stays in this process and travels only in CoinGecko's request header.
 */
const PORT = Number(process.env.PORT ?? 8787);
const service = createService({
  coingeckoKey: process.env.COINGECKO_API_KEY?.trim() || null,
  xPosts: (process.env.X_POSTS ?? "").split(",").map((x) => x.trim()).filter(Boolean),
});
const PUBLIC = fileURLToPath(new URL("../public/", import.meta.url));
const TYPES: Record<string, string> = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".png": "image/png", ".svg": "image/svg+xml" };
const COIN = /^(?:[a-z0-9]{1,12}:)?[A-Za-z0-9]{1,24}$/;
const KINDS = new Set(["all", "article", "video", "post", "announcement", "filing"]);

const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", "http://localhost");
  const send = (status: number, body: unknown) => {
    res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
    res.end(JSON.stringify(body));
  };
  try {
    if (url.pathname === "/api/monitor") return send(200, await service.monitor());
    if (url.pathname === "/api/asset") {
      const coin = url.searchParams.get("coin") ?? "";
      return COIN.test(coin) ? send(200, await service.asset(coin)) : send(400, { error: "BAD_COIN" });
    }
    if (url.pathname === "/api/news") {
      const coin = url.searchParams.get("coin");
      const kind = url.searchParams.get("kind") ?? "all";
      if ((coin && !COIN.test(coin)) || !KINDS.has(kind)) return send(400, { error: "BAD_QUERY" });
      return send(200, await service.news(coin, kind as NewsKind | "all", Number(url.searchParams.get("limit") ?? 60) || 60));
    }
    if (url.pathname === "/api/deposit") {
      const amount = Number(url.searchParams.get("amount"));
      const token = url.searchParams.get("token") === "SOL" ? "SOL" : "USDC";
      if (!Number.isFinite(amount) || amount <= 0 || amount > 1_000_000) return send(400, { error: "BAD_AMOUNT" });
      return send(200, await service.deposit(Math.round(amount * 100) / 100, token));
    }
    if (url.pathname.startsWith("/api/")) return send(404, { error: "NOT_FOUND" });
    const file = normalize(join(PUBLIC, url.pathname === "/" ? "index.html" : url.pathname));
    if (!file.startsWith(PUBLIC)) return send(403, { error: "FORBIDDEN" });
    const body = await readFile(file).catch(() => null);
    if (!body) return send(404, { error: "NOT_FOUND" });
    res.writeHead(200, { "content-type": TYPES[extname(file)] ?? "application/octet-stream" });
    res.end(body);
  } catch {
    send(500, { error: "INTERNAL" });
  }
});
server.listen(PORT, () => console.log(`perps intel on http://localhost:${PORT}`));
