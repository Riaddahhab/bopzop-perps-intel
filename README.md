# bopzop perps intel

**Are the numbers right, and is the risk handled?** A funding & basis monitor, asset pages, a news desk and Solana deposit routes for Hyperliquid perpetuals. The CoinGecko API drives the data.

Built for the **CoinGecko API × Superteam Solana Hackathon** (track: Trading & Financial Markets) by [bopzop](https://bopzop.trade). This repository holds the open-source modules of the perps work bopzop built from 1 December 2026. The same modules run live inside bopzop: [bopzop.trade/perps](https://bopzop.trade/perps).

- **Demo video (2 min):** [watch the demo](https://youtu.be/Ikqn84-E4qU)
- **Repository:** https://github.com/Riaddahhab/bopzop-perps-intel

![Funding & basis monitor](docs/screenshots/01-monitor-desktop.png)

## What it does

| Screen | What you see | Where the numbers come from |
|---|---|---|
| **Funding & basis monitor** | Every Hyperliquid perp, busiest first. Columns: Hyperliquid mark, CoinGecko spot, basis vs spot, Hyperliquid funding APR, the median funding APR of the other venues, the gap and the spread between venues, and the estimated daily carry of a $1,000 long. Each row has a risk chip, and alerts appear when Hyperliquid diverges. | Hyperliquid `metaAndAssetCtxs` · CoinGecko `/derivatives`, `/derivatives/exchanges/hyperliquid`, `/simple/price`, `/coins/markets`, `/rwas/markets` |
| **Asset page** (every perp: crypto, stocks, ETFs, commodities) | CoinGecko market data: price, market cap or tokenized market cap, volume, ATH, supply and a short description. Also a breakdown of funding and basis on each venue, **the Solana leg** (the asset's token on Solana, such as xStocks, priced on-chain and compared with the perp) and the asset's news. | CoinGecko `/coins/{id}` or `/rwas/{id}` (tokens, tokenized and perps market data) · `/onchain/networks/solana/tokens/{mint}` (GeckoTerminal) |
| **News** | A lead video with its headline, a "Latest" list with "From the press" bands, filters (videos, press, posts, exchange announcements, SEC 8-K) and a per-day archive. Every item is tagged with the perps it mentions. | CoinGecko `/news` (Analyst plan) · publishers' public RSS · YouTube channel RSS (official embed only) · public Telegram channel previews · Bybit and OKX announcement APIs · SEC EDGAR 8-K · X posts through X's official oEmbed |
| **Watch** | A vertical feed of official channel videos (Shorts first) with market chips. | YouTube official iframe; nothing is downloaded or rehosted |
| **Deposit from Solana** | Connect a Solana wallet, read its USDC balance, and get live quotes to move USDC or SOL from Solana into a Hyperliquid perps balance: amount received, minimum, fee and time. | Mayan price API (`toChain=hypercore`) · Circle CCTP fee API (Solana domain 5) · Solana RPC `getTokenAccountsByOwner` |

Everything is **read-only**. Nothing signs, sends or holds funds.

## Setup

Requires Node.js 22 or later.

```sh
git clone https://github.com/Riaddahhab/bopzop-perps-intel.git && cd bopzop-perps-intel
npm install
cp .env.example .env     # optional: put your CoinGecko key in COINGECKO_API_KEY
npm start                # http://localhost:8787
npm test                 # unit tests (recorded CoinGecko answers, no network)
npm run typecheck
npm run audit:secrets    # fails on anything that looks like a key, a private key or an internal host
```

**Without a key** the app uses CoinGecko's keyless public API. Derivatives, prices, coins and RWA all work at the public rate. `/news` needs an Analyst key, so without one the News page shows the free sources and lists CoinGecko news as *not configured*.

The key is read only by the server and sent only in CoinGecko's `x-cg-pro-api-key` header. It is never put in a URL, logged or sent to the browser.

## How the CoinGecko API is used

1. **Mapping every perp to an asset.** `GET /derivatives/exchanges/hyperliquid?include_tickers=unexpired` returns, for each Hyperliquid market, CoinGecko's `coin_id`, or its `rwa_id` for stock, ETF and commodity perps (`XYZ:NVDA-USD` → `nvidia`). This map links Hyperliquid to the rest of CoinGecko.
2. **Funding across venues.** `GET /derivatives` gives each venue's perpetual ticker: price, `funding_rate` (in % per the venue's funding interval), open interest, volume and last trade. Each rate is annualised with the venue's documented default interval and labelled *Estimated*, because CoinGecko does not publish the interval. Venues whose last trade is older than 30 minutes stay out of the consensus.
3. **Spot reference.** `GET /simple/price` (crypto) and `GET /rwas/markets` (tokenized stocks, ETFs and commodities) give the spot price that the Hyperliquid mark is compared with. The comparison is made only when the two observations are at most 10 minutes apart.
4. **Asset pages.** `GET /coins/{id}` (market data, ATH, supply, description, Solana platform address) and `GET /rwas/{id}?tokens=true&tokenized_market_data=true&perps_market_data=true` (the asset's tokens and issuers, and perps volume and open interest across venues).
5. **On-chain Solana prices.** `GET /onchain/networks/solana/tokens/{mint}?include=top_pools` prices the asset's Solana token (for example an xStock) and names its top pool.
6. **News.** `GET /news` (with `coin_id` for one asset) gives headlines with publisher and time. `related_coin_ids` maps each one to the perps it concerns.
7. **Names and images.** `GET /coins/markets` gives each coin's name and logo.

**Attribution.** Every block that shows CoinGecko data carries "Data provided by CoinGecko", linked to coingecko.com. On-chain data carries "On-chain data provided by GeckoTerminal". Both follow [CoinGecko's attribution guide](https://brand.coingecko.com/resources/attribution-guide).

### The arithmetic (also shown in the app under "How these numbers are computed")

- APR % = rate per interval × (24 ÷ interval hours) × 365. This is simple annualisation, not compounded.
- Basis % = (perp price − spot) ÷ spot × 100.
- Consensus = the median APR of the fresh venues (at least 2). Gap = Hyperliquid APR − consensus.
- Carry per day of a $1,000 long (*Estimated*) = Hyperliquid hourly rate × 24 × 1,000. Longs pay when it is positive.
- Alerts:
  - funding gap ≥ 15 APR points (warn) or ≥ 40 (high);
  - mark vs spot ≥ 0.35 % (warn) or ≥ 1 % (high);
  - |APR| ≥ 100 % (high);
  - spot observed too far from the mark to compare (info).

A missing input gives a missing figure ("—"), never 0.

## How Solana is used

- **Funding comes from Solana.** The Deposit page connects a Solana wallet (Phantom or any wallet that injects `window.solana`), reads its USDC balance over Solana RPC, and quotes the move from Solana into Hyperliquid's perps balance. Mayan quotes USDC or SOL to HyperCore; Circle's API gives the CCTP fast-transfer fee from Solana (domain 5). In bopzop the person signs that transfer in their own Privy Solana wallet. This demo only quotes.
- **The spot leg lives on Solana.** For tokenized stocks and wrapped assets, the asset page finds the Solana mint through CoinGecko (`/rwas/{id}` tokens, `/coins/{id}` platforms) and prices it on-chain. It then shows the gap between the Hyperliquid perp and the token you can hold on Solana, which is the hedge leg of a basis trade.
- **$BOPZOP.** In bopzop, 30 % of the perps builder fee funds buybacks of bopzop's own Solana token. The Deposit page shows that share. Nothing is collected by this demo.

## Built from 1 December 2026 (what is new)

Everything in this repository was written for the hackathon, from 1 December 2026:

- `src/intel.ts`: CoinGecko parsers (derivatives, the Hyperliquid ticker map, simple price, coins, RWA list and detail, on-chain token, news), the funding & basis monitor (`buildFundingMonitor`, `monitorRow`, venue intervals, thresholds, alerts), news tagging and dedupe (`assetAliases`, `tagAssets`, `dedupeNews`, `newsByDay`), and the view types.
- `src/sources.ts`: the CoinGecko client (Analyst key with a keyless fallback after a 401/403; news is Analyst-only). Also parsers and readers for publisher RSS, YouTube channel feeds, Telegram public previews, Bybit and OKX announcements, SEC EDGAR 8-K, X oEmbed, ENS names, Mayan and Circle CCTP deposit quotes, and Hyperliquid spot balances.
- `src/hyperliquid.ts`: a minimal reader of Hyperliquid's public markets (main dex and the HIP-3 "xyz" dex).
- `src/service.ts` and `src/server.ts`: caching with stale-while-failing (a block whose source fails says so and is never filled in), plus the read-only JSON API.
- `public/`: the page (monitor, asset pages, news, Watch, deposit from Solana).
- `test/`: unit tests on CoinGecko answers recorded on 8 December 2026.

Inside bopzop's private codebase the same work also added the full Hyperliquid-native order panel (stop and take-profit orders, scale, TWAP, modify, cancel-all, position TP/SL, flip), Holders and Top-traders tabs with trader names, trader profiles and chart overlays. Those depend on bopzop's private trading and wallet code, so they are not in this repository.

## Screenshots

| | |
|---|---|
| ![Monitor](docs/screenshots/01-monitor-desktop.png) | ![Asset](docs/screenshots/02-asset-desktop.png) |
| ![News](docs/screenshots/03-news-desktop.png) | ![Deposit](docs/screenshots/04-deposit-phone.png) |

## Data rules

- No invented numbers. An unknown value is "—", with the reason in the page's "Sources" list.
- Every value keeps its source and when it was observed. The app shows how old each source's answer is.
- News is headline + publisher + time + link to the original, never the article. Videos use YouTube's own player. X posts use X's own embed.
- Not financial advice.

## License

MIT. See [LICENSE](LICENSE).
