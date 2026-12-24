# simple-portfolio

Local HTML app plus a small Python backend for live prices and win/loss metrics.

## Run

1. Copy `backend/.env.example` to `backend/.env.dev` and add keys:
   - [Finnhub](https://finnhub.io/register) for stocks
   - [CoinGecko demo](https://www.coingecko.com/en/api) for crypto (optional, but more reliable with a key)
2. Start the backend (also serves the page):

```bash
python backend/server.py
```

3. Open http://127.0.0.1:8000/

On each asset, set **Price source** (CoinGecko or Finnhub) and a **ticker / coin id** (`bitcoin`, `AAPL`). Record buys, sells, and staking rewards in History: remaining quantity and cost come from those orders. A reward increases quantity at a $0 cost basis and is not a buy or a sell. **Refresh prices** stores today’s quote in SQLite (`backend/data/prices.db`) and updates market value from remaining quantity × quote.

CoinGecko ids are the API slug (bitcoin, ethereum). Finnhub uses exchange symbols (AAPL, MSFT, PETR4.SA).

Keep one asset row per platform. The **By ticker** summary groups listed rows by price source and ticker (case-insensitive) and shows combined remaining quantity and market value. Custom assets group by name and stay separate from listed tickers.
