"use strict";
const $=id=>document.getElementById(id);
const cfg=window.ET_CONFIG, base=String(cfg.supabaseUrl||"").replace(/\/$/,"");
let session=null, prefix="", revision=0, syncedDigest="", busy=false, conflicted=false, timer=null, opened=false, releaseLock=null, restoring=false;
const MAX=24*1024*1024, enc=new TextEncoder(),dec=new TextDecoder();
const ready=()=>/^https:\/\/[a-z0-9-]+\.supabase\.co$/.test(base)&&cfg.publishableKey&&!cfg.publishableKey.includes("YOUR-")&&!cfg.publishableKey.startsWith("sb_secret_");
const msg=(s,c="")=>{$("status").textContent=s;$("status").className=c;};
async function acquireTab(){
 if(!navigator.locks)return;
 const got=new Promise((resolve,reject)=>{navigator.locks.request(prefix+"open",{ifAvailable:true},async lock=>{if(!lock){reject(Error("برنامه در تب دیگری از همین مرورگر باز است."));return;}resolve();await new Promise(r=>releaseLock=r);}).catch(reject);});
 await got;
}
function keys(){return Array.from({length:localStorage.length},(_,i)=>localStorage.key(i)).filter(k=>k?.startsWith(prefix)).map(k=>k.slice(prefix.length)).sort();}
const storage=new Proxy({},{
 get(_,p){if(p==="length")return keys().length;if(p==="key")return i=>keys()[i]??null;if(p==="getItem")return k=>localStorage.getItem(prefix+String(k));if(p==="setItem")return (k,v)=>localStorage.setItem(prefix+String(k),String(v));if(p==="removeItem")return k=>localStorage.removeItem(prefix+String(k));if(p==="clear")return ()=>keys().forEach(k=>localStorage.removeItem(prefix+k));if(typeof p==="string")return localStorage.getItem(prefix+p);},
 set(_,p,v){localStorage.setItem(prefix+String(p),String(v));return true;},ownKeys(){return keys();},getOwnPropertyDescriptor(){return {configurable:true,enumerable:true};}
});
const canSync=k=>/^(shop|products|reminder|account)/i.test(k)&&!/^shop(?:AutoBackupConfig|FinanceArchiveLast|AccordionState)/.test(k);
const dbName=()=>prefix+"shop_original_documents_v1";
function db(){return new Promise((resolve,reject)=>{const r=indexedDB.open(dbName(),1);r.onupgradeneeded=()=>{if(!r.result.objectStoreNames.contains("documents"))r.result.createObjectStore("documents",{keyPath:"id"});};r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error);});}
async function documents(){const d=await db();return new Promise((resolve,reject)=>{const tx=d.transaction("documents","readonly"),r=tx.objectStore("documents").getAll();tx.oncomplete=()=>{d.close();resolve(r.result);};tx.onabort=tx.onerror=()=>{d.close();reject(tx.error);};});}
async function replaceDocs(rows){const d=await db();return new Promise((resolve,reject)=>{const tx=d.transaction("documents","readwrite"),s=tx.objectStore("documents");s.clear();for(const r of rows)s.put(r);tx.oncomplete=()=>{d.close();resolve();};tx.onabort=tx.onerror=()=>{d.close();reject(tx.error);};});}
function b64(blob){return new Promise((res,rej)=>{const f=new FileReader();f.onload=()=>res(String(f.result).split(",")[1]);f.onerror=()=>rej(f.error);f.readAsDataURL(blob);});}
function unb64(s){const binary=atob(s),a=new Uint8Array(binary.length);for(let i=0;i<binary.length;i++)a[i]=binary.charCodeAt(i);return a;}
async function snapshot(){const local={};for(const k of keys().filter(canSync))local[k]=storage.getItem(k);const rows=await documents(),docs=[];for(const r of rows.sort((a,b)=>String(a.id).localeCompare(String(b.id)))){if(!(r.blob instanceof Blob))throw Error("سند محلی نامعتبر است");docs.push({id:r.id,owner:r.owner,name:r.name,type:r.type,created:r.created,data:await b64(r.blob)});}return {format:"easytechno-cloud-v1",storage:local,documents:docs};}
function validate(p){if(!p||p.format!=="easytechno-cloud-v1"||!p.storage||typeof p.storage!=="object"||Array.isArray(p.storage)||!Array.isArray(p.documents))throw Error("ساختار نسخه معتبر نیست");
const ks=Object.keys(p.storage);for(const k of ks){if(!canSync(k)||typeof p.storage[k]!=="string")throw Error("کلید نامعتبر در پشتیبان");}for(const k of ["productsWindows11RTL_v1","shopCalendarReminders_v1","shopIndependentAccounts_v1"]){if(p.storage[k])JSON.parse(p.storage[k]);}
const seen=new Set();for(const d of p.documents){if(!d||!d.id||!d.owner||typeof d.data!=="string"||seen.has(String(d.id)))throw Error("سند نامعتبر یا تکراری");seen.add(String(d.id));}
if(enc.encode(JSON.stringify(p)).length>MAX)throw Error("حجم نسخه بیش از ۲۴ مگابایت است. اسناد حجیم را پیش از ادامه کاهش دهید.");return p;}
function normalize(p){const local={};for(const k of Object.keys(p.storage).sort())local[k]=p.storage[k];return {format:p.format,storage:local,documents:[...p.documents].sort((a,b)=>String(a.id).localeCompare(String(b.id))).map(d=>({id:d.id,owner:d.owner,name:d.name,type:d.type,created:d.created,data:d.data}))};}
async function digest(p){const a=await crypto.subtle.digest("SHA-256",enc.encode(JSON.stringify(normalize(p))));return Array.from(new Uint8Array(a),v=>v.toString(16).padStart(2,"0")).join("");}
const metaKey=()=>prefix+"__meta";
function readMeta(){try{return JSON.parse(localStorage.getItem(metaKey())||"null");}catch{return null;}}
function setMeta(){localStorage.setItem(metaKey(),JSON.stringify({revision,digest:syncedDigest}));}
async function apply(p,previous=null){validate(p);const old=previous??await snapshot(), incoming=p.documents.map(d=>({...d,blob:new Blob([unb64(d.data)],{type:d.type||"application/octet-stream"})}));incoming.forEach(d=>delete d.data);
try{for(const k of keys().filter(canSync))storage.removeItem(k);for(const [k,v] of Object.entries(p.storage))storage.setItem(k,v);await replaceDocs(incoming);}catch(e){try{for(const k of keys().filter(canSync))storage.removeItem(k);for(const [k,v] of Object.entries(old.storage))storage.setItem(k,v);}catch{}throw Error("بارگذاری روی این دستگاه ممکن نشد. نسخه سرور سالم است. "+e.message);}}
async function raw(path,opts={},token){const res=await fetch(base+path,{...opts,headers:{apikey:cfg.publishableKey,Accept:"application/json","Content-Type":"application/json",...(token?{Authorization:"Bearer "+token}:{}),...(opts.headers||{})}});if(!res.ok){const e=Error("ارتباط با سرویس برقرار نشد (HTTP "+res.status+")");e.status=res.status;throw e;}return res.status===204?null:res.json();}
async function auth(email,password){const r=await raw("/auth/v1/token?grant_type=password",{method:"POST",body:JSON.stringify({email,password})});if(!r.access_token||!r.user?.id)throw Error("ورود تأیید نشد");session=r;session.until=Date.now()+Number(r.expires_in||3600)*1000;return r;}
async function api(path,opts){if(!session)throw Error("وارد حساب شوید");if(Date.now()>session.until-60000){const r=await raw("/auth/v1/token?grant_type=refresh_token",{method:"POST",body:JSON.stringify({refresh_token:session.refresh_token})});session={...session,...r,until:Date.now()+Number(r.expires_in||3600)*1000};}return raw(path,opts,session.access_token);}
async function cloud(){const r=await api("/rest/v1/easytechno_state?select=revision,payload,updated_at&id=eq.1",{cache:"no-store"});return r[0]||null;}
// A normal sync checks only the version, rather than downloading all records and documents.
async function cloudRevision(){const r=await api("/rest/v1/easytechno_state?select=revision&id=eq.1",{cache:"no-store"});return r[0]||null;}
async function commit(p,checkpoint=false){validate(p);const result=await api("/rest/v1/rpc/easytechno_save",{method:"POST",body:JSON.stringify({p_expected:revision,p_payload:p,p_checkpoint:checkpoint})});if(!result?.length)throw Error("ذخیره تأیید نشد");revision=Number(result[0].new_revision);syncedDigest=await digest(p);setMeta();msg("همگام‌سازی شد • نسخه "+revision,"good");}
// Paint the authenticated shell using the same saved palette as the dashboard,
 // before making the workspace visible. No preferences or business data are modified.
