# Ledger · US Equity Research

A local research dashboard for Nasdaq-100 stocks, with Yahoo Finance price charts, SEC filings and on-demand OpenAI earnings analysis.

## Run locally

Requires Python 3.10 or later. The server uses the Python standard library.

```sh
python server.py --port 8766 --prompt-key
```

Enter your own AI API key at the hidden prompt, then open http://127.0.0.1:8766/. For charts and filings alone, omit `--prompt-key`. You can also configure the server with the `AI_API_KEY` environment variable. Use a descriptive `SEC_USER_AGENT` containing your contact address when fetching SEC data.

## Choose an analysis model

In **Analysis model**, choose a suggestion or type a model ID available to your AI API project. Choose a model that supports the Responses API and structured outputs. A blank field uses the server default (`LEDGER_AI_MODEL`, or `gpt-6.2-astra`). The browser saves the model preference. Select **AI deep analysis** on a stock to generate a report using your key. Calls count toward your API usage.

The included financial snapshot is dated November 2026. Charts fetch daily prices on demand. Generated reports and watchlists are stored in the browser.

The first server start unpacks the bundled financial snapshot into dist/data.js.
