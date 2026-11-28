'use strict';
const snapshots = window.SNAPSHOT || [];
const index = new Map(snapshots.map(company => [company.symbol, company]));
const names = {overview:'Company Overview',market:'Market Board',reports:'Research Reports',watch:'Watchlist'};
const fields = {gross:'Gross profit',cost:'Cost of revenue',research:'R&D expense',sbc:'Stock-based compensation',revenue:'Revenue',income:'Net income',operating:'Operating income',eps:'Diluted EPS',cash:'Operating cash flow',capex:'Capital expenditure'};
const $ = selector => document.querySelector(selector);
const escape = value => String(value ?? '').replace(/[&<>"']/g, char => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));
const read = (key, fallback) => { try { return JSON.parse(localStorage.getItem(key)) ?? fallback; } catch { return fallback; } };
const save = (key,value) => { try { localStorage.setItem(key,JSON.stringify(value)); } catch { $('#status').textContent='Your browser could not save this report.'; } };
const finite = Number.isFinite;
const dollars = value => finite(value) ? '$'+value.toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:2}) : '—';
const billions = value => finite(value) ? '$'+(value/1e9).toFixed(2)+'B' : '—';
const percent = value => finite(value) ? (value>0?'+':'')+value.toFixed(1)+'%' : '—';
const growth = (current, prior) => finite(current) && finite(prior) && prior>0 ? (current/prior-1)*100 : null;
const tone = val => finite(val) ? val>=0?'up':'down' : '';
const data = $('#content');
const status = $('#status');
let current = snapshots[0];

let sector = '';


let universe = 'ndx';
let boardPage = 0;
let watch = read('ledger-watch',[]);
for(const key of ['ledger-reports','ledger-companies'])localStorage.removeItem(key);
let reports = read('ledger-openai-reports',{});
let selectedReport = '';
let requestId = 0;
$('#symbols').innerHTML = snapshots.map(c=>`<option value="${escape(c.symbol)}">${escape(c.name)}</option>`).join('');

