# Binance PRO Analytics (Client-side)
Demo frontend that:
- Fetches top 50 USDT futures by quote volume
- For each symbol fetches historical klines and computes EMA50/EMA200, RSI, MACD, Bollinger Bands, Fibonacci
- Produces simple signal LONG / SHORT / WAIT and shows reasons

Usage:
- Extract files to a GitHub repo and enable GitHub Pages (or open index.html locally).
- Beware of Binance API rate limits if refreshing frequently.
