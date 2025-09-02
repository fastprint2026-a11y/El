// PRO client-side analytics
const API_BASE = 'https://fapi.binance.com';
const TOP_N = 50;
const KLINES_LIMIT = 250; // moderate
const RATE_DELAY_MS = 120; // small delay between klines requests to be gentle with API

const tableBody = document.querySelector('#table tbody');
const logEl = document.getElementById('log');
const refreshBtn = document.getElementById('refreshBtn');
const tfSelect = document.getElementById('tfSelect');

refreshBtn.addEventListener('click', () => runAll());
tfSelect.addEventListener('change', () => runAll());

async function runAll(){
  setLog('Mengambil daftar ticker 24h dari Binance Futures...');
  tableBody.innerHTML = '';
  try{
    const res = await fetch(API_BASE + '/fapi/v1/ticker/24hr');
    if(!res.ok) throw new Error('Gagal ambil ticker: '+res.status);
    const all = await res.json();
    const usdt = all.filter(d => d.symbol && d.symbol.endsWith('USDT'));
    usdt.forEach(d => d._quoteVolumeNum = parseFloat(d.quoteVolume || 0) || 0);
    usdt.sort((a,b)=>b._quoteVolumeNum - a._quoteVolumeNum);
    const top = usdt.slice(0, TOP_N);
    setLog('Top ' + TOP_N + ' terpilih. Mengambil klines per-symbol (harap tunggu)...');
    let i = 0;
    for(const s of top){
      i++;
      addRowPlaceholder(i, s.symbol, s.lastPrice, s.priceChangePercent);
      // small delay every request
      await sleep(RATE_DELAY_MS);
      computeAndFillRow(i, s, tfSelect.value).catch(err=>{
        console.error('err compute', s.symbol, err);
        updateRowError(i, s.symbol);
      });
    }
    setLog('Selesai.');
  }catch(err){
    console.error(err);
    setLog('Gagal: ' + err.message);
  }
}

function addRowPlaceholder(rank, symbol, price, change){
  const tr = document.createElement('tr');
  tr.id = 'r-' + rank;
  tr.innerHTML = `<td>${rank}</td><td>${symbol}</td><td>${formatNum(price)}</td><td style="color:${parseFloat(change)>=0?'green':'red'}">${formatNum(change)}%</td><td>—</td><td class="reason">Mengambil data...</td>`;
  tableBody.appendChild(tr);
}

function updateRowError(rank, symbol){
  const tr = document.getElementById('r-' + rank);
  if(!tr) return;
  tr.children[4].innerText = 'ERROR';
  tr.children[5].innerText = 'Gagal ambil data historis';
}

async function computeAndFillRow(rank, tickerObj, interval){
  // fetch klines
  const symbol = tickerObj.symbol;
  const url = API_BASE + '/fapi/v1/klines?symbol='+symbol+'&interval='+interval+'&limit='+KLINES_LIMIT;
  const r = await fetch(url);
  if(!r.ok) throw new Error('klines status ' + r.status);
  const k = await r.json();
  // k format: [ [openTime, open, high, low, close, vol, ...], ... ]
  const candles = k.map(c => ({t:c[0], o:parseFloat(c[1]), h:parseFloat(c[2]), l:parseFloat(c[3]), c:parseFloat(c[4]), v:parseFloat(c[5])}));
  // compute indicators
  const closes = candles.map(x=>x.c);
  const ema50 = ema(closes, 50);
  const ema200 = ema(closes, 200);
  const rsi14 = rsi(closes, 14);
  const macdRes = macd(closes);
  const bb = bollinger(closes, 20, 2);
  const fib = fibonacciLevels(candles.slice(-100)); // last 100 candles
  // decide signal
  const price = closes[closes.length-1];
  const signalObj = decideSignal({price, ema50, ema200, rsi14, macdRes, bb, fib, candles});
  // update UI row
  const tr = document.getElementById('r-' + rank);
  if(!tr) return;
  tr.children[2].innerText = formatNum(price);
  tr.children[4].innerHTML = `<span class="${signalObj.signal==='LONG'?'signal-long':signalObj.signal==='SHORT'?'signal-short':'signal-wait'}">${signalObj.signal}</span>`;
  tr.children[5].innerHTML = `<div class="reason">${signalObj.reason}</div>`;
}