function title(heading, subtitle, action=''){
  return `<div class="page-title"><div><h1>${escape(heading)}</h1><p>${escape(subtitle)}</p></div>${action}</div>`;
}
function stock(company){
  const {symbol,name}=company;
  return `<button class="stock" data-symbol="${escape(symbol)}"><i>${escape(symbol.slice(0,2))}</i><span>${escape(symbol)}<small>${escape(name)}</small></span></button>`;
}
function quarterYears(company){
  const latest=company.quarters.at(-1);
  const priorQuarter=company.quarters.at(-2);
  const gap=(Date.parse(latest?.end)-Date.parse(priorQuarter?.end))/86400000;
  const previous=gap>=70 && gap<=110?priorQuarter:undefined;
  const yearAgo=latest && [...company.quarters].reverse().find(q=>{
    const days=(Date.parse(latest.end)-Date.parse(q.end))/86400000;
    return days>=350 && days<=385;
  });
  return {latest,previous,yearAgo};
}
function tiles(c){
  const {latest,yearAgo}=isAnnual(c)?{latest:c.annual?.at(-1),yearAgo:c.annual?.at(-2)}:quarterYears(c);
  return [['Revenue',money(latest?.revenue,latest?.currency),growth(latest?.revenue,yearAgo?.revenue)],['Net income',money(latest?.income,latest?.currency),growth(latest?.income,yearAgo?.income)],['Diluted EPS',money(latest?.eps,latest?.currency,false),growth(latest?.eps,yearAgo?.eps)]].map(([label,value,yoy])=>`<article class="tile"><h3>${label}</h3><strong>${value}</strong><small>YoY <b class="${tone(yoy)}">${percent(yoy)}</b></small></article>`).join('');
}
function table(quarters){
  return `<div class="table-scroll"><table><thead><tr><th>Period end</th>${Object.values(fields).map(label=>`<th>${label}</th>`).join('')}</tr></thead><tbody>${quarters.slice().reverse().map(q=>`<tr><td>${escape(q.end)}</td>${Object.keys(fields).map(key=>{
    const value=money(q[key],q.currency,key!=='eps'), fact=q.facts[key];
    return `<td>${fact?`<a href="${escape(fact.url)}" target="_blank" rel="noopener" title="${escape(fact.tag)} · Filed ${escape(fact.filed)}">${value}${fact.derived?'*':''}</a>${fact.additional?` <a href="${escape(fact.additional)}" target="_blank" rel="noopener" aria-label="Prior filing used in calculation">†</a>`:''}`:value}</td>`;
  }).join('')}</tr>`).join('')}</tbody></table></div><p class="quarter-note muted">Figures use the reporting currency. Select a figure to open its source. * Calculated from cumulative figures. † Prior filing used in the calculation.</p>`;
}
let showMA=true;
let tickerOrder='ascending';
const barCache=new Map();
const maControl=()=>`<label><input type="checkbox" id="show-ma" ${showMA?'checked':''}> Show 20-day moving average</label>`;
function quoteSlot(c){
  return `<div class="daily-chart" data-daily="${escape(c.symbol)}">Loading daily prices from Yahoo Finance…</div>`;
}
function quotePanel(c){
  return `<section class="panel quote-panel"><div class="row"><h2>Price history</h2>${maControl()}</div>${quoteSlot(c)}<small>Yahoo Finance · Daily candles and volume</small></section>`;
}
function drawDaily(panel,quote){
  const bars=quote.bars, rows=bars.slice(-45), offset=bars.length-rows.length;
  const sma=rows.map((_,i)=>{
    const end=offset+i+1;
    return end<20?null:bars.slice(end-20,end).reduce((sum,b)=>sum+b[4],0)/20;
  });
  const overlay=showMA?sma.filter(Number.isFinite):[];
  const low=Math.min(...rows.map(b=>b[3]),...overlay), high=Math.max(...rows.map(b=>b[2]),...overlay);
  const maxVolume=Math.max(1,...rows.map(b=>b[5]));
  const step=350/rows.length,x=i=>5+(i+.5)*step,y=p=>high===low?51:89-(p-low)*76/(high-low);
  const date=t=>new Date(t*1000).toISOString().slice(0,10);
  const candles=rows.map(([t,o,h,l,c,v],i)=>{
    const color=c>=o?'#21865e':'#d95162', cx=x(i), width=step*.64;
    return `<g fill="${color}"><title>${date(t)} · Open ${o.toFixed(2)} High ${h.toFixed(2)} Low ${l.toFixed(2)} Close ${c.toFixed(2)} · Volume ${v.toLocaleString()}</title>
      <path d="M${cx},${y(h)}V${y(l)}" stroke="${color}"/>
      <rect x="${cx-width/2}" y="${Math.min(y(o),y(c))}" width="${width}" height="${Math.max(1,Math.abs(y(o)-y(c)))}"/>
      <rect x="${cx-width/2}" y="${126-v/maxVolume*25}" width="${width}" height="${v/maxVolume*25}" opacity=".35"/></g>`;
  }).join('');
  const last=rows.at(-1),prior=bars.at(-2),change=prior?growth(last[4],prior[4]):null;
  const badge=panel.closest('section')?.querySelector('[data-move]');
  if(badge){badge.textContent=percent(change);badge.className=tone(change);}
  const line=sma.map((v,i)=>v===null?'':x(i)+','+y(v)).join(' ');
  panel.innerHTML=`<svg viewBox="0 0 360 145" role="img" aria-label="${escape(quote.symbol)} Daily candles and volume">
    ${[12,36,60,84].map(v=>`<path d="M5 ${v}H355" stroke="#ecebf0"/>`).join('')}
    ${candles}${showMA?`<polyline points="${line}" fill="none" stroke="#a18acb" stroke-width="1.5"/>`:''}
    <text x="5" y="141">${date(rows[0][0])}</text><text x="355" y="141" text-anchor="end">${date(last[0])}</text></svg>
    <small>${date(last[0])} · ${escape(quote.currency==='USD'?'$':quote.currency+' ')}${last[4].toFixed(2)}</small>`;
}
async function refreshQuote(panel){
  const symbol=panel.dataset.daily;
  const controller=new AbortController(),active={controller,timer:null};
  feedRequests.set('quote:'+symbol,active);
  try{
    let entry=barCache.get(symbol);
    if(!entry||Date.now()-entry.time>=60000){
      const res=await fetch('/api/quote/'+encodeURIComponent(symbol),{signal:controller.signal,cache:'no-store'});
      if(!res.ok)throw Error('Yahoo Finance prices unavailable. Retrying automatically.');
      const quote=await res.json();
      if(!quote.bars?.length)throw Error('Restart Ledger to load daily candles.');
      entry={time:Date.now(),quote};
      barCache.set(symbol,entry);
    }
    if(panel.isConnected)drawDaily(panel,entry.quote);
  }catch(error){
    if(!controller.signal.aborted)panel.textContent=error.message;
  }finally{
    if(panel.isConnected&&!controller.signal.aborted)active.timer=setTimeout(()=>refreshQuote(panel),60000);
  }
}

