/* =====================================================================
   آزمون‌های رگرسیون «بازبینی عمیق» (شاخه‌ی hark/deep-review)
   اجرا:  node tests/deep-review.test.mjs

   هر آزمون یک نقصِ برطرف‌شده را قفل می‌کند؛ اگر کسی آن را برگرداند،
   همین‌جا می‌شکند. همه با همان app.js واقعی و DOM ساختگیِ هارنس اجرا می‌شوند.
   ===================================================================== */
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import {boot as harnessBoot, makeStorage, settled, els, DEFAULT_EXPORTS} from './harness.mjs';
import {market} from './fixtures.mjs';

const EXTRA='loadAndDrawChart,chartRows,dueOnVisible,trapModalFocus,csvSafe,syncViewUI';
const wait=ms=>new Promise(r=>setTimeout(r,ms));
function start(o={}){
  const store=o.store||makeStorage();
  if(o.seed) Object.entries(o.seed).forEach(([k,v])=>store.setItem(k,v));
  return harnessBoot({coins:o.coins||market(o.kind||'riskon'), store, network:o.network||{},
    fng:{data:[{value:'62',value_classification:'Greed'}]},
    hooks:o.hooks||{ohlc:()=>[], chart:()=>({prices:[],total_volumes:[]})},
    exportsList:DEFAULT_EXPORTS+','+EXTRA});
}
const results=[];
function test(name,fn){ results.push([name,fn]); }

/* ---------- ۱) Service Worker: نصب پوسته از کش HTTP عبور می‌کند ---------- */
test('SW: پوسته‌ی نسخه‌ی تازه با cache:reload نصب می‌شود (نه از کش HTTP)', async ()=>{
  const src=readFileSync(new URL('../sw.js',import.meta.url),'utf8');
  const listeners={}; let added=null;
  class Request{ constructor(u,o={}){ this.url=u; this.cache=o.cache; } }
  const sandbox={ Request, URL, location:{origin:'https://x'}, Response:{error:()=>null},
    caches:{ open:async()=>({ addAll:async list=>{ added=list; } }), keys:async()=>[] },
    self:{ addEventListener:(t,f)=>{ listeners[t]=f; }, skipWaiting:()=>{}, clients:{claim:()=>{}} } };
  vm.createContext(sandbox); vm.runInContext(src, sandbox);
  let p; listeners.install({ waitUntil:x=>{ p=x; } }); await p;
  assert.ok(Array.isArray(added) && added.length>=8, 'addAll صدا زده نشد');
  added.forEach(r=>assert.equal(r.cache,'reload', `${r.url ?? r} بدون cache:reload کش شد — امکان پوسته‌ی مخلوط`));
});

/* ---------- ۲) مودال: مسابقه‌ی تایم‌فریم بلند و پاسخ خراب ---------- */
test('مودال: پاسخ دیررسِ تایم‌فریم بلند روی نمودار ارز دیگری رسم نمی‌شود', async ()=>{
  let release; const gateP=new Promise(r=>{ release=r; });
  const rows=Array.from({length:40},(_,i)=>[1700000000000+i*36e5, 100+i]);
  const {api,sandbox}=start({hooks:{ohlc:()=>[], chart:async()=>{ await gateP; return {prices:rows,total_volumes:[]}; }}});
  await settled(api); await wait(30);
  const [a,b]=api.state.coins.filter(c=>c.a.ok);
  await api.openModal(a.id);
  const draws=[]; const orig=sandbox.drawMain;
  sandbox.drawMain=(prices,times)=>{ draws.push(prices); return orig(prices,times); };
  api.state.tf=30;
  const pending=api.loadAndDrawChart();          // درخواست ۳۰ روزه برای ارز «الف»
  await api.openModal(b.id);                     // کاربر پیش از پاسخ سراغ ارز «ب» رفت
  draws.length=0;
  release(); await pending;
  assert.equal(draws.length,0,'پاسخ کهنه‌ی ارز الف روی نمودار ارز ب رسم شد');
  assert.equal(api.state.modalCoin.id,b.id);
  assert.equal(api.state.tf,7,'تایم‌فریم مودال تازه نباید عوض شود');
  assert.ok(api.state.chartCache[a.id+'_30'],'پاسخ معتبر برای استفاده‌ی بعدی کش شود');
  sandbox.drawMain=orig;
});
test('مودال: پاسخ market_chart بدون prices استثنا نمی‌دهد و به ۷ روزه برمی‌گردد', async ()=>{
  const {api}=start({hooks:{ohlc:()=>[], chart:()=>({error:'rate limited'})}});
  await settled(api); await wait(30);
  const c=api.state.coins.find(x=>x.a.ok);
  await api.openModal(c.id);
  api.state.tf=90;
  await api.loadAndDrawChart();                  // قبلاً: TypeError: Cannot read properties of undefined (reading 'map')
  assert.equal(api.state.tf,7);
  assert.equal(api.state.chartCache[c.id+'_90'],undefined,'پاسخ خراب نباید کش شود');
  assert.deepEqual([...api.chartRows({prices:[[1,2],[null,3],[2,-1],'x',[3,4]]})].map(r=>[...r]),[[1,2],[3,4]]);
});

