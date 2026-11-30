/* =====================================================================
   آزمون‌های رگرسیون «پیگیری بازبینی عمیق» (شاخه‌ی hark/followup-fixes)
   اجرا:  node tests/followup.test.mjs

   هر بخش یکی از موارد باقی‌مانده‌ی بازبینی PR #16 را قفل می‌کند:
   الف) گرم‌شدن خط سیگنال MACD (app.js و indicator-worker.js یکسان)
   ب) 429 بدون هدر CORS که در مرورگر فقط «خطای شبکه» است
   ج) حجم نامعتبر در priceVolumeSeries = null (نه صفر)
   د) اعتبارسنجی/ترمیم OHLC در rowsToCandles
   هـ) عقب‌ماندن یک‌چرخه‌ای نمودار ۷ روزه در رفرش زمان‌دار (بدون شکستن بازپخش)
   و) سلول «نصف بسته‌شده» در تاریخچه‌ی شورت
   ===================================================================== */
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import {boot as harnessBoot, makeStorage, settled, els, DEFAULT_EXPORTS} from './harness.mjs';
import {market} from './fixtures.mjs';

const EXTRA='MACD,SIGNAL_EMA,EMA,loadAndDrawChart,shortHistStatus,SHORT_STATUS';
const wait=ms=>new Promise(r=>setTimeout(r,ms));
function start(o={}){
  const store=o.store||makeStorage();
  return harnessBoot({coins:o.coins||market(o.kind||'riskon'), store, network:o.network||{},
    fng:{data:[{value:'55',value_classification:'Greed'}]},
    hooks:o.hooks||{ohlc:()=>[], chart:()=>({prices:[],total_volumes:[]})},
    exportsList:DEFAULT_EXPORTS+','+EXTRA});
}
function workerFns(){
  const src=readFileSync(new URL('../indicator-worker.js',import.meta.url),'utf8');
  const posted=[]; const ctx={self:{postMessage:m=>posted.push(m)}};
  vm.createContext(ctx);
  vm.runInContext(src+';globalThis.__w={ema,macd,signalEma,onmessage:self.onmessage};',ctx);
  return {...ctx.__w, posted};
}
function walk(n,seed=1,start=100){
  let s=seed>>>0; const r=()=>{ s=(s*1664525+1013904223)>>>0; return s/4294967296; };
  const a=[start]; for(let i=1;i<n;i++) a.push(a[i-1]*(1+(r()-0.5)*0.02)); return a;
}
const close=(a,b,eps=1e-9)=>Math.abs(a-b)<=eps*Math.max(1,Math.abs(a),Math.abs(b));
const results=[];
function test(name,fn){ results.push([name,fn]); }

