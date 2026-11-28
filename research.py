"""Fetch US-listed issuer data and normalize individual SEC fiscal quarters."""
import concurrent.futures
import datetime as dt
import json
import os
import re
import sys
import urllib.request
import urllib.error
import threading
import time
from functools import lru_cache
from pathlib import Path

ROOT = Path(__file__).resolve().parent / 'dist'
NDX = json.loads(Path(__file__).with_name('ndx.json').read_text(encoding='utf-8'))
SAMPLES = list(dict.fromkeys('AMD NVDA AAPL MSFT GOOGL AMZN META TSLA HOOD COIN AVGO JPM'.split() + NDX['symbols']))
SEC_LOCK = threading.Lock()
SEC_NEXT = 0.0
SECTORS = dict(zip(SAMPLES, ['Semiconductors']*2+['Technology']*2+['Communication services','Consumer','Communication services','Consumer','Financials','Financials','Semiconductors','Financials']))
UA = os.getenv('SEC_USER_AGENT', 'Ledger company research contact research@example.com')

def get(url):
    global SEC_NEXT
    for attempt in range(3):
        if '.sec.gov/' in url:
            with SEC_LOCK:
                time.sleep(max(0, SEC_NEXT-time.monotonic()))
                SEC_NEXT=time.monotonic()+0.15
        try:
            with urllib.request.urlopen(urllib.request.Request(url, headers={'User-Agent': UA}), timeout=15) as response:
                return json.load(response)
        except (TimeoutError, urllib.error.URLError) as exc:
            if attempt==2 or getattr(exc,'code',None) in (400,404):
                raise
            time.sleep(1+attempt)


@lru_cache(maxsize=1)
def tickers():
    rows = get('https://www.sec.gov/files/company_tickers_exchange.json')['data']
    return {r[2]: r for r in rows if r[3] in {'Nasdaq','NYSE','NYSE American','CBOE','IEX','NYSE Arca'}}

TAGS = {
    'revenue': ['RevenueFromContractWithCustomerExcludingAssessedTax','Revenues','SalesRevenueNet','RevenueFromContractWithCustomerIncludingAssessedTax','RevenuesNetOfInterestExpense'],
    'income': ['NetIncomeLoss','ProfitLoss','NetIncomeLossAvailableToCommonStockholdersBasic'],
    'operating': ['OperatingIncomeLoss'],
    'gross': ['GrossProfit'],
    'cost': ['CostOfRevenue','CostOfGoodsAndServicesSold'],
    'research': ['ResearchAndDevelopmentExpense'],
    'sbc': ['ShareBasedCompensation'],
    'eps': ['EarningsPerShareDiluted'],
    'cash': ['NetCashProvidedByUsedInOperatingActivities'],
    'capex': ['PaymentsToAcquirePropertyPlantAndEquipment'],
}

IFRS_TAGS = {
    'revenue':['Revenue','RevenueFromContractsWithCustomers'],
    'income':['ProfitLossAttributableToOwnersOfParent','ProfitLoss'],
    'operating':['ProfitLossFromOperatingActivities'],
    'eps':['DilutedEarningsLossPerShare'],
    'gross':['GrossProfit'],
    'cost':['CostOfSales'],
    'research':['ResearchAndDevelopmentExpense'],
    'cash':['CashFlowsFromUsedInOperatingActivities','NetCashProvidedByUsedInOperatingActivities'],
    'capex':['PurchaseOfPropertyPlantAndEquipment','PaymentsToAcquirePropertyPlantAndEquipment'],
}
FORMS = {'10-K','10-Q','20-F','40-F','6-K'}

def filing_url(cik, accession, document=None):
    folder = f'https://www.sec.gov/Archives/edgar/data/{cik}/{accession.replace("-","")}'
    return f'{folder}/{document or accession+"-index.html"}'