/* ---------- ۳) غنی‌سازی: 429 پس‌روی می‌گیرد و تقصیر ارز شمرده نمی‌شود ---------- */
test('غنی‌سازی: پاسخ 429 بودجه را پس‌روی می‌دهد و ارز را خطاکار نمی‌کند', async ()=>{
  const {api,store}=start();
  await settled(api); await wait(30);
  const MD=api.MarketData;
  MD.resetBudget(); MD.clearQueue();          // خطاهای چرخه‌ی بوت (پاسخ خالی هارنس) پاک شوند
  let calls=0;
  MD.setEnv({fetchImpl:async()=>{ calls++; return {ok:false,status:429}; }});
  await api.runEnrichment();
  assert.equal(calls,1,'پس از 429 فراخوان دوم در همان چرخه زده شد');
  const st=MD.budgetState();
  assert.ok(st.backoff>=2,'پس‌روی نمایی فعال نشد');
  assert.ok(st.throttledForMs>0,'دوره‌ی توقف 429 فعال نشد');
  const q=JSON.parse(store.getItem('cbmd:queue')||'[]');
  assert.ok(q.length>0);
  q.forEach(x=>assert.ok(!(x.f>0),`ارز ${x.id} به‌خاطر 429 خطاکار شمرده شد`));
  /* خطای واقعی ارز (۵۰۰) همچنان شمرده می‌شود */
  MD.resetBudget();
  MD.setEnv({fetchImpl:async()=>({ok:false,status:500})});
  await api.runEnrichment();
  const q2=JSON.parse(store.getItem('cbmd:queue')||'[]');
  assert.ok(q2.some(x=>x.f>0),'خطای غیر 429 باید همچنان cool‌دان بگیرد');
});

/* ---------- ۴) خلاصه‌ی بازار: برچسب گستردگی با عدد خودش ---------- */
test('خلاصه‌ی بازار: سهم بالای SMA20 از R.above می‌آید، نه از گستردگی سیگنال', async ()=>{
  const {api}=start(); await settled(api); await wait(30);
  const R=api.state.regime, txt=api.buildSummary();
  assert.doesNotMatch(txt,/۲۰ روزه/,'SMA20 ساعتی است، نه ۲۰ روزه');
  assert.ok(txt.includes(`${Math.round(R.above*100)}٪ ارزها بالای SMA20`),'سهم بالای SMA20 در خلاصه نیست');
  assert.ok(txt.includes(`گستردگی سیگنال: ${Math.round(R.breadth*100)}٪`));
});

/* ---------- ۵) بازگشت به تب: داده‌ی کهنه همان لحظه تازه می‌شود ---------- */
test('بازگشت به تب: واکشی فوری فقط وقتی داده از فاصله‌ی پایش کهنه‌تر است', async ()=>{
  const {api}=start(); await settled(api); await wait(30);
  const now=Date.now();
  api.state.dataAt=now-5000; assert.equal(api.dueOnVisible(now),false,'داده‌ی تازه نباید دوباره واکشی شود');
  api.state.dataAt=now-api.mon.iv*1000-1; assert.equal(api.dueOnVisible(now),true,'داده‌ی کهنه باید فوراً تازه شود');
  api.mon.backoff=2; assert.equal(api.dueOnVisible(now),false,'در پس‌روی 429 نباید محدودیت دور زده شود');
  api.mon.backoff=1; api.mon.on=false; assert.equal(api.dueOnVisible(now),false,'پایش خاموش = بدون واکشی خودکار');
  api.mon.on=true;
});

/* ---------- ۶) حافظه‌ی نمایش: فیلتر نامعتبر و هم‌ترازی کنترل‌ها ---------- */
test('حافظه: فیلتر ناشناخته به «همه» برمی‌گردد و مرتب‌سازی ذخیره‌شده در کنترل دیده می‌شود', async ()=>{
  const {api}=start({seed:{cb_filter:'bogus', cb_sort:'rank'}}); await settled(api); await wait(30);
  assert.equal(api.state.filter,'all','فیلتر خراب فهرست را خالی می‌کرد');
  assert.ok(api.filtered().length>0);
  assert.equal(els.get('#sort').value,'rank','کنترل مرتب‌سازی با حالت بازیابی‌شده هم‌تراز نیست');
  const ok=start({seed:{cb_filter:'sbuy'}}); await settled(ok.api);
  assert.equal(ok.api.state.filter,'sbuy','فیلتر معتبر باید حفظ شود');
});