/* ---------------- الف) MACD ---------------- */
test('MACD: خط سیگنال تا ۹ مقدار MACD null است و با SMA همان ۹ مقدار شروع می‌شود', async ()=>{
  const {api}=start(); await settled(api);
  const p=walk(120,3);
  const {macd,signal,hist}=api.MACD(p);
  const first=macd.findIndex(v=>v!=null);
  assert.equal(first,25,'MACD باید از اندیس ۲۵ (EMA26) شروع شود');
  for(let i=0;i<first+8;i++){ assert.equal(signal[i],null,`سیگنال در اندیس ${i} پیش از گرم‌شدن مقدار داشت`); assert.equal(hist[i],null); }
  const seed=macd.slice(first,first+9).reduce((s,v)=>s+v,0)/9;
  assert.ok(close(signal[first+8],seed),'نقطه‌ی شروع سیگنال باید SMA نخستین ۹ مقدار MACD باشد');
  const k=2/10;
  for(let i=first+9;i<p.length;i++) assert.ok(close(signal[i],macd[i]*k+signal[i-1]*(1-k)),`بازگشت EMA در اندیس ${i} شکست`);
  /* رگرسیون مستقیم باگ قدیمی: سیگنال در اولین کندل MACD برابر خود MACD و هیستوگرام صفر بود */
  assert.equal(hist[first],null,'هیستوگرام در اولین مقدار MACD نباید صفرِ ساختگی باشد');
});
test('MACD: SIGNAL_EMA با null میانی پیش از گرم‌شدن از نو شمارش می‌کند و NaN تولید نمی‌کند', async ()=>{
  const {api}=start(); await settled(api);
  const m=[null,1,2,3,null,1,1,1,1,1,1,1,1,1,2,NaN,3];
  const s=api.SIGNAL_EMA(m,9);
  assert.equal(s.slice(0,13).every(v=>v==null),true,'شمارش ۹ مقدار پیوسته باید پس از null ریست شود');
  assert.equal(s[13],1); assert.ok(close(s[14],2*0.2+1*0.8));
  assert.equal(s[15],null,'NaN خروجی نمی‌گیرد'); assert.ok(Number.isFinite(s[16]));
  assert.ok(s.every(v=>v===null||Number.isFinite(v)));
});
test('MACD: indicator-worker.js دقیقاً همان MACD/سیگنال app.js را می‌دهد', async ()=>{
  const {api}=start(); await settled(api);
  const W=workerFns();
  for(const [n,seed] of [[60,1],[90,2],[168,3],[400,9]]){
    const p=walk(n,seed), a=api.MACD(p), b=W.macd(p);
    for(const key of ['macd','signal','hist']){
      const x=a[key], y=b[key==='signal'?'signal':key];
      assert.equal(x.length,y.length);
      x.forEach((v,i)=>{ if(v==null) assert.equal(y[i],null,`${key}[${i}] در worker مقدار دارد`); else assert.ok(close(v,y[i]),`${key}[${i}] ناهمسان: ${v} ≠ ${y[i]}`); });
    }
  }
  /* و خروجی پیام worker همان سیگنال گرم‌شده را دارد */
  const p=walk(80,5); W.onmessage({data:{id:1,series:[p]}});
  const res=W.posted[0].result[0];
  assert.equal(res.signal.slice(0,33).every(v=>v==null),true);
  assert.ok(close(res.signal[33], res.macd.slice(25,34).reduce((s,v)=>s+v,0)/9));
});

