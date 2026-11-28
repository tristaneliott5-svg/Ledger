"""Recent financial filings and earnings announcements from SEC EDGAR."""
import threading
import time
from codex_analysis import snapshots
from research import filing_url, get, tickers

lock = threading.Lock()
history = {}


def sec_disclosures(symbol, *, news=False):
    company = snapshots().get(symbol)
    if company:
        cik, name = int(company["cik"]), company["name"]
    else:
        entry = tickers().get(symbol)
        if not entry:
            raise ValueError("Ticker not found in SEC records.")
        cik, name = int(entry[0]), entry[1]
    with lock:
        stamp, cached = history.get(("sec", cik), (0, []))
    if stamp and time.monotonic() - stamp < 600:
        return cached[news]
    recent_filings = get(f"https://data.sec.gov/submissions/CIK{cik:010d}.json")["filings"]["recent"]
    items = []
    releases = []
    labels = {"10-Q": "Quarterly report", "10-K": "Annual report", "8-K": "Material event", "6-K": "Company announcement", "20-F": "Annual report", "40-F": "Annual report"}
    for i, form in enumerate(recent_filings["form"]):
        base_form = form.removesuffix("/A")
        if base_form not in labels:
            continue
        accession = recent_filings["accessionNumber"][i]
        item = {"id": accession, "headline": f"{name} · {labels[base_form]} ({form})",
                      "source": "SEC EDGAR", "created_at": recent_filings["acceptanceDateTime"][i],
                      "url": filing_url(cik, accession, recent_filings["primaryDocument"][i])}
        if len(items) < 8:
            items.append(item)
        codes = recent_filings["items"][i].split(",")
        description = recent_filings["primaryDocDescription"][i] or ""
        if len(releases) < 8 and ((base_form == "8-K" and "2.02" in codes)
                                  or (base_form == "6-K" and any(term in description.lower()
                                      for term in ("press release", "financial results", "earnings")))):
            title = "Earnings release" if base_form == "8-K" else description
            releases.append({**item, "headline": f"{name} · {title} ({form})"})
        if len(items) == 8 and len(releases) == 8:
            break
    with lock:
        history[("sec", cik)] = time.monotonic(), (items, releases)
    return releases if news else items


