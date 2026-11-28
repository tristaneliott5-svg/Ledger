"""Run the browser app with on-demand SEC company lookup."""
import argparse
import getpass
import os
import json
import re
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlparse
from research import ROOT, company
from yahoo_quotes import daily_quote
from sec_updates import sec_disclosures
from codex_analysis import analyze, snapshots

class Handler(SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(ROOT), **kwargs)

    def do_POST(self):
        if urlparse(self.path).path != "/api/earnings-analysis":
            self.send_error(404)
            return
        if (self.headers.get("X-Ledger-Request") != "analysis"
                or self.headers.get_content_type() != "application/json"):
            self.send_json(403, {"error": "Start the analysis from the local Ledger page."})
            return
        try:
            size = int(self.headers.get("Content-Length", 0))
            if not 0 < size <= 2048:
                raise ValueError("Invalid request size.")
            request = json.loads(self.rfile.read(size))
            if not isinstance(request, dict):
                raise ValueError("Invalid request format.")
            symbol = request.get("symbol")
            if not isinstance(symbol, str) or not re.fullmatch(r"[A-Z0-9][A-Z0-9.\-]{0,11}", symbol):
                raise ValueError("Invalid ticker.")
            model = request.get("model", "")
            if not isinstance(model, str) or (model and not re.fullmatch(r"[a-zA-Z0-9][a-zA-Z0-9._:-]{0,159}", model)):
                raise ValueError("Enter a valid OpenAI model ID.")
            issuer = company(symbol)
            quarters, years = issuer["quarters"], issuer["annual"]
            if not quarters and not years:
                raise ValueError("SEC financial periods are unavailable.")
            annual = bool(years and (not quarters or years[-1]["end"] > quarters[-1]["end"]))
            period = (years if annual else quarters)[-1]["end"]
            peers = []
            sic = issuer.get("profile", {}).get("sic")
            candidate = next((c for c in snapshots().values() if sic and c["cik"] != issuer["cik"]
                              and c.get("profile", {}).get("sic") == sic), None)
            if candidate:
                try:
                    other = company(candidate["symbol"])
                    periods = other["annual" if annual else "quarters"]
                    if periods:
                        q = periods[-1]
                        peers.append({"symbol": other["symbol"], "date": q["end"], "currency": q["currency"],
                                      "revenue": q.get("revenue"), "eps": q.get("eps"),
                                      "op": 100*q["operating"]/q["revenue"] if q.get("operating") is not None and (q.get("revenue") or 0)>0 else None,
                                      "source": q.get("facts", {}).get("revenue", {}).get("url"), "yoy": None})
                except (OSError, ValueError, KeyError):
                    pass
            narrative = analyze(issuer, period, annual, peers, model=model)
            self.send_json(200, {"issuer": issuer, "narrative": narrative, "peers": peers})
        except ValueError as exc:
            self.send_json(400, {"error": str(exc)})
        except RuntimeError as exc:
            self.send_json(502, {"error": str(exc)})
        except Exception:
            self.send_json(502, {"error": "Earnings analysis is temporarily unavailable."})

    def do_GET(self):
        path = urlparse(self.path).path
        if path.startswith("/api/quote/"):
            symbol = path.removeprefix("/api/quote/").upper()
            if not re.fullmatch(r"[A-Z0-9][A-Z0-9.\-]{0,11}", symbol):
                self.send_json(400, {"error": "Invalid ticker."})
                return
            try:
                self.send_json(200, daily_quote(symbol))
            except (OSError, ValueError, TypeError, KeyError, IndexError):
                self.send_json(502, {"error": "Daily prices unavailable. Retrying automatically."})
            return
        if path.startswith(("/api/filings/", "/api/news/")):
            symbol = path.split("/", 3)[-1].upper()
            if not re.fullmatch(r"[A-Z0-9][A-Z0-9.\-]{0,11}", symbol):
                self.send_json(400, {"error": "Invalid ticker."})
                return
            try:
                articles = sec_disclosures(symbol, news=path.startswith("/api/news/"))
                self.send_json(200, {"status": "SEC EDGAR · Updates every 10 minutes", "articles": articles})
            except ValueError:
                self.send_json(404, {"error": "No filings found for this company."})
            except (OSError, KeyError):
                self.send_json(502, {"error": "SEC filings are temporarily unavailable."})
            return
        if not path.startswith('/api/company/'):
            return super().do_GET()
        symbol = path.rsplit('/', 1)[-1].upper()
        if not re.fullmatch(r'[A-Z0-9][A-Z0-9.\-]{0,11}', symbol):
            status, data = 400, {'error': 'Enter a valid US ticker.'}
        else:
            try:
                data, status = company(symbol), 200
            except ValueError as exc:
                data, status = {'error': str(exc)}, 404
            except Exception:
                data, status = {'error': 'SEC data is unavailable or the issuer has no XBRL financial statements.'}, 502
        self.send_json(status, data)

    def send_json(self, status, data):
        body = json.dumps(data).encode()
        self.send_response(status)
        self.send_header('Content-Type', 'application/json; charset=utf-8')
        self.send_header('Content-Length', str(len(body)))
        self.end_headers()
        self.wfile.write(body)

parser = argparse.ArgumentParser()
parser.add_argument('--port', type=int, default=8765)
parser.add_argument('--host', default='127.0.0.1')
parser.add_argument('--prompt-key', action='store_true', help='Read an OpenAI API key with hidden input')
if __name__ == '__main__':
    args = parser.parse_args()
    snapshot = ROOT / "data.js"
    if not snapshot.exists():
        import gzip
        import tempfile
        with tempfile.NamedTemporaryFile(dir=ROOT, delete=False) as output:
            output.write(gzip.decompress((ROOT / "data.js.gz").read_bytes()))
        os.replace(output.name, snapshot)
    if args.prompt_key:
        api_key = getpass.getpass("OpenAI API key (hidden): ").strip()
        if not api_key:
            parser.error("No key entered.")
        os.environ["OPENAI_API_KEY"] = api_key
        del api_key
    ThreadingHTTPServer((args.host,args.port), Handler).serve_forever()