/* ---------------- ب) 429 بدون CORS ---------------- */
test('MarketData: خطای شبکه‌ی CoinGecko پس از پاسخ موفق = «احتمالاً 429»؛ بقیه‌ی حالت‌ها نه', async ()=>{
  const MD=(await import('../market-data.js')).default;
  let t=1_000_000; const CG='https://api.coingecko.com/api/v3/coins/x/ohlc';
  const ok={ok:true,status:200,json:async()=>[1]};
  const typeErr=()=>{ throw new TypeError('Failed to fetch'); };
  let impl=async()=>ok;
  MD.setEnv({now:()=>t, fetchImpl:(...a)=>impl(...a)});
  try{
    MD.resetNet();
    /* اولین خطا بدون هیچ موفقیت قبلی: ممکن است واقعاً آفلاین باشیم ⇒ مشکوک نیست */
    impl=async()=>typeErr();
    let r=await MD.getJSON(CG); assert.equal(r.__error,true); assert.notEqual(r.suspected429,true,'خطای اول بدون سابقه نباید 429 فرض شود');
    /* خطای هم‌زمان در همان چرخه (درخواست موازی) دوباره شمرده نمی‌شود */
    t+=2000; r=await MD.getJSON(CG); assert.notEqual(r.suspected429,true,'دو درخواست موازی یک «تکرار» نیستند');
    /* تکرار در چرخه‌ی بعد ⇒ مشکوک */
    t+=60_000; r=await MD.getJSON(CG); assert.equal(r.suspected429,true,'خطای شبکه‌ی پیاپی باید مشکوک به 429 باشد');
    assert.equal(MD.isRateLimited(r),true);

    /* موفقیت شمارنده را صفر می‌کند؛ خطای بلافاصله بعد از موفقیت ⇒ مشکوک */
    MD.resetNet(); impl=async()=>ok; await MD.getJSON(CG);
    t+=30_000; impl=async()=>typeErr(); r=await MD.getJSON(CG);
    assert.equal(r.suspected429,true,'افت ناگهانی پس از پاسخ موفق الگوی 429 بدون CORS است');
    /* ولی اگر آخرین موفقیت قدیمی (> ۵ دقیقه) باشد و خطا اولین باشد ⇒ نه */
    MD.resetNet(); impl=async()=>ok; await MD.getJSON(CG);
    t+=MD.NET.SUSPECT_WINDOW+1000; impl=async()=>typeErr(); r=await MD.getJSON(CG);
    assert.notEqual(r.suspected429,true);

    /* timeout/Abort هرگز 429 نیست */
    MD.resetNet(); impl=async()=>ok; await MD.getJSON(CG); t+=1000;
    impl=async()=>{ const e=new Error('aborted'); e.name='AbortError'; throw e; };
    r=await MD.getJSON(CG); assert.notEqual(r.suspected429,true,'timeout نباید 429 فرض شود');
    /* دامنه‌ی دیگر (alternative.me) هرگز */
    impl=async()=>ok; await MD.getJSON(CG); t+=1000; impl=async()=>typeErr();
    r=await MD.getJSON('https://api.alternative.me/fng/?limit=1'); assert.notEqual(r.suspected429,true,'فقط CoinGecko');
    /* پاسخ HTTP (حتی 500) یعنی سرور در دسترس است: شمارنده صفر می‌شود */
    MD.resetNet(); impl=async()=>typeErr(); await MD.getJSON(CG); t+=60_000;
    impl=async()=>({ok:false,status:500}); r=await MD.getJSON(CG); assert.equal(r.status,500); assert.notEqual(r.suspected429,true);
    t+=60_000; impl=async()=>typeErr(); r=await MD.getJSON(CG); assert.notEqual(r.suspected429,true,'پس از پاسخ HTTP شمارش از نو');
    /* مرورگر آفلاین ⇒ هرگز */
    MD.resetNet(); impl=async()=>ok; await MD.getJSON(CG); t+=1000;
    const prevNav=Object.getOwnPropertyDescriptor(globalThis,'navigator');
    Object.defineProperty(globalThis,'navigator',{value:{onLine:false},configurable:true});
    try{ impl=async()=>typeErr(); r=await MD.getJSON(CG); assert.notEqual(r.suspected429,true,'navigator.onLine=false یعنی آفلاین واقعی'); }
    finally{ if(prevNav) Object.defineProperty(globalThis,'navigator',prevNav); else delete globalThis.navigator; }
    /* 429 واقعی همچنان شناخته می‌شود */
    assert.equal(MD.isRateLimited({__error:true,status:429}),true);
    assert.equal(MD.isRateLimited({__error:true,status:0}),false);
  }finally{ MD.resetNet(); MD.setEnv({now:()=>Date.now(), fetchImpl:null}); }
});
test('غنی‌سازی: 429 بدون CORS (TypeError پس از موفقیت) همان پس‌روی 429 را می‌گیرد و ارز خطاکار نمی‌شود', async ()=>{
  const {api,store}=start(); await settled(api); await wait(30);
  const MD=api.MarketData;
  MD.resetBudget(); MD.clearQueue(); MD.resetNet();
  /* یک پاسخ موفق CoinGecko ثبت شود (مثل واکشی اصلی بازار چند ثانیه قبل) */
  MD.noteNet('https://api.coingecko.com/api/v3/coins/markets','ok');
  let calls=0;
  MD.setEnv({fetchImpl:async()=>{ calls++; throw new TypeError('Failed to fetch'); }});
  await api.runEnrichment();
  assert.equal(calls,1,'پس از 429 مشکوک فراخوان دوم در همان چرخه زده شد');
  const st=MD.budgetState();
  assert.ok(st.backoff>=2,'پس‌روی نمایی برای 429 مشکوک فعال نشد');
  assert.ok(st.throttledForMs>0,'دوره‌ی توقف برای 429 مشکوک فعال نشد');
  const q=JSON.parse(store.getItem('cbmd:queue')||'[]');
  q.forEach(x=>assert.ok(!(x.f>0),`ارز ${x.id} به‌خاطر 429 مشکوک خطاکار شمرده شد`));
});
test('واکشی اصلی: TypeError از CoinGecko پس از چرخه‌ی موفق ⇒ mon.backoff دو برابر؛ خطای عادی ⇒ نه', async ()=>{
  const {api,sandbox,network}=start(); await settled(api); await wait(30);
  assert.equal(api.mon.backoff,1);
  const realFetch=sandbox.fetch;
  sandbox.fetch=async url=>{ if(String(url).includes('api.coingecko.com')) throw new TypeError('Failed to fetch'); return realFetch(url); };
  await api.loadAll(false);
  assert.equal(api.mon.backoff,2,'429 بدون CORS پس از واکشی موفق باید پس‌روی بگیرد');
  assert.ok(api.MarketData.budgetState().backoff>=2,'سهمیه‌ی مشترک غنی‌سازی هم باید پس‌روی بگیرد');
  /* کنترل: خطای غیرشبکه‌ای (هارنس: Error ساده) پس‌روی نمی‌دهد */
  sandbox.fetch=realFetch; await api.loadAll(false); assert.equal(api.mon.backoff,1,'موفقیت پس‌روی را صفر می‌کند');
  network.fail=true; await api.loadAll(false);
  assert.equal(api.mon.backoff,1,'خطای عادی نباید 429 فرض شود');
  network.fail=false;
});