function decideSignal({price, ema50, ema200, rsi14, macdRes, bb, fib, candles}){
  // basic rules with weights
  let score = 0;
  const reasons = [];
  // EMA cross
  const lastEma50 = ema50[ema50.length-1];
  const prevEma50 = ema50[ema50.length-2]||lastEma50;
  const lastEma200 = ema200[ema200.length-1];
  const prevEma200 = ema200[ema200.length-2]||lastEma200;
  if(lastEma50 > lastEma200) { score += 2; reasons.push('EMA50 di atas EMA200'); }
  else if(lastEma50 < lastEma200) { score -= 2; reasons.push('EMA50 di bawah EMA200'); }
  // Golden/Death cross check (crossover in last candle)
  if(prevEma50 <= prevEma200 && lastEma50 > lastEma200) { score += 3; reasons.push('Golden Cross terdeteksi'); }
  if(prevEma50 >= prevEma200 && lastEma50 < lastEma200) { score -= 3; reasons.push('Death Cross terdeteksi'); }
  // MACD histogram
  const macdh = macdRes.hist[macdRes.hist.length-1] || 0;
  if(macdh > 0) { score += 1; reasons.push('MACD bullish'); } else { score -= 1; reasons.push('MACD bearish'); }
  // RSI extremes
  const lastRsi = rsi14[rsi14.length-1]||50;
  if(lastRsi < 30) { score += 1; reasons.push('RSI oversold'); }
  if(lastRsi > 70) { score -= 1; reasons.push('RSI overbought'); }
  // Bollinger proximity
  const [upper, middle, lower] = [bb.upper[bb.upper.length-1], bb.middle[bb.middle.length-1], bb.lower[bb.lower.length-1]];
  if(price > upper) { score -= 1; reasons.push('Harga di atas upper BB (kemungkinan koreksi)'); }
  if(price < lower) { score += 1; reasons.push('Harga di bawah lower BB (kemungkinan rebound)'); }
  // Fibonacci proximity (support/resistance)
  // if price near 38.2/50/61.8 levels, add reason
  const nearFib = fib.levels.find(l => Math.abs(price - l.level) / price < 0.008); // within 0.8%
  if(nearFib) { reasons.push('Dekat level Fibonacci ' + nearFib.label); }
  // Volume spike: compare last vol vs avg vol
  const vols = candles.map(x=>x.v);
  const avgVol = avg(vols.slice(-50));
  const lastVol = vols[vols.length-1] || 0;
  if(lastVol > avgVol * 2.5) { score += 1; reasons.push('Volume spike'); }

  // final signal mapping
  let signal = 'WAIT';
  if(score >= 3) signal = 'LONG';
  else if(score <= -3) signal = 'SHORT';
  else signal = 'WAIT';

  return {signal, reason: reasons.join(' • ') || 'Tidak ada konfirmasi kuat'};
}

/* ---------- Indicators ---------- */
function sma(arr, period){
  const res = [];
  for(let i=0;i<arr.length;i++){
    if(i+1 < period) { res.push(null); continue; }
    const slice = arr.slice(i+1-period, i+1);
    res.push(avg(slice));
  }
  return res;
}
function ema(arr, period){
  const res = [];
  const k = 2/(period+1);
  let prev = arr.slice(0,period).reduce((a,b)=>a+b,0)/period;
  for(let i=0;i<arr.length;i++){
    const v = arr[i];
    if(i < period-1) { res.push(null); continue; }
    if(i === period-1) { res[i]=prev; continue; }
    prev = v * k + prev*(1-k);
    res.push(prev);
  }
  return res;
}
function rsi(arr, period=14){
  const res = [];
  let gains=0, losses=0;
  for(let i=0;i<arr.length;i++){
    if(i===0){ res.push(null); continue; }
    const change = arr[i]-arr[i-1];
    const gain = Math.max(0, change);
    const loss = Math.max(0, -change);
    if(i<=period){
      gains += gain; losses += loss;
      res.push(null);
      if(i===period){
        let avgGain = gains/period; let avgLoss = losses/period;
        res[res.length-1] = 100 - (100/(1 + (avgGain/(avgLoss||1e-9))));
      }
      continue;
    }
    // subsequent using Wilder smoothing
    let prevAvgGain = res[res.length-1] ? null : null;
    // We'll compute using typical method:
    // compute avg gain/loss by iterating separately
    // Simpler approach: compute RSI for each window (slower) for clarity
    const slice = arr.slice(Math.max(0,i-period), i+1);
    let g=0,l=0;
    for(let j=1;j<slice.length;j++){ const d=slice[j]-slice[j-1]; if(d>0) g+=d; else l+=-d; }
    const avgG = g/period; const avgL = l/period;
    const rs = avgG/(avgL||1e-9);
    res.push(100 - (100/(1+rs)));
  }
  return res;
}
function macd(arr, fast=12, slow=26, signal=9){
  const emaFast = ema(arr, fast);
  const emaSlow = ema(arr, slow);
  const macdLine = arr.map((v,i)=> (emaFast[i] && emaSlow[i]) ? emaFast[i]-emaSlow[i] : null);
  const signalLine = ema(macdLine.map(v=>v||0), signal);
  const hist = macdLine.map((v,i)=> (v!==null && signalLine[i]!==null) ? v - signalLine[i] : 0);
  return {macdLine, signalLine, hist};
}
function bollinger(arr, period=20, mult=2){
  const middle = sma(arr, period);
  const upper = []; const lower = [];
  for(let i=0;i<arr.length;i++){
    if(i+1 < period){ upper.push(null); lower.push(null); continue; }
    const slice = arr.slice(i+1-period, i+1);
    const m = avg(slice);
    const sd = Math.sqrt(avg(slice.map(x=>Math.pow(x-m,2))));
    upper.push(m + mult*sd);
    lower.push(m - mult*sd);
  }
  return {upper, middle, lower};
}
function fibonacciLevels(candles){
  // compute recent swing high/low over these candles
  const highs = candles.map(c=>c.h);
  const lows = candles.map(c=>c.l);
  const high = Math.max(...highs);
  const low = Math.min(...lows);
  const levels = [
    {label:'0.0', level: high},
    {label:'23.6', level: high - (high-low)*0.236},
    {label:'38.2', level: high - (high-low)*0.382},
    {label:'50.0', level: high - (high-low)*0.5},
    {label:'61.8', level: high - (high-low)*0.618},
    {label:'100', level: low}
  ];
  return {high, low, levels};
}

/* ---------- Utils ---------- */
function avg(a){ if(!a.length) return 0; return a.reduce((s,x)=>s+(x||0),0)/a.length; }
function formatNum(n){ if(n===null || n===undefined) return '-'; if(typeof n==='number') return n.toLocaleString(undefined, {maximumFractionDigits:8}); return n; }
function sleep(ms){ return new Promise(r=>setTimeout(r,ms)); }
function setLog(t){ logEl.innerText = t; }

// Run on load
runAll();