/* ---------- ۷) CSV: عدد منفی عدد می‌ماند، متن خطرناک خنثی می‌شود ---------- */
test('CSV: اعداد منفی با «\'» متن نمی‌شوند ولی فرمول در نام ارز خنثی می‌شود', async ()=>{
  const coins=market('riskon').map(c=>c.id==='solana'?{...c,name:'=HYPERLINK("http://x","y")'}:c);
  const {api,getCsv}=start({coins}); await settled(api); await wait(30);
  api.exportCSV();
  const csv=getCsv().replace(/^\uFEFF/,'');
  assert.doesNotMatch(csv,/(^|,)'-\d/m,'عدد منفی با آپاستروف به متن تبدیل شد');
  assert.match(csv,/"'=HYPERLINK/,'فرمول در نام ارز خنثی نشد');
  assert.equal(api.csvSafe(-3.21),'-3.21'); assert.equal(api.csvSafe('1e-8'),'1e-8');
  assert.equal(api.csvSafe('-cmd'),"'-cmd"); assert.equal(api.csvSafe('\tx'),"'\tx"); assert.equal(api.csvSafe('@SUM(A1)'),"'@SUM(A1)");
});

/* ---------- ۸) دسترس‌پذیری: تله‌ی فوکوس مودال ---------- */
test('مودال: Tab از آخرین کنترل به اولی و Shift+Tab از اولی به آخری می‌چرخد', async ()=>{
  const {api,sandbox}=start(); await settled(api);
  let focused=null; const mk=n=>({n, focus(){ focused=n; }});
  const first=mk('first'), last=mk('last'), mid=mk('mid');
  const box=els.get('#modal .mbox')||(sandbox.document.querySelector('#modal .mbox'));
  box.querySelectorAll=()=>[first,mid,last]; box.contains=el=>[first,mid,last].includes(el);
  let prevented=0; const ev=(shift)=>({key:'Tab',shiftKey:shift,preventDefault(){ prevented++; }});
  sandbox.document.activeElement=last; api.trapModalFocus(ev(false));
  assert.equal(focused,'first'); assert.equal(prevented,1);
  sandbox.document.activeElement=first; api.trapModalFocus(ev(true));
  assert.equal(focused,'last'); assert.equal(prevented,2);
  focused=null; sandbox.document.activeElement=mid; api.trapModalFocus(ev(false));
  assert.equal(focused,null,'Tab میانی نباید دستکاری شود'); assert.equal(prevented,2);
  sandbox.document.activeElement={n:'outside'}; api.trapModalFocus(ev(false));
  assert.equal(focused,'first','فوکوس بیرون مودال باید به داخل برگردد');
});

/* ---------- ۹) Analytics.sma: NaN/رشته کل سری را مسموم نمی‌کند ---------- */
test('Analytics.sma: مقدار نامعتبر فقط پنجره‌ی خودش را null می‌کند', async ()=>{
  const A=(await import('../analytics.js')).default;
  assert.deepEqual(A.sma([1,2,3,4],2),[null,1.5,2.5,3.5]);
  assert.deepEqual(A.sma([1,NaN,3,4,5],2),[null,null,null,3.5,4.5],'NaN باید فقط پنجره‌های شامل خودش را null کند');
  assert.deepEqual(A.sma([1,'5',3,4],2),[null,null,null,3.5],'رشته‌ی عددی نباید وارد جمع شود');
});

/* ---------- ۱۰) MarketData.cacheSet: پر شدن سهمیه ---------- */
test('MarketData.cacheSet: در پر شدن سهمیه، قدیمی‌ها حذف و ذخیره دوباره تلاش می‌شود', async ()=>{
  const MD=(await import('../market-data.js')).default;
  const m=new Map(), CAP=8;
  const storage={ get length(){ return m.size; }, key:i=>[...m.keys()][i]??null,
    getItem:k=>m.has(k)?m.get(k):null, removeItem:k=>m.delete(k),
    setItem:(k,v)=>{ if(!m.has(k)&&m.size>=CAP){ const e=new Error('QuotaExceededError'); e.name='QuotaExceededError'; throw e; } m.set(k,String(v)); } };
  let t=1000; const oldLim=MD.LIMITS.ohlc;
  MD.setEnv({storage, now:()=>t});
  MD.LIMITS.ohlc=8;
  try{
    for(let i=0;i<CAP;i++){ t+=10; MD.cacheSet('ohlc','c'+i,[i]); }
    t+=10;
    const ok=MD.cacheSet('ohlc','fresh',[42]);
    assert.equal(ok,true,'ذخیره پس از پر شدن سهمیه باید با حذف قدیمی‌ها موفق شود');
    assert.deepEqual(MD.cacheGet('ohlc','fresh',Infinity),[42]);
    assert.equal(MD.cacheGet('ohlc','c0',Infinity),null,'قدیمی‌ترین باید حذف شده باشد');
  }finally{ MD.LIMITS.ohlc=oldLim; MD.setEnv({storage:null, now:()=>Date.now()}); }
});

/* ------------------------- اجرا ------------------------- */
let pass=0, fail=0;
for(const [name,fn] of results){
  try{ await fn(); console.log(`  ✅ ${name}`); pass++; }
  catch(e){ console.log(`  ❌ ${name}\n     ${String(e.stack||e.message).split('\n').slice(0,5).join('\n     ')}`); fail++; }
}
console.log(`\n${pass} آزمون موفق، ${fail} آزمون ناموفق (از ${results.length})`);
process.exit(fail?1:0);