/* ---------------- ج) حجم نامعتبر = null ---------------- */
test('priceVolumeSeries: حجم نامعتبر null می‌شود (نه ۰) و Analytics آن را نادیده می‌گیرد', async ()=>{
  const MD=(await import('../market-data.js')).default;
  const A=(await import('../analytics.js')).default;
  const prices=[], vols=[];
  for(let i=0;i<60;i++){ prices.push([i*36e5, 100+Math.sin(i)]); vols.push([i*36e5, 1000+(i%5)*10]); }
  vols[10]=[10*36e5,null]; vols[20]=[20*36e5,-5]; vols[30]=[30*36e5,'x']; vols[40]='bad';
  const s=MD.priceVolumeSeries({prices,total_volumes:vols});
  assert.equal(s.p.length,60);
  [10,20,30,40].forEach(i=>assert.equal(s.v[i],null,`حجم نامعتبر اندیس ${i} باید null باشد`));
  assert.equal(s.v.filter(v=>v===0).length,0,'هیچ صفر ساختگی نباید وارد سری شود');
  const hourly=A.candlesFromSeries(s.p,s.v,s.t);
  assert.equal(hourly.filter(c=>c[5]===null).length,4);
  /* volumeZ/ratio با null همان نتیجه‌ی حذف آن کندل‌ها را می‌دهد (صفر میانگین را پایین می‌کشید) */
  const clean=hourly.filter(c=>Number.isFinite(c[5]));
  assert.equal(A.volumeZ(hourly,48),A.volumeZ(clean,48));
  assert.equal(A.volumeRatio(hourly,48),A.volumeRatio(clean,48));
  const zeroed=hourly.map(c=>c[5]===null?[...c.slice(0,5),0]:c);
  assert.notEqual(A.volumeZ(zeroed,48),A.volumeZ(hourly,48),'آزمون باید تفاوت رفتار صفر و null را نشان دهد');
  [A.mfi(hourly,14),A.cmf(hourly,20),A.obv(hourly)].forEach(arr=>assert.ok(arr.every(v=>v===null||Number.isFinite(v)),'NaN نباید تولید شود'));
});
test('deriveMarketData: سری بی‌حجم تأیید حجم نمی‌دهد و کیفیت داده را «کامل» نشان نمی‌دهد', async ()=>{
  const {api}=start(); await settled(api);
  const c=api.state.coins.find(x=>x.a.ok);
  const p=walk(72,4), cs=[];
  for(let i=0;i<40;i++){ const o=100+i, cl=101+i; cs.push([i*4*36e5,o,cl+1,o-1,cl]); }
  const coin={...c, md:{at:Date.now(), ohlc:cs, series:{p, v:p.map(()=>null), t:p.map((_,i)=>i*36e5)}}};
  delete coin._mdDerived;
  const d=api.deriveMarketData(coin);
  assert.equal(d.volZ,null,'بدون حجم معتبر، volZ باید null باشد (تأیید حجم ممکن نیست)');
  assert.equal(d.volRatioH,null);
  assert.equal(d.candles1h,0);
  assert.equal(d.mdQuality,'partial','سری بی‌حجم نباید کیفیت را «full» کند');
});

