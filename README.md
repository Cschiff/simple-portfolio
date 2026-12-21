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

On each asset, set **Price source** (CoinGecko or Finnhub) and a **ticker / coin id** (`bitcoin`, `AAPL`). Record buys and sells in History: remaining quantity and cost come from those orders, not from a quantity or entry-price field. **Refresh prices** stores today’s quote in SQLite (`backend/data/prices.db`) and updates market value from remaining quantity × quote.

CoinGecko ids are the API slug (bitcoin, ethereum). Finnhub uses exchange symbols (AAPL, MSFT, PETR4.SA).
