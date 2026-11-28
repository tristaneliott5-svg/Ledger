"""Fetch daily OHLCV bars for the selected US-listed security."""
import json
import math
from urllib.request import Request, urlopen


def daily_quote(symbol):
    ticker = symbol.replace(".", "-")
    url = f"https://query1.finance.yahoo.com/v8/finance/chart/{ticker}?interval=1d&range=6mo"
    with urlopen(Request(url, headers={"User-Agent":"Mozilla/5.0"}), timeout=15) as response:
        chart = json.load(response)["chart"]["result"][0]
    series = chart["indicators"]["quote"][0]
    bars = []
    for row in zip(chart["timestamp"], *(series[key] for key in ("open","high","low","close","volume"))):
        if all(isinstance(v,(float,int)) and math.isfinite(v) for v in row[:5]):
            bars.append([*row[:5], row[5] or 0])
    if not bars:
        raise ValueError("No daily bars")
    return {"symbol":symbol, "currency":chart["meta"]["currency"], "bars":bars[-65:]}