/* ---------------- د) OHLC ---------------- */
test('rowsToCandles: ناسازگاری کوچک ترمیم، ناسازگاری بزرگ حذف، خروجی همیشه سازگار', async ()=>{
  const MD=(await import('../market-data.js')).default;
  const rows=[];
  for(let i=0;i<40;i++) rows.push([1e12+i*144e5, 100+i, 102+i, 98+i, 101+i]);
  rows.push([1e12+40*144e5, 100, 100.9, 99, 101]);     // high کمی زیر close (٪۰٫۱) ⇒ ترمیم
  rows.push([1e12+41*144e5, 100, 103, 100.2, 101]);    // low کمی بالای open (٪۰٫۲) ⇒ ترمیم
  rows.push([1e12+42*144e5, 100, 90, 85, 101]);        // high خیلی زیر close ⇒ حذف
  rows.push([1e12+43*144e5, 100, 120, 110, 101]);      // low خیلی بالای open ⇒ حذف
  rows.push([1e12+44*144e5, 100, Infinity, 99, 101]);  // ناپایان ⇒ حذف
  rows.push([1e12+45*144e5, 100, 101, 0, 100.5]);      // low صفر ⇒ حذف
  rows.push([1e12+3*144e5, 1, 1, 1, 1]);               // زمان تکراری ⇒ حذف
  rows.push([1e12-144e5, 99, 100, 98, 99.5]);          // نامرتب ⇒ مرتب
  const cs=MD.rowsToCandles(rows);
  assert.equal(cs.length,43);
  for(let i=0;i<cs.length;i++){
    const [t,o,h,l,c]=cs[i];
    assert.ok([t,o,h,l,c].every(Number.isFinite) && o>0&&h>0&&l>0&&c>0);
    assert.ok(l<=Math.min(o,c) && h>=Math.max(o,c), `کندل ${i} ناسازگار ماند: ${cs[i]}`);
    if(i) assert.ok(t>cs[i-1][0],'ترتیب زمانی صعودی و بدون تکرار');
  }
  const rep1=cs.find(x=>x[0]===1e12+40*144e5); assert.equal(rep1[2],101,'high تا max(open,close) ترمیم شود');
  const rep2=cs.find(x=>x[0]===1e12+41*144e5); assert.equal(rep2[3],100,'low تا min(open,close) ترمیم شود');
  assert.equal(cs.find(x=>x[0]===1e12+3*144e5)[1],103,'نخستین ردیف یک زمان حفظ شود');
  assert.equal(cs[0][0],1e12-144e5);
});