function applyStartupTheme(){
 const PALETTES={
 '01':{name:'01 قرمز و نارنجی',a:'#ff4543',b:'#ff8500',fg:'#27120e',bg:'#fff4ec',bg2:'#fff9f5',panel:'#fffdfb',soft:'#ffe9db',line:'#efd8c8',text:'#302a26',muted:'#755d53'},
 '02':{name:'02 زرد عسلی و کرم',a:'#d49a23',b:'#f9c849',fg:'#2b1c08',bg:'#fff6df',bg2:'#fffaf0',panel:'#fffdf6',soft:'#fff0c8',line:'#eadbab',text:'#3a2c19',muted:'#796343'},
 '03':{name:'03 فیروزه‌ای',a:'#006f72',b:'#008475',fg:'#ffffff',bg:'#e7f8f6',bg2:'#f2fcfa',panel:'#fcfffe',soft:'#d4f3ed',line:'#b8e3dc',text:'#183839',muted:'#466d69'},
 '04':{name:'04 آبی و سرمه‌ای',a:'#174680',b:'#2069be',fg:'#ffffff',bg:'#edf5ff',bg2:'#f6faff',panel:'#ffffff',soft:'#dcecff',line:'#c7dbf1',text:'#1e314b',muted:'#536b89'},
 '05':{name:'05 بنفش و یاسی',a:'#7139b8',b:'#8650d3',fg:'#ffffff',bg:'#f5effc',bg2:'#fbf7ff',panel:'#fefcff',soft:'#eadcfb',line:'#e0d0f3',text:'#342746',muted:'#78648a'},
 '06':{name:'06 مشکی و طلایی',a:'#ee9e40',b:'#f7bf63',fg:'#23190e',bg:'#1c1e25',bg2:'#21242d',panel:'#292c36',soft:'#37313a',line:'#464652',text:'#f8f1e8',muted:'#cbbfb0'}
};
const DARK={
 '01':{a:'#ff7961',b:'#ffab60',fg:'#281510',soft:'#41303a',line:'#5e4145'},
 '02':{a:'#e5ac38',b:'#ffdb75',fg:'#2b1c08',soft:'#43382b',line:'#645440'},
 '03':{a:'#23c9bd',b:'#7be4c2',fg:'#102e2a',soft:'#233e40',line:'#405e61'},
 '04':{a:'#79b4ff',b:'#4f94f5',fg:'#11283d',soft:'#26384d',line:'#3e5370'},
 '05':{a:'#b48df6',b:'#d0b5ff',fg:'#2b1642',soft:'#3c2d50',line:'#5c4a76'},
 '06':{}
};
 const root=document.documentElement;
 const read=(key)=>{try{return JSON.parse(storage.getItem(key)||"null");}catch{return null;}};
 let dark=false;try{dark=storage.getItem("productsWindows11Theme")==="dark";}catch{}
 const mode=dark?"dark":"light", raw=read("shopEasyTechnoDesignV2"), appearance=read("productsShopTheme14AppearanceV1");
 const prefs=raw?.version===1?raw:null;
 const key=dark?(Object.hasOwn(PALETTES,prefs?.dark)?prefs.dark:"06"):(["01","02","03","04","05"].includes(prefs?.light)?prefs.light:"01");
 let p=dark?{...PALETTES["06"],...DARK[key]}:{...PALETTES[key]};
 const defaultPrimary=dark?"#ff7800":"#ff3434", oldPrimary=dark?"#ffd84d":"#1f5eff";
 let primary=appearance?.[mode]?.primary;
 if(!/^#[0-9a-f]{6}$/i.test(primary||"")||primary.toLowerCase()===oldPrimary)primary=defaultPrimary;
 const manual=prefs?prefs.manual===true:(!raw&&primary.toLowerCase()!==defaultPrimary);
 if(manual){
  const rgb=[1,3,5].map(i=>parseInt(primary.slice(i,i+2),16)/255);
  const brightness=rgb.map(v=>v<=.04045?v/12.92:Math.pow((v+.055)/1.055,2.4));
  p={...p,a:primary,b:primary,fg:(.2126*brightness[0]+.7152*brightness[1]+.0722*brightness[2])>=.179?"#000000":"#ffffff"};
 }
 let css=document.getElementById("easytechno-theme-bridge-v2");
 if(!css){
  css=document.createElement("style");css.id="easytechno-theme-bridge-v2";
  css.textContent="html[data-et-ux-theme] #workspace:not([hidden]),html[data-et-ux-theme] #workspace>iframe{background:var(--et-ux-bg)!important}html[data-et-ux-theme] #workspace>.bar{background:var(--et-ux-gradient)!important;border-color:var(--et-ux-line)!important;color:var(--et-ux-fg)!important}html[data-et-ux-theme] #workspace>.bar :is(strong,#status,#status.good,#status.error){color:var(--et-ux-fg)!important}html[data-et-ux-theme] #workspace>.bar button{background:var(--et-ux-panel)!important;color:var(--et-ux-text)!important;border-color:var(--et-ux-line)!important}";
  document.head.append(css);
 }
 root.classList.toggle("et-dashboard-dark",dark);
 root.dataset.etUxTheme="true";
 for(const [k,v] of Object.entries({bg:p.bg,gradient:"linear-gradient(110deg,"+p.a+","+p.b+")",line:p.line,fg:p.fg,panel:p.panel,text:p.text}))root.style.setProperty("--et-ux-"+k,v);
 document.querySelector('meta[name="theme-color"]')?.setAttribute("content",p.a);
}
function dashboardReady(doc){
 const dashboard=$("dashboard");
 if(!opened||dashboard.contentDocument!==doc||doc.body?.dataset.uxReady!=="true")return;
 dashboard.style.visibility="visible";
}
function frame(open){
 const dashboard=$("dashboard");
 opened=open;
 // Never paint the partially parsed legacy dashboard while late theme scripts run.
 dashboard.style.visibility="hidden";
 dashboard.onload=null;
 if(!open){dashboard.src="about:blank";return;}
 applyStartupTheme();
 dashboard.onload=()=>{
  if(!opened)return;
  try{if(dashboard.contentDocument?.URL==="about:blank")return;}catch{}
  dashboard.style.visibility="visible";
  dashboard.onload=null;
 };
 dashboard.src="dashboard.html?v=fast1";
}
function showConflict(reason){conflicted=true;$("conflict").hidden=false;$("conflictText").textContent=reason;msg("همگام‌سازی متوقف شد؛ ابتدا اختلاف نسخه را حل کنید.","error");}
async function refresh(force=false, duringRestore=false){
 if(busy||(!duringRestore&&restoring)||!session||conflicted||!opened)return false;
 busy=true;
 try{
  msg("در حال بررسی اطلاعات مشترک…");
  const [p,remote]=await Promise.all([snapshot(),cloudRevision()]);
  const d=await digest(p),changed=d!==syncedDigest,rr=Number(remote?.revision||0);
  if(rr!==revision){
   showConflict(changed?"نسخه سرور و این دستگاه هر دو تغییر کرده‌اند. ابتدا تغییرات دستگاه را دانلود کنید؛ سپس آخرین نسخه سرور را باز کنید.":"نسخه جدیدتری در دستگاه دیگر ثبت شده است. برای جلوگیری از بازنویسی، آخرین نسخه سرور را بارگذاری کنید.");
   return false;
  }
  if(changed||force&&revision===0)await commit(p);
  else msg("همگام • نسخه "+revision,"good");
  return true;
 }catch(e){
  msg("همگام‌سازی انجام نشد؛ تغییرات محلی هنوز ارسال نشده‌اند. "+e.message,"error");
  return false;
 }finally{busy=false;}
}
async function init(){
 // Only reuse a local copy after authenticating, checking its cryptographic digest
 // and verifying the server's monotonically increasing revision.
 const meta=readMeta(),known=!!(meta&&Number.isSafeInteger(meta.revision)&&meta.revision>0&&/^[a-f0-9]{64}$/.test(meta.digest));
 const [first,local]=await Promise.all([known?cloudRevision():cloud(),snapshot()]);
 const hash=await digest(local);
 if(known&&first&&Number(first.revision)===meta.revision){
  revision=meta.revision;syncedDigest=meta.digest;
  if(hash!==meta.digest){frame(true);msg("در حال ارسال تغییرات ثبت‌نشده دستگاه…");await refresh();return;}
  setMeta();frame(true);msg("همگام • نسخه "+revision,"good");return;
 }
 // A new device or a changed server revision still downloads and validates the full copy.
 const remote=known?await cloud():first;
 revision=Number(remote?.revision||0);
 syncedDigest=remote?await digest(validate(remote.payload)):hash;
 if(meta&&meta.digest!==hash){
  if(meta.revision===revision){syncedDigest=meta.digest;frame(true);msg("در حال ارسال تغییرات ثبت‌نشده دستگاه…");await refresh();return;}
  showConflict("در این دستگاه تغییرات ارسال‌نشده وجود دارد و نسخه ابری جدیدتر است. پیش از بارگذاری نسخه ابری، پشتیبان رمزگذاری‌شده این تغییرات را دریافت کنید.");return;
 }
 if(remote){
  // The account lock is held and the dashboard is not open yet. Avoid rewriting
  // identical data, and reuse the snapshot for rollback if an update is necessary.
  if(hash!==syncedDigest)await apply(remote.payload,local);
 }else if(Object.keys(local.storage).length||local.documents.length){
  showConflict("اطلاعات محلی بدون سابقه همگام‌سازی پیدا شد. قبل از ادامه، پشتیبان بگیرید.");return;
 }
 setMeta();frame(true);msg(remote?"همگام • نسخه "+revision:"پایگاه داده آماده است؛ برای انتقال فایل قدیمی، بازیابی را انتخاب کنید.","good");
}
function download(bytes,name){const url=URL.createObjectURL(new Blob([bytes],{type:"application/octet-stream"})),a=document.createElement("a");a.href=url;a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(url),2000);}
async function derive(pass,salt,usage){const k=await crypto.subtle.importKey("raw",enc.encode(pass),"PBKDF2",false,["deriveKey"]);return crypto.subtle.deriveKey({name:"PBKDF2",hash:"SHA-256",salt,iterations:600000},k,{name:"AES-GCM",length:256},false,[usage]);}
async function encrypt(payload,pass){const salt=crypto.getRandomValues(new Uint8Array(16)),iv=crypto.getRandomValues(new Uint8Array(12)),key=await derive(pass,salt,"encrypt");const gz=await new Response(new Blob([JSON.stringify(payload)]).stream().pipeThrough(new CompressionStream("gzip"))).arrayBuffer();const ct=await crypto.subtle.encrypt({name:"AES-GCM",iv,additionalData:enc.encode("ETBK1")},key,gz);return new Blob([enc.encode("ETBK1"),salt,iv,ct]);}
async function decrypt(blob,pass){const bytes=new Uint8Array(await blob.arrayBuffer());if(dec.decode(bytes.slice(0,5))!=="ETBK1"||bytes.length<49)throw Error("ساختار پشتیبان رمزگذاری‌شده معتبر نیست");const key=await derive(pass,bytes.slice(5,21),"decrypt");let plain;try{plain=await crypto.subtle.decrypt({name:"AES-GCM",iv:bytes.slice(21,33),additionalData:enc.encode("ETBK1")},key,bytes.slice(33));}catch{throw Error("رمز اشتباه است یا فایل کامل نیست");}return JSON.parse(await new Response(new Blob([plain]).stream().pipeThrough(new DecompressionStream("gzip"))).text());}
async function backup(){if(!session)return;const pass=prompt("رمز مستقل پشتیبان را وارد کنید (حداقل ۱۲ نویسه). بدون آن بازیابی ممکن نیست.");if(pass===null)return;if(pass.length<12)return alert("رمز باید حداقل ۱۲ نویسه باشد.");if(prompt("رمز پشتیبان را دوباره وارد کنید")!==pass)return alert("تکرار رمز یکسان نیست.");try{const p=validate(await snapshot());download(await encrypt(p,pass),"EasyTechno-"+new Date().toISOString().replace(/[:.]/g,"-")+".etbackup");}catch(e){alert(e.message);}}
function legacy(p){if(p.format==="easytechno-cloud-v1")return validate(p);if(p.format!=="shop-complete-with-documents"||!p.data||!Array.isArray(p.data.products)||!Array.isArray(p.data.people)||!Array.isArray(p.data.ledger)||!Array.isArray(p.data.reminders)||!Array.isArray(p.documents))throw Error("برای انتقال از فایل پشتیبان کامل JSON شامل اسناد (نسخه ۶) استفاده کنید.");const d=p.data,local={};for(const [k,v] of Object.entries(p.localSettings||{})){if(canSync(k)&&typeof v==="string")local[k]=v;}local.productsWindows11RTL_v1=JSON.stringify({...d,people:undefined,ledger:undefined});local.shopCalendarReminders_v1=JSON.stringify(d.reminders);local.shopIndependentAccounts_v1=JSON.stringify({people:d.people,ledger:d.ledger});return validate({format:"easytechno-cloud-v1",storage:local,documents:p.documents});}
async function restore(files){
 $("restoreFile").value="";
 if(!files.length||restoring)return;
 if(!session)return alert("ابتدا وارد حساب شوید.");
 if(conflicted)return alert("ابتدا اختلاف نسخه را برطرف کنید.");
 restoring=true;
 const controls=["sync","backup","restore","logout","loadCloud","saveConflict"].map($);
 const disabled=controls.map(b=>b.disabled);
 controls.forEach(b=>b.disabled=true);
 const dashboard=$("dashboard"),oldPointer=dashboard.style.pointerEvents;
 dashboard.style.pointerEvents="none";
 let ownBusy=false,closed=false,committed=false;
 try{
  // File selection triggers a visibility event on mobile. Wait for any already
  // running sync, and prevent timer/focus sync from starting another.
  const deadline=Date.now()+60000;
  while(busy){
   if(Date.now()>deadline)throw Error("همگام‌سازی طولانی شده است؛ اتصال اینترنت را بررسی و دوباره تلاش کنید.");
   await new Promise(resolve=>setTimeout(resolve,100));
  }
  if(!session||conflicted)throw Error("ابتدا اتصال یا اختلاف نسخه را برطرف کنید.");
  msg("در حال بررسی فایل پشتیبان…");
  let p;
  if(files.length===1&&files[0].name.toLowerCase().endsWith(".json")){
   p=legacy(JSON.parse(await files[0].text()));
  }else{
   const sorted=[...files].sort((a,b)=>a.name.localeCompare(b.name));
   if(sorted.length>1){
    let expected=1;const root=sorted[0].name.split(".part")[0];
    for(const f of sorted){
     if(f.name!==root+".part"+String(expected++).padStart(2,"0"))
      throw Error("همه بخش‌های یک پشتیبان را از شماره ۱ انتخاب کنید.");
    }
   }
   const pass=prompt("رمز پشتیبان رمزگذاری‌شده:");
   if(pass===null){msg("بازیابی لغو شد.");return;}
   p=legacy(await decrypt(new Blob(sorted),pass));
  }
  if(!confirm("بازیابی اطلاعات و "+p.documents.length+" سند؟ نسخه فعلی ابتدا در سرور ذخیره و سپس جایگزین می‌شود.")){
   msg("بازیابی لغو شد.");return;
  }
  if(!(await refresh(false,true)))throw Error("همگام‌سازی قبل از بازیابی تأیید نشد؛ اطلاعات قبلی تغییر نکرده است.");
  busy=true;ownBusy=true;
  const local=validate(await snapshot()),h=await digest(local);
  if(h!==syncedDigest)await commit(local);
  frame(false);closed=true;
  await commit(p,true);committed=true;
  await apply(p);
  frame(true);closed=false;
  alert("بازیابی نسخه مشترک انجام شد.");
 }catch(e){
  if(committed){
   showConflict("نسخه بازیابی‌شده در سرور ذخیره شد اما بارگذاری محلی ناموفق بود. آخرین نسخه سرور را بارگذاری کنید.");
  }else if(closed){
   frame(true);closed=false;
  }
  alert("بازیابی کامل نشد: "+e.message);
 }finally{
  if(ownBusy)busy=false;
  restoring=false;
  controls.forEach((b,i)=>b.disabled=disabled[i]);
  dashboard.style.pointerEvents=oldPointer;
  $("restoreFile").value="";
 }
}
$("login").addEventListener("submit",async e=>{e.preventDefault();if(!ready()){$("loginMessage").textContent="ابتدا پیکربندی Supabase را مطابق راهنما انجام دهید.";return;}$("signIn").disabled=true;$("loginMessage").textContent="";try{const r=await auth($("email").value.trim(),$("password").value);$("password").value="";prefix="et-online:"+r.user.id+":";await acquireTab();window.EasyTechnoSession={storage,dbPrefix:prefix,backup,restore:()=>$("restoreFile").click(),dashboardReady};$("signIn").textContent="در حال آماده‌سازی برنامه…";await init();if(!opened)applyStartupTheme();$("gate").hidden=true;$("workspace").hidden=false;timer=setInterval(()=>refresh(),15000);}catch(e){if(releaseLock)releaseLock();session=null;delete window.EasyTechnoSession;$("gate").hidden=false;$("workspace").hidden=true;$("loginMessage").textContent="ورود یا بارگذاری اطلاعات مشترک ممکن نشد. تنظیمات و حساب را بررسی کنید. "+e.message;}finally{$("signIn").disabled=false;$("signIn").textContent="ورود امن";}});
$("sync").onclick=()=>refresh(true);$("backup").onclick=backup;$("restore").onclick=()=>$("restoreFile").click();$("restoreFile").onchange=e=>restore([...e.target.files]);$("saveConflict").onclick=backup;
$("loadCloud").onclick=async()=>{if(busy||restoring||!confirm("اطلاعات ارسال‌نشده این دستگاه با نسخه ابری جایگزین می‌شود. از تغییرات مهم قبلاً پشتیبان بگیرید. ادامه؟"))return;busy=true;try{const r=await cloud();frame(false);if(r){await apply(r.payload);revision=Number(r.revision);syncedDigest=await digest(r.payload);}else{const empty={format:"easytechno-cloud-v1",storage:{},documents:[]};await apply(empty);revision=0;syncedDigest=await digest(empty);}setMeta();conflicted=false;$("conflict").hidden=true;frame(true);msg("نسخه سرور بارگذاری شد.","good");}catch(e){msg(e.message,"error");}finally{busy=false;}};
$("logout").onclick=async()=>{if(busy||restoring)return alert("لطفاً صبر کنید.");await refresh();if(conflicted||$("status").className==="error")return alert("ابتدا تغییرات ارسال‌نشده را ذخیره یا دانلود کنید.");clearInterval(timer);frame(false);
try{await replaceDocs([]);for(const k of keys())storage.removeItem(k);}catch(e){alert("خروج انجام می‌شود اما حافظه محلی کامل پاک نشده است.");}
if(releaseLock)releaseLock();delete window.EasyTechnoSession;session=null;location.reload();};
window.addEventListener("beforeunload",e=>{if(session&&opened){e.preventDefault();e.returnValue="";}});
document.addEventListener("visibilitychange",()=>{if(!document.hidden)refresh();});