function analysisButton(symbol,primary=false){
  const loading=pendingReports.has(symbol);
  return `<button class="${primary?'primary':'analysis-action'}" data-analyze="${escape(symbol)}"
    aria-label="Generate OpenAI deep analysis for ${escape(symbol)}" ${loading?'disabled':''}>${loading?'Analyzing…':'OpenAI deep analysis'}</button>`;
}

function overview(){
  if(!current) return '<p class="empty">Search for a US ticker to get started.</p>';
  const c=current, periods=periodsFor(c);
  return title('Company Overview','Explore Nasdaq-100 stocks, review filings and generate research reports.',`<div class="ranges"><button data-watch aria-pressed="${watch.includes(c.symbol)}">${watch.includes(c.symbol)?'★ Watching':'☆ Add to watchlist'}</button>${analysisButton(c.symbol,true)}</div>`)+
  `<div class="columns"><div><section class="hero"><div><div class="ticker"><strong>${escape(c.symbol)}</strong><small>${c.ndx?'Nasdaq-100 · ':''}${escape(c.exchange)}</small></div><p class="issuer-name">${escape(c.name)}</p></div></section>
  ${quotePanel(c)}
  <h2 class="sect">Financial metrics</h2><div class="tiles">${tiles(c)}</div>${periods.length?trends(periods,isAnnual(c)):""}
  <section class="panel"><h2>${isAnnual(c)?"Recent fiscal years":"Last six fiscal quarters"}</h2>${periods.length?table(periods.slice(-6)):'<p class="empty">Financial data unavailable</p>'}</section></div>
  <aside class="right"><section class="panel research"><h2>Company Research Report</h2><p>Review ${escape(c.symbol)} filings, quarterly trends, profitability and peer performance.</p><small class="meta">${escape(periods.at(-1)?.end||'No filing available')} · SEC EDGAR</small></section>
  <section class="panel"><div class="row"><h2>Research list</h2><a class="muted" href="#market">View all</a></div><div class="list">${snapshots.filter(x=>x.symbol!==c.symbol).slice(0,6).map(stock).join('')}</div></section>
  <section class="panel"><h2>Company profile</h2><p>${escape(c.name)}<br><small>${escape(c.exchange)} · ${escape(c.sector)}</small></p><a href="https://www.sec.gov/edgar/browse/?CIK=${c.cik}" target="_blank" rel="noopener">Browse SEC filings</a></section></aside></div>
  <div class="company-updates"><section class="panel"><h2>Financial reports and material events</h2><div id="company-filings">Loading SEC filings…</div></section><section class="panel"><h2>Company news and earnings releases</h2><div id="company-news" class="news-list">Loading news…</div></section></div>`;
}
function board(isWatch){
  const companies=(isWatch?[...index.values()].filter(c=>watch.includes(c.symbol)):snapshots.filter(c=>universe!=='ndx'||c.ndx)).filter(c=>!sector||c.sector===sector).slice();
  companies.sort((a,b)=>tickerOrder==='ascending'?a.symbol.localeCompare(b.symbol):b.symbol.localeCompare(a.symbol));
  const pages=Math.max(1,Math.ceil(companies.length/12));
  boardPage=Math.min(boardPage,pages-1);
  const visible=companies.slice(boardPage*12,boardPage*12+12);
  return title(isWatch?'Watchlist':'US Market Board',isWatch?'Stocks saved in this browser':(window.NDX?.asOf?window.NDX.symbols.length+' index securities · '+window.NDX.asOf:'US stock prices'))+`<div class="filters">${isWatch?"":`<label>Universe <select id="universe"><option value="ndx" ${universe==="ndx"?"selected":""}>Nasdaq-100</option><option value="all" ${universe==="all"?"selected":""}>All covered stocks</option></select></label>`}<label>Industry <select id="sector"><option value="">All</option>${[...new Set([...index.values()].map(c=>c.sector))].map(s=>`<option ${s===sector?'selected':''}>${escape(s)}</option>`).join('')}</select></label><label>Sort by <select id="ticker-order"><option value="ascending">Ticker ↑</option><option value="descending" ${tickerOrder==="descending"?"selected":""}>Ticker ↓</option></select></label>${maControl()}</div>`+
    (companies.length?`<div class="grid">${visible.map(c=>`<section class="panel market-card">${stock(c).replace("</button>","<em data-move></em></button>")}${quoteSlot(c)}${analysisButton(c.symbol)}</section>`).join('')}</div>`:'<p class="empty">No stocks match these filters.</p>')+`<div class="pager"><button data-board-page="${boardPage-1}" ${boardPage===0?'disabled':''}>Previous</button><small>${companies.length} securities · ${boardPage+1} / ${pages}</small><button data-board-page="${boardPage+1}" ${boardPage+1===pages?'disabled':''}>Next</button></div>`;
}
const ratio=(num,den)=>finite(num)&&den>0?num/den*100:null;
const gross=q=>q?.gross??(finite(q?.revenue)&&finite(q?.cost)?q.revenue-q.cost:null);
const fcf=q=>finite(q?.cash)&&finite(q?.capex)?q.cash-q.capex:null;
const pct=v=>finite(v)?v.toFixed(1)+'%':'—';
const money=(v,unit='USD',scaled=true)=>!finite(v)?'—':unit==='USD'?(scaled?billions(v):dollars(v)):`${unit} ${(v/(scaled?1e9:1)).toFixed(2)}${scaled?'B':''}`;
const difference=(a,b)=>finite(a)&&finite(b)?percent(a-b).replace('%',' percentage points'):'—';
const dayGap=(a,b)=>(Date.parse(a)-Date.parse(b))/86400000;
const isAnnual=c=>!c.quarters.length||(c.annual?.at(-1)?.end||'')>(c.quarters.at(-1)?.end||'');
const periodsFor=c=>isAnnual(c)?c.annual||[]:c.quarters;
function trends(periods,annual=false){
  const rows=periods.slice(-6);
  const getGrowth=(q,i)=>{
    const p=rows[i-1], gap=dayGap(q.end,p?.end);
    return p&&(p.currency||'USD')===(q.currency||'USD')&&gap>=(annual?350:70)&&gap<=(annual?385:110)?growth(q.revenue,p.revenue):null;
  };
  const unit=rows.at(-1)?.currency||'USD';
  const comparable=q=>(q.currency||'USD')===unit;
  const amount=(label,read)=>[label,q=>comparable(q)?read(q):null,v=>money(v,unit)];
  const series=[amount('Operating cash flow',q=>q.cash),amount('Free cash flow',fcf),amount('Net income',q=>q.income),amount('Revenue',q=>q.revenue), [annual?'Revenue growth (YoY)':'Revenue growth (QoQ)',getGrowth,percent],['Operating margin',q=>ratio(q.operating,q.revenue),pct]];
  return `<div class="trends">${series.map(([heading,read,fmt])=>{
    const values=rows.map(read), peak=Math.max(1,...values.filter(finite).map(Math.abs));
    return `<section class="panel trend"><h3>${heading}</h3><div class="bars">${rows.map((q,i)=>{
      const v=values[i], height=finite(v)?Math.max(1,Math.abs(v)/peak*45):0;
      return `<div class="bar-item" title="${q.end} · ${fmt(v)}"><span>${fmt(v)}</span><div class="bar-track"><b class="${v<0?'negative':''}" style="height:${height}%;bottom:${v<0?50-height:50}%"></b></div><small>${q.end.slice(2,7)}</small></div>`;
    }).join('')}</div></section>`;
  }).join('')}</div>`;
}
function peerTable(peers){
  return peers.length?`<div class="table-scroll"><table><thead><tr><th>Company</th><th>Reporting period</th><th>Revenue</th><th>YoY</th><th>Operating margin</th><th>Diluted EPS</th></tr></thead><tbody>${peers.map(p=>`<tr><td>${escape(p.symbol)}</td><td>${p.date}</td><td><a href="${escape(p.source)}" target="_blank" rel="noopener">${money(p.revenue,p.currency)}</a></td><td>${percent(p.yoy)}</td><td>${pct(p.op)}</td><td>${money(p.eps,p.currency,false)}</td></tr>`).join('')}</tbody></table></div>`:'<p class="muted">No comparable peers with a matching reporting period.</p>';
}
const modelInput=document.getElementById('analysis-model');
modelInput.value=read('ledger-analysis-model','');
modelInput.addEventListener('change',()=>save('ledger-analysis-model',modelInput.value.trim()));
const pendingReports=new Set();
async function generateReport(symbol){
  if(pendingReports.has(symbol))return;
  pendingReports.add(symbol);
  status.textContent='Fetching '+symbol+' filings and generating the OpenAI analysis…';
  render();
  try{
    const response=await fetch('/api/earnings-analysis',{
      method:'POST',headers:{'Content-Type':'application/json','X-Ledger-Request':'analysis'},
      body:JSON.stringify({symbol,model:modelInput.value.trim()})
    });
    const result=await response.json().catch(()=>null);
    if(!response.ok||!result?.narrative)throw Error(result?.error||'Restart the local Python server and try again.');
    const {issuer:c,narrative,peers}=result;
    const annual=isAnnual(c), quarters=periodsFor(c).slice(-6), q=quarters.at(-1);
    const event=c.profile?.earnings?.find(e=>e.date>=q.end);
    const r={...narrative,symbol,name:c.name,version:2,annual,period:q.end,quarters,peers,event,
      edgar:'https://www.sec.gov/edgar/browse/?CIK='+c.cik,latestSource:q.facts.revenue?.url,
      created:new Date().toISOString(),metrics:[
        ['Revenue',money(q.revenue,q.currency),'Current period'],['Operating margin',pct(ratio(q.operating,q.revenue)),'Operating income / Revenue'],
        ['Free cash flow',money(fcf(q),q.currency),'Operating cash flow less capital expenditure'],['Diluted EPS',money(q.eps,q.currency,false),'Earnings per share']]};
    index.set(symbol,c);
    if(current?.symbol===symbol)current=c;
    reports[symbol]=r;
    save('ledger-openai-reports',reports);
    selectedReport=symbol;
    location.hash='reports';
    status.textContent='';
  }catch(error){status.textContent=symbol+' · '+error.message;}
  finally{pendingReports.delete(symbol);render();}
}