/* ---------------- هـ) نمودار ۷ روزه ---------------- */
test('مودال: رفرش زمان‌دار نمودار ۷ روزه را با قیمت‌های همین چرخه می‌کشد، ولی بازپخش را نمی‌شکند', async ()=>{
  const {api,sandbox}=start(); await settled(api); await wait(30);
  const c=api.state.coins.find(x=>x.a.ok && x.a.prices?.length>=48);
  await api.openModal(c.id);
  const draws=[], orig=sandbox.drawMain;
  sandbox.drawMain=(prices,times)=>{ draws.push(prices); return orig(prices,times); };
  try{
    const P0=api.state.modalCoin.a.prices;
    const nextCycle=()=>{ const P=P0.map((v,i)=>v*(1+0.001*(i%3))); api.state.coins=api.state.coins.map(x=>x.id===c.id?{...x,a:{...x.a,prices:P}}:x); return P; };
    const P1=nextCycle();
    draws.length=0; api.refreshModal();
    assert.equal(draws.length,1); assert.equal(draws[0],P1,'نمودار ۷ روزه یک چرخه عقب ماند (قیمت‌های قبلی رسم شد)');

    /* بازپخش فعالِ همین ارز: سری منجمد بازپخش حفظ می‌شود */
    api.state.replay={kind:'long',id:c.id,rec:{side:'long',tp1:P1[0]*2,stop:P1[0]/2,t0:0,t1:1},prices:P1,times:P1.map((_,i)=>i),lo:2,hi:20,i:5,speed:1,on:false};
    const P2=nextCycle();
    draws.length=0; api.refreshModal();
    assert.equal(draws.length,1); assert.equal(draws[0],P1,'در بازپخش، سری بازپخش نباید زیر پایش عوض شود');
    assert.equal(api.state.replay.i,5);
    /* بستن بازپخش ⇒ بازگشت به سری تازه */
    draws.length=0; api.stopReplay();
    assert.equal(draws.at(-1),P2,'پس از بستن بازپخش باید سری تازه رسم شود');
    /* تایم‌فریم بلند: همان رفتار قبلی (رسم دوباره‌ی سری کش‌شده) */
    api.state.tf=30; draws.length=0; api.refreshModal();
    assert.equal(draws.length,1); assert.equal(draws[0],P2,'در تایم‌فریم غیر ۷ روزه mainMeta بازکشی می‌شود');
  }finally{ sandbox.drawMain=orig; api.state.tf=7; }
});

/* ---------------- و) سلول نصف بسته‌شده ---------------- */
test('تاریخچه‌ی شورت: رکورد فعالِ نیمه‌بسته برچسب «نصف بسته‌شده» و بازده تا الان می‌گیرد', async ()=>{
  const {api}=start(); await settled(api); await wait(30);
  const half={id:'x',sym:'xyz',status:'active',half:'tp1',fill:100,last:95,realized1:2.5,entry:100,stop:100,tp1:95,ladder:true};
  const h=api.shortHistStatus(half);
  assert.ok(h.includes(api.SHORT_STATUS.half),'برچسب «نصف بسته‌شده» نیامد');
  assert.match(h,/\+5\.00% تا الان/,'بازده ترکیبی = realized1 + نصف بازده باقی‌مانده');
  const plain=api.shortHistStatus({...half,half:undefined});
  assert.equal(plain,api.SHORT_STATUS.active); assert.doesNotMatch(plain,/تا الان/);
  assert.match(api.shortHistStatus({...half,status:'half'}),/تا الان/,'رکورد قدیمی با status=half هم پشتیبانی شود');
  assert.doesNotMatch(api.shortHistStatus({...half,last:null}),/تا الان|NaN/);
  assert.equal(api.shortHistStatus({...half,status:'win',ret:4}),api.SHORT_STATUS.win,'رکورد بسته برچسب خودش را دارد');
  /* یکپارچه: همان مسیری که موتور واقعاً می‌سازد (advance ⇒ half ولی status=active) */
  const r={id:'eng',sym:'eng',status:'active',ladder:true,fill:100,entry:100,entryHi:101,stop:105,tp1:95,tp2:90,opened:Date.now(),created:Date.now(),peak:100,trough:100,last:100};
  assert.equal(api.ShortEngine.advance(r,94.5,Date.now()),'half');
  assert.equal(r.status,'active'); assert.equal(r.half,'tp1');
  r.last=96;
  api.shorts.records.push(r); api.renderShorts();
  assert.match(els.get('#shortHistory').innerHTML,/تا الان/,'سلول نیمه‌بسته در جدول واقعی دیده نشد');
  assert.doesNotMatch(els.get('#shortHistory').innerHTML,/NaN|undefined/);
});

/* ------------------------- اجرا ------------------------- */
let pass=0, fail=0;
for(const [name,fn] of results){
  try{ await fn(); console.log(`  ✅ ${name}`); pass++; }
  catch(e){ console.log(`  ❌ ${name}\n     ${String(e.stack||e.message).split('\n').slice(0,5).join('\n     ')}`); fail++; }
}
console.log(`\n${pass} آزمون موفق، ${fail} آزمون ناموفق (از ${results.length})`);
process.exit(fail?1:0);