def filings(cik, facts):
    taxonomy=facts.get('facts',{})
    is_ifrs='ifrs-full' in taxonomy and 'us-gaap' not in taxonomy
    gaap=taxonomy.get('ifrs-full' if is_ifrs else 'us-gaap',{})
    tags_by_metric=IFRS_TAGS if is_ifrs else TAGS
    reporting_units={}
    if tags_by_metric:
        for tag in tags_by_metric['revenue']+tags_by_metric['income']:
            for unit, rows in gaap.get(tag,{}).get('units',{}).items():
                if len(unit)==3 and rows:
                    reporting_units[unit]=max(reporting_units.get(unit,''),max(row['end'] for row in rows))
        currency=max(reporting_units,key=lambda u:(reporting_units[u],u=='USD'),default='USD')
    metrics = {}
    fiscal = {}
    for metric, tags in tags_by_metric.items():
        candidates, annual_candidates = {}, {}
        for rank, tag in enumerate(tags):
            units = gaap.get(tag,{}).get('units',{})
            values = units.get(f'{currency}/shares' if metric=='eps' else currency,[])
            by_quarter, annual, ytd = {}, {}, {}
            for row in sorted(values,key=lambda row:row.get('filed',''),reverse=True):
                if row.get('form','').split('/')[0] not in FORMS or not row.get('start'):
                    continue
                start,end = row['start'],row['end']
                days = (dt.date.fromisoformat(end)-dt.date.fromisoformat(start)).days
                if 70 <= days <= 110:
                    by_quarter.setdefault(end,row)
                elif 350 <= days <= 385 and row['form'].split('/')[0] in {'10-K','20-F','40-F'}:
                    annual.setdefault((start,end),row)
                if 150 <= days <= 310:
                    ytd.setdefault((start,end),row)
            if metric != 'eps':
                for (start,end), row in {**ytd,**annual}.items():
                    if end in by_quarter:
                        continue
                    earlier = [v for (s,e),v in ytd.items() if s==start and 70 <= (dt.date.fromisoformat(end)-dt.date.fromisoformat(e)).days <= 110]
                    earlier += [v for e,v in by_quarter.items() if v['start']==start and 70 <= (dt.date.fromisoformat(end)-dt.date.fromisoformat(e)).days <= 110]
                    if earlier:
                        prev=max(earlier,key=lambda v:v['end'])
                        by_quarter[end]={**row,'val':row['val']-prev['val'],'derived':True,'additional':prev['accn']}
            for (_,end),row in annual.items():
                annual_candidates.setdefault(end,(row,tag))
            for end,row in by_quarter.items():
                candidates.setdefault(end,(row,tag))
        fiscal[metric]=annual_candidates
        metrics[metric]=candidates
    def assemble(periods, limit):
        ends=set(periods['revenue']) | set(periods['income'])
        result=[]
        for end in sorted(ends)[-limit:]:
            q={'end':end,'facts':{},'currency':currency}
            for key, rows in periods.items():
                if end not in rows:
                    continue
                row, tag=rows[end]
                q[key]=row['val']
                q['facts'][key]={'url':filing_url(cik,row['accn']), 'tag':tag,
                                 'filed':row['filed'],'derived':row.get('derived',False)}
                if row.get('additional'):
                    q['facts'][key]['additional']=filing_url(cik,row['additional'])
            result.append(q)
        return result
    return assemble(metrics,10), assemble(fiscal,6), 'IFRS' if is_ifrs else 'US GAAP'

def issuer_profile(cik, payload):
    recent=payload.get('filings',{}).get('recent',{})
    earnings=[]
    for i, form in enumerate(recent.get('form',[])):
        items=recent['items'][i]
        description=recent['primaryDocDescription'][i] or ''
        if (form=='8-K' and '2.02' in items.split(',')) or (form=='6-K' and any(word in description.lower() for word in ('earnings','financial results','quarter results'))):
            earnings.append({'date':recent['filingDate'][i],'form':form,
                             'url':filing_url(cik,recent['accessionNumber'][i])})
            if len(earnings)==5:
                break
    return {'industry':payload.get('sicDescription',''),'sic':payload.get('sic',''),
            'website':payload.get('investorWebsite') or payload.get('website'),'earnings':earnings}

def company(symbol):
    if symbol not in tickers():
        raise ValueError('Ticker not found in the SEC US exchange directory.')
    cik,name,_,exchange = tickers()[symbol]
    with concurrent.futures.ThreadPoolExecutor(2) as pool:
        f=pool.submit(get,f'https://data.sec.gov/api/xbrl/companyfacts/CIK{cik:010d}.json')
        sub=pool.submit(get,f'https://data.sec.gov/submissions/CIK{cik:010d}.json')
        periods, annual, accounting=filings(cik,f.result())
        try:
            profile=issuer_profile(cik,sub.result())
        except Exception:
            profile={}
    return dict(symbol=symbol,name=name,exchange=exchange,cik=cik,
                sector=SECTORS.get(symbol, profile.get('industry') or 'Other'),
                quarters=periods,annual=annual,accounting=accounting,profile=profile,
                ndx=symbol in NDX['symbols'],marketCap=NDX['marketCaps'].get(symbol))

if __name__=='__main__':
    ROOT.mkdir(exist_ok=True)
    tickers()
    with concurrent.futures.ThreadPoolExecutor(12) as pool:
        tasks={pool.submit(company,ticker):ticker for ticker in SAMPLES}
        results=[]
        for task in concurrent.futures.as_completed(tasks):
            try:
                results.append(task.result())
            except Exception as e:
                print(tasks[task],e,file=sys.stderr)
    results.sort(key=lambda x:SAMPLES.index(x['symbol']))
    missing=set(SAMPLES)-{x['symbol'] for x in results}
    if missing:
        raise SystemExit('Incomplete snapshots: '+', '.join(sorted(missing)))
    membership={key:NDX[key] for key in ('asOf','source','symbols')}
    for item in results:
        if item['symbol'] not in NDX['symbols']:
            item.update(quarters=[], annual=[])
        item['profile'].pop('earnings', None)
    payload='window.SNAPSHOT = '+json.dumps(results,ensure_ascii=False,separators=(',',':'))+';\n'
    payload+='window.NDX = '+json.dumps(membership,ensure_ascii=False)+';\n'
    (ROOT/'data.js').write_text(payload,encoding='utf-8')
    print('Snapshots:',len(results),'Nasdaq-100:',sum(c['ndx'] for c in results))