function reportPage(){
  const r=reports[selectedReport];
  const list=Object.values(reports).sort((a,b)=>b.created.localeCompare(a.created));
  const buttons=`<div class="filters">${list.map(x=>`<button data-report="${escape(x.symbol)}" aria-pressed="${x.symbol===selectedReport}">${escape(x.symbol)} · ${escape(x.period)}</button>`).join('')}</div>`;
  if(!r)return title('Research Reports','Reports saved in this browser')+buttons+'<p class="empty">Choose OpenAI deep analysis on any company or market card to create a report.</p>';
  const hasDetail=r.version===2;
  const sources=[r.event&&[r.event.url,'Earnings release'],r.latestSource&&[r.latestSource,'Original filing'],r.edgar&&[r.edgar,'SEC filing index']].filter(Boolean);
  return `<div class="report">`+title(`${r.symbol} · Company Research Report`,`${r.name} · ${r.annual?'Fiscal year':'Fiscal quarter'} ended ${r.period}`,'<div class="ranges"><button data-print>Print / PDF</button><button class="primary" data-download>Download Markdown</button></div>')+buttons+
    (hasDetail?`<section class="panel research"><h2>Research summary</h2><p>${escape(r.summary)}</p><div class="report-metrics">${r.metrics.map(([label,value,hint])=>`<div><small>${label}</small><strong>${value}</strong><small>${hint}</small></div>`).join('')}</div><button data-poster>Download portrait summary (PNG)</button></section>`:'')+
    (`<section class="panel"><h2>OpenAI Earnings Analysis</h2>${r.deep.map(([h,p])=>`<h3>${escape(h)}</h3><p>${escape(p)}</p>`).join('')}</section>`)+
    r.lines.slice(0,-1).map(([h,p])=>`<section class="panel"><h2>${escape(h)}</h2><p>${escape(p)}</p>${h==='Management disclosures and earnings calls'?`<div class="sources">${sources.map(([url,label])=>`<a href="${escape(url)}" target="_blank" rel="noopener">${label}</a>`).join(' · ')}</div>`:''}</section>`).join('')+
    `<section class="panel"><h2>${r.annual?'Fiscal year trends':'Quarterly trends'}</h2>${trends(r.quarters,r.annual)}${trendTable(r.quarters,r.annual)}<details><summary>View financial data and source filings</summary>${table(r.quarters)}</details></section><section class="panel"><h2>Peer comparison</h2>${peerTable(r.peers)}</section><section class="panel"><h2>${escape(r.lines.at(-1)[0])}</h2><p>${escape(r.lines.at(-1)[1])}</p></section><p class="foot">OpenAI generated this report from the available disclosures. Refer to original sources for call transcripts and consensus estimates. A dash indicates missing or non-comparable data.</p></div>`;
}
function triggerDownload(blob,name){
  const url=URL.createObjectURL(blob), link=document.createElement('a');
  link.href=url;link.download=name;link.click();
  setTimeout(()=>URL.revokeObjectURL(url),1000);
}
const trendHeaders=['Period','Revenue','Revenue change','Gross margin','Operating margin','Net margin','Diluted EPS','Free cash flow'];
function trendData(periods,annual){
  return periods.map((q,i)=>{
    const prior=periods[i-1], gap=dayGap(q.end,prior?.end);
    const valid=annual?gap>=350&&gap<=385:gap>=70&&gap<=110;
    return [q.end,money(q.revenue,q.currency),percent(valid?growth(q.revenue,prior.revenue):null),pct(ratio(gross(q),q.revenue)),pct(ratio(q.operating,q.revenue)),pct(ratio(q.income,q.revenue)),money(q.eps,q.currency,false),money(fcf(q),q.currency)];
  }).reverse();
}
function trendTable(periods,annual){
  const headers=[...trendHeaders];
  headers[2]=annual?'Revenue growth (YoY)':'Revenue growth (QoQ)';
  return `<div class="table-scroll"><table><thead><tr>${headers.map(h=>`<th>${h}</th>`).join('')}</tr></thead><tbody>${trendData(periods,annual).map(r=>`<tr>${r.map(c=>`<td>${escape(c)}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;
}
function download(r){
  const header=trendHeaders;
  const financial=trendData(r.quarters,r.annual);
  const row=x=>'| '+x.join(' | ')+' |';
  const markdown=[`# ${r.symbol} · Company Research Report\n\n${r.name} · ${r.period} · ${r.created}`,r.summary,
    '## OpenAI Earnings Analysis\n\n'+r.deep.map(([h,p])=>'### '+h+'\n\n'+p).join('\n\n'),
    ...r.lines.map(([h,p])=>`## ${h}\n\n${p}`),
    ['## Financial trends',row(header),row(header.map(()=> '---')),...financial.map(row)].join('\n'),
    ['## Peer data',...r.peers.map(p=>`- ${p.symbol} · ${p.date} · [${money(p.revenue,p.currency)}](${p.source}) · YoY ${percent(p.yoy)} · Operating margin ${pct(p.op)}`)].join('\n'),
    ['## Source filings',...(r.event?[`- [Earnings disclosure](${r.event.url})`]:[]),...r.quarters.slice().reverse().flatMap(q=>Object.entries(q.facts).map(([k,f])=>`- ${q.end} [${fields[k]||k} · ${f.tag}](${f.url})${f.additional?' · [Prior period]('+f.additional+')':''}`))].join('\n')].filter(Boolean).join('\n\n');
  triggerDownload(new Blob([markdown],{type:'text/markdown;charset=utf-8'}),`${r.symbol}-${r.period}-research.md`);
}
function poster(r){
  const canvas=document.createElement('canvas');
  canvas.width=1080;canvas.height=1920;
  const ctx=canvas.getContext('2d');
  ctx.fillStyle='#f2eef7';ctx.fillRect(0,0,1080,1920);
  ctx.fillStyle='#211a30';ctx.fillRect(0,0,1080,370);
  const text=(str,x,y,size,color='#281f36',weight=500)=>{ctx.fillStyle=color;ctx.font=`${weight} ${size}px system-ui,sans-serif`;ctx.fillText(str,x,y);};
  function wrapped(str,x,y,size,width,limit){
    ctx.font=`500 ${size}px system-ui,sans-serif`;
    const rows=[];let line='';
    for(const ch of str){
      if(ctx.measureText(line+ch).width>width&&line){rows.push(line);line='';}
      line+=ch;
    }
    if(line)rows.push(line);
    rows.slice(0,limit).forEach((v,i)=>text(v+(i===limit-1&&rows.length>limit?'…':''),x,y+i*size*1.45,size));
  }
  text('LEDGER  /  US Equity Research',65,84,31,'#d2c4ed',700);
  text(r.symbol,60,204,102,'#fff',800);
  ctx.save();ctx.beginPath();ctx.rect(60,225,960,62);ctx.clip();text(r.name,65,270,34,'#fff');ctx.restore();
  text(`${r.annual?'Fiscal year':'Fiscal quarter'} ended  ${r.period}`,65,325,27,'#d2c4ed');
  wrapped(r.summary,65,445,34,950,3);
  r.metrics.forEach(([h,v,n],i)=>{
    const x=60+(i%2)*490,y=570+Math.floor(i/2)*170;
    ctx.fillStyle=['#e0f3e9','#fff0e7','#e9eafd','#fff'][i];ctx.fillRect(x,y,470,150);
    text(h,x+22,y+36,24);text(v,x+22,y+89,42,'#281f36',750);text(n,x+22,y+126,22);
  });
  [r.lines[0],r.lines[2],r.lines.at(-1)].forEach(([h,p],i)=>{
    const y=965+i*290;
    text(h,65,y,34,'#513979',750);wrapped(p,65,y+53,28,950,5);
  });
  text('Sources: SEC EDGAR / Nasdaq / Yahoo Finance',65,1865,24,'#645a75');
  canvas.toBlob(blob=>{if(blob)triggerDownload(blob,`${r.symbol}-${r.period}-9x16.png`);},'image/png');
}
const feedRequests=new Map();
async function refreshFeed(panel, symbol, endpoint, interval){
  const controller=new AbortController();
  const active={controller,timer:null};
  feedRequests.set(endpoint,active);
  try{
    const res=await fetch('/api/'+endpoint+'/'+encodeURIComponent(symbol),{signal:controller.signal});
    const feed=await res.json();
    if(!res.ok)throw Error(feed.error||'News service unavailable');
    panel.innerHTML=`<small>${escape(feed.status)}</small>`+feed.articles.map(a=>{
      const time=new Date(a.created_at).toLocaleString('en-GB',{timeZone:'Asia/Hong_Kong'});
      const headline=escape(a.headline);
      return `<article><p>${a.url?`<a href="${escape(a.url)}" target="_blank" rel="noopener noreferrer">${headline}</a>`:headline}</p><small>${escape(a.source)} · ${escape(time)} HKT</small></article>`;
    }).join('')+(feed.articles.length||feed.failed?'':(endpoint==='filings'?'<p>No matching filings.</p>':'<p>No news available.</p>'));
  }catch(error){
    if(!controller.signal.aborted)panel.textContent=error instanceof SyntaxError?'Restart Ledger to load news.':error.message;
  }finally{
    if(panel.isConnected&&!controller.signal.aborted)active.timer=setTimeout(()=>refreshFeed(panel,symbol,endpoint,interval),interval);
  }
}

function render(){
  const target=location.hash.slice(1), page=Object.hasOwn(names,target)?target:'overview';
  $('#crumb').textContent=names[page];
  for(const a of document.querySelectorAll('nav a')){
    const active=a.dataset.page===page;
    a.classList.toggle('active',active);
    if(active)a.setAttribute('aria-current','page');else a.removeAttribute('aria-current');
  }
  data.innerHTML=page==='overview'?overview():page==='reports'?reportPage():board(page==='watch');
  for(const request of feedRequests.values()){
    clearTimeout(request.timer);
    request.controller.abort();
  }
  feedRequests.clear();
  data.querySelectorAll('[data-daily]').forEach(refreshQuote);
  if(page==='overview'&&current){

    void refreshFeed($('#company-filings'),current.symbol,'filings',600000);
    void refreshFeed($('#company-news'),current.symbol,'news',600000);
  }

}
function openCompany(c){
  current=c;status.textContent='';
  if(location.hash==='#overview')render();else location.hash='overview';
}
$('#search').addEventListener('submit',async event=>{
  event.preventDefault();
  const id=++requestId, symbol=$('#symbol').value.trim().toUpperCase();
  if(!symbol){status.textContent='Enter a ticker to search.';$('#symbol').focus();return;}
  if(index.has(symbol)){openCompany(index.get(symbol));return;}
  if(!/^[A-Z0-9][A-Z0-9.-]{0,11}$/.test(symbol)){status.textContent='Enter a valid US ticker, such as AMD or BRK.B.';return;}
  status.textContent=`Loading ${symbol}…`;
  try{
    const response=await fetch('api/company/'+encodeURIComponent(symbol),{signal:AbortSignal.timeout(25000)});
    if(!response.headers.get('content-type')?.includes('application/json')) throw Error('This ticker is outside the snapshot. Use the local server to look up additional stocks.');
    const result=await response.json();
    if(!response.ok)throw Error(result.error);
    if(id!==requestId)return;
    index.set(symbol,result);
    const tracked=read('ledger-companies-v2',{});
    if(watch.includes(symbol)){tracked[symbol]=result;save('ledger-companies-v2',tracked);}
    openCompany(result);
  }catch(error){if(id===requestId) status.textContent=error.name==='TimeoutError'?'The lookup timed out. Try again.':error.message;}
});
data.addEventListener('change',event=>{
  const {id,value,checked}=event.target;
  if(id==='show-ma'){
    showMA=checked;
    for(const panel of data.querySelectorAll('[data-daily]')){
      const entry=barCache.get(panel.dataset.daily);
      if(entry)drawDaily(panel,entry.quote);
    }
    return;
  }
  if(id==='ticker-order')tickerOrder=value;
  if(id==='sector')sector=value;
  if(id==='universe')universe=value;
  boardPage=0;


  render();
  document.getElementById(id)?.focus();
});
data.addEventListener('click',event=>{
  const button=event.target.closest('button');
  if(!button)return;
  const d=button.dataset;
  if(d.symbol){++requestId;openCompany(index.get(d.symbol));}

  if('watch' in d){
    const symbol=current.symbol;
    watch=watch.includes(symbol)?watch.filter(s=>s!==symbol):[...watch,symbol];
    save('ledger-watch',watch);
    if(!snapshots.some(c=>c.symbol===symbol)){
      const tracked=read('ledger-companies-v2',{});
      if(watch.includes(symbol))tracked[symbol]=current;else delete tracked[symbol];
      save('ledger-companies-v2',tracked);
    }
    render();data.querySelector('[data-watch]')?.focus();
  }
  if(d.boardPage!==undefined){boardPage=Number(d.boardPage);render();scrollTop();}
  if(d.analyze && index.has(d.analyze))void generateReport(d.analyze);
  if(d.report){selectedReport=d.report;render();}
  if('download' in d && reports[selectedReport])download(reports[selectedReport]);
  if('print' in d)window.print();
  if('poster' in d && reports[selectedReport]?.version===2)poster(reports[selectedReport]);
});
const trackedCompanies=read('ledger-companies-v2',{});
let strippedPrices=false;
for(const [symbol,c] of Object.entries(trackedCompanies)){
  if(Object.hasOwn(c,'prices')){delete c.prices;strippedPrices=true;}
  if(!index.has(symbol))index.set(symbol,c);
}
if(strippedPrices)save('ledger-companies-v2',trackedCompanies);
selectedReport=Object.values(reports).sort((a,b)=>b.created.localeCompare(a.created))[0]?.symbol||'';
function scrollTop(){ window.scrollTo(0,0); }
window.addEventListener('hashchange',()=>{sector='';boardPage=0;render();scrollTop();});

render();
