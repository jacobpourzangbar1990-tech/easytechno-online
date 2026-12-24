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
 get(_,p){if(p==="length")return keys().length;if(p==="key")return i=>keys()[i]??null;if(p==="getItem")return k=>localStorage.getItem(prefix+String(k));if(p==="setItem")return (k,v)=>{k=String(k);v=String(v);const before=localStorage.getItem(prefix+k);localStorage.setItem(prefix+k,v);if(before!==v&&canSync(k))schedulePending();};if(p==="removeItem")return k=>{k=String(k);const before=localStorage.getItem(prefix+k);localStorage.removeItem(prefix+k);if(before!==null&&canSync(k))schedulePending();};if(p==="clear")return ()=>keys().forEach(k=>localStorage.removeItem(prefix+k));if(typeof p==="string")return localStorage.getItem(prefix+p);},
 set(_,p,v){storage.setItem(String(p),v);return true;},ownKeys(){return keys();},getOwnPropertyDescriptor(){return {configurable:true,enumerable:true};}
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
function setMeta(){const raw=JSON.stringify({revision,digest:syncedDigest,lastSyncAt,fingerprints:baseline});localStorage.setItem(metaKey(),raw);if(localStorage.getItem(metaKey())!==raw)throw Error("ثبت نسخه همگام‌شده تأیید نشد.");}
async function apply(p,previous=null){validate(p);const old=previous??await snapshot(), incoming=p.documents.map(d=>({...d,blob:new Blob([unb64(d.data)],{type:d.type||"application/octet-stream"})}));incoming.forEach(d=>delete d.data);
try{for(const k of keys().filter(canSync))storage.removeItem(k);for(const [k,v] of Object.entries(p.storage))storage.setItem(k,v);await replaceDocs(incoming);}catch(e){try{for(const k of keys().filter(canSync))storage.removeItem(k);for(const [k,v] of Object.entries(old.storage))storage.setItem(k,v);}catch{}throw Error("بارگذاری روی این دستگاه ممکن نشد. نسخه سرور سالم است. "+e.message);}}
async function raw(path,opts={},token){
 if(navigator.onLine===false)throw offlineError();
 const controller=new AbortController(),timeout=setTimeout(()=>controller.abort(),opts.method==='POST'?90000:25000);
 try{
 const res=await fetch(base+path,{...opts,cache:'no-store',signal:controller.signal,headers:{apikey:cfg.publishableKey,Accept:"application/json","Content-Type":"application/json",...(token?{Authorization:"Bearer "+token}:{}),...(opts.headers||{})}});
 if(!res.ok){const e=Error("ارتباط با سرویس برقرار نشد (HTTP "+res.status+")");e.status=res.status;throw e;}return res.status===204?null:await res.json();
 }finally{clearTimeout(timeout);}
}
async function auth(email,password){const r=await raw("/auth/v1/token?grant_type=password",{method:"POST",body:JSON.stringify({email,password})});if(!r.access_token||!r.user?.id)throw Error("ورود تأیید نشد");session=r;session.until=Date.now()+Number(r.expires_in||3600)*1000;return r;}
async function api(path,opts){
 if(!session)throw Error("وارد حساب شوید");if(navigator.onLine===false)throw offlineError();
 if(needsAuth)throw Error("برای ارسال تغییرات دوباره آنلاین وارد شوید.");
 if(!session.access_token||Date.now()>session.until-60000){
  if(!session.refresh_token){needsAuth=true;updateOfflineUi();throw Error("برای همگام‌سازی دوباره آنلاین وارد شوید.");}
  try{
   const expected=session.user.id,r=await raw("/auth/v1/token?grant_type=refresh_token",{method:"POST",body:JSON.stringify({refresh_token:session.refresh_token})});
   if(!r.access_token||r.user?.id!==expected){needsAuth=true;throw Error("حساب نشست آنلاین تأیید نشد.");}
   session={...session,...r,until:Date.now()+Number(r.expires_in||3600)*1000};await updateOfflineCredential();
  }catch(e){if([400,401,403].includes(e.status))needsAuth=true;updateOfflineUi();throw e;}
 }
 try{return await raw(path,opts,session.access_token);}catch(e){if([401,403].includes(e.status)){needsAuth=true;updateOfflineUi();}throw e;}
}
async function cloud(){const r=await api("/rest/v1/easytechno_state?select=revision,payload,updated_at&id=eq.1",{cache:"no-store"});return r[0]||null;}
// A normal sync checks only the version, rather than downloading all records and documents.
async function cloudRevision(){const r=await api("/rest/v1/easytechno_state?select=revision&id=eq.1",{cache:"no-store"});return r[0]||null;}
async function commit(p,checkpoint=false){
 validate(p);const d=await digest(p),expected=revision;
 writePending({expected,digest:d,kind:checkpoint?'restore':'sync',at:new Date().toISOString()});
 const result=await api("/rest/v1/rpc/easytechno_save",{method:"POST",body:JSON.stringify({p_expected:expected,p_payload:p,p_checkpoint:checkpoint})});
 const rr=Number(result?.[0]?.new_revision);if(!Number.isSafeInteger(rr)||rr!==expected+1)throw Error("ذخیره تأیید نشد.");
 await acknowledge(p,rr,d);msg("همگام‌سازی شد • نسخه "+revision,"good");
}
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
 dashboard.src="dashboard.html?v=offline1";
}
function showConflict(reason){conflicted=true;$("conflict").hidden=false;$("conflictText").textContent=reason;msg("همگام‌سازی متوقف شد؛ ابتدا اختلاف نسخه را حل کنید.","error");updateOfflineUi();}
async function refresh(force=false,duringRestore=false){
 if(busy||(!duringRestore&&restoring)||!session||!opened)return false;
 if(conflicted||needsAuth||navigator.onLine===false){
  if(navigator.onLine===false){knownOffline=true;if(!conflicted)msg("آفلاین؛ تغییرات محلی محفوظ‌اند.");}
  await inspectPending();return false;
 }
 busy=true;updateOfflineUi();
 try{
  msg("در حال بررسی اطلاعات مشترک…");
  const writeStart=writeGeneration;const [p,remote]=await Promise.all([snapshot(),cloudRevision()]);
  let resnapshot=false,d=await digest(p),rr=Number(remote?.revision||0);knownOffline=false;
  if(rr!==revision){
   const full=await cloud();
   // An exact snapshot or the immediately acknowledged attempt may be confirmed safely.
   if(!(await reconcileRemote(p,d,full))){
    showConflict(d!==syncedDigest?"این دستگاه و سرور هر دو تغییر کرده‌اند. تغییرات دستگاه محفوظ است؛ پیش از انتخاب نسخه دیگر، پشتیبان رمزگذاری‌شده بگیرید.":"نسخه جدیدتری در دستگاه دیگر ثبت شده است. بدون تأیید شما جایگزین نمی‌شود.");
    await inspectPending(p,d);return false;
   }
   // The user may have edited again since the earlier commit attempt. Take a fresh snapshot.
   const latest=await snapshot(),latestHash=await digest(latest);
   if(latestHash!==syncedDigest){await commit(latest);resnapshot=true;}else msg("همگام • نسخه "+revision,"good");
  }else if(d!==syncedDigest||force&&revision===0){await commit(p);resnapshot=true;}
  else{
   const pending=readPending(); // same server revision confirms no earlier write happened.
   if(pending&&pending.expected===rr)clearPending();
   if(!baseline)await acknowledge(p,revision,d);else{lastSyncAt=new Date().toISOString();setMeta();dirtyCount=0;}msg("همگام • نسخه "+revision,"good");
  }
  if(resnapshot||writeStart!==writeGeneration)await inspectPending();else updateOfflineUi();return true;
 }catch(e){
  knownOffline=networkError(e);
  if(needsAuth)msg("ارتباط حساب منقضی شده است؛ تغییرات محلی محفوظ‌اند. دوباره آنلاین وارد شوید.","error");
  else if(knownOffline)msg("آفلاین؛ تغییرات روی دستگاه ذخیره می‌شوند.");
  else msg("همگام‌سازی تأیید نشد؛ تغییرات محلی محفوظ‌اند. "+e.message,"error");
  await inspectPending();return false;
 }finally{busy=false;updateOfflineUi();}
}
async function init(){
 const meta=readMeta(),known=!!(meta&&Number.isSafeInteger(meta.revision)&&meta.revision>=0&&/^[a-f0-9]{64}$/.test(meta.digest));
 const [first,local]=await Promise.all([known?cloudRevision():cloud(),snapshot()]);const hash=await digest(local);
 if(known){revision=meta.revision;syncedDigest=meta.digest;baseline=meta.fingerprints||null;lastSyncAt=meta.lastSyncAt||null;
  if(Number(first?.revision||0)===meta.revision){
   frame(true);
   if(hash!==meta.digest){msg("در حال ارسال تغییرات ثبت‌نشده دستگاه…");await refresh();return;}
   await acknowledge(local,revision,hash);msg("همگام • نسخه "+revision,"good");return;
  }
 }
 const remote=known?await cloud():first;
 if(known&&remote&&await reconcileRemote(local,hash,remote)){
  frame(true);if(hash!==syncedDigest){msg("در حال ارسال تغییرات بعدی دستگاه…");await refresh();}else msg("همگام • نسخه "+revision,"good");return;
 }
 if(known&&hash!==meta.digest){
  frame(true);showConflict("در این دستگاه تغییرات ارسال‌نشده وجود دارد و نسخه ابری جدیدتر است. اطلاعات محلی محفوظ است؛ پیش از بارگذاری نسخه ابری پشتیبان بگیرید.");return;
 }
 if(remote){
  const payload=validate(remote.payload),remoteHash=await digest(payload);
  if(hash!==remoteHash)await apply(payload,local);
  await acknowledge(payload,Number(remote.revision),remoteHash);
 }else if(Object.keys(local.storage).length||local.documents.length){
  frame(true);showConflict("اطلاعات محلی بدون سابقه همگام‌سازی پیدا شد. قبل از ادامه، پشتیبان بگیرید.");return;
 }else await acknowledge(local,0,hash);
 frame(true);msg(remote?"همگام • نسخه "+revision:"پایگاه داده آماده است؛ برای انتقال فایل قدیمی، بازیابی را انتخاب کنید.","good");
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
 if(navigator.onLine===false||knownOffline||needsAuth)return alert("بازیابی نسخه مشترک به اتصال آنلاین نیاز دارد. پشتیبان‌گیری در آفلاین ممکن است.");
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
// The local passphrase protects the saved refresh credential, not ordinary localStorage.
// Only an authenticated user can enable offline access; never sync this device profile.
const OFFLINE_KEY='easytechno-device-offline-v1';
let offlineKey=null,offlineProfile=null,needsAuth=false,knownOffline=false,localMode=false,lastSyncAt=null,baseline=null,dirtyTimer=null,dirtyGeneration=0,writeGeneration=0,dirtyCount=null;
const pendingKey=()=>prefix+'__pendingCommit';
function readPending(){try{return JSON.parse(localStorage.getItem(pendingKey())||'null');}catch{return null;}}
function clearPending(){try{localStorage.removeItem(pendingKey());}catch{}}
function writePending(entry){const raw=JSON.stringify(entry);localStorage.setItem(pendingKey(),raw);if(localStorage.getItem(pendingKey())!==raw)throw Error('ثبت وضعیت ارسال ممکن نشد.');}
function networkError(err){return navigator.onLine===false||err?.name==='TypeError'||err?.name==='AbortError'||err?.code==='ET_OFFLINE';}
function offlineError(){const e=Error('اتصال اینترنت در دسترس نیست.');e.code='ET_OFFLINE';return e;}
function getProfile(){
 try{const p=JSON.parse(localStorage.getItem(OFFLINE_KEY)||'null');if(p?.version===1&&typeof p.userId==='string'&&p.userId.length>0&&typeof p.salt==='string'&&typeof p.iv==='string'&&typeof p.cipher==='string')return p;}catch{}
 return null;
}
const bytes64=a=>{let s='';for(const b of new Uint8Array(a))s+=String.fromCharCode(b);return btoa(s);};
async function deviceKey(pass,salt){const key=await crypto.subtle.importKey('raw',enc.encode(pass),'PBKDF2',false,['deriveKey']);return crypto.subtle.deriveKey({name:'PBKDF2',hash:'SHA-256',salt,iterations:600000},key,{name:'AES-GCM',length:256},false,['encrypt','decrypt']);}
const aad=id=>enc.encode('EasyTechno offline v1|'+location.origin+'|'+id);
async function sealProfile(userId,salt,key,token){
 const iv=crypto.getRandomValues(new Uint8Array(12)),plain=enc.encode(JSON.stringify({version:1,userId,refreshToken:token||''}));
 const cipher=await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:aad(userId)},key,plain);
 return {version:1,userId,salt:bytes64(salt),iv:bytes64(iv),cipher:bytes64(cipher)};
}
async function openProfile(p,pass){
 const salt=unb64(p.salt),iv=unb64(p.iv);if(salt.length!==16||iv.length!==12)throw Error('اطلاعات ورود آفلاین نامعتبر است.');
 const key=await deviceKey(pass,salt);
 let plain;try{plain=await crypto.subtle.decrypt({name:'AES-GCM',iv,additionalData:aad(p.userId)},key,unb64(p.cipher));}catch{throw Error('رمز آفلاین اشتباه است یا اطلاعات دستگاه آسیب دیده است.');}
 const r=JSON.parse(dec.decode(plain));if(r.version!==1||r.userId!==p.userId||typeof r.refreshToken!=='string')throw Error('حساب آفلاین معتبر نیست.');return {key,refreshToken:r.refreshToken};
}
function storeProfile(p){const v=JSON.stringify(p);localStorage.setItem(OFFLINE_KEY,v);if(localStorage.getItem(OFFLINE_KEY)!==v)throw Error('ذخیره تنظیم ورود آفلاین تأیید نشد.');offlineProfile=p;}
async function updateOfflineCredential(){
 if(!offlineKey||!offlineProfile||!session?.refresh_token||session.user?.id!==offlineProfile.userId)return;
 try{storeProfile(await sealProfile(offlineProfile.userId,unb64(offlineProfile.salt),offlineKey,session.refresh_token));}
 catch{msg('نشست آنلاین تازه شد؛ تنظیم ورود آفلاین نیاز به فعال‌سازی مجدد دارد.','error');}
}
async function hashText(t){const a=await crypto.subtle.digest('SHA-256',enc.encode(t));return Array.from(new Uint8Array(a),v=>v.toString(16).padStart(2,'0')).join('');}
async function fingerprint(p){
 const entries=[...Object.entries(p.storage).map(([k,v])=>['key:'+k,v]),...p.documents.map(d=>['doc:'+d.id,JSON.stringify({id:d.id,owner:d.owner,name:d.name,type:d.type,created:d.created,data:d.data})])];
 const out={};for(const [k,v] of entries)out[k]=await hashText(v);return out;
}
function baselineDifference(a,b){if(!a)return null;return [...new Set([...Object.keys(a),...Object.keys(b)])].filter(k=>a[k]!==b[k]).length;}
function updateOfflineUi(){
 const profile=getProfile(),enabled=!!(session&&profile?.userId===session.user?.id);
 $('offlineLoginForm').hidden=!profile;
 $('offlineManage').textContent=enabled?'تنظیم آفلاین':'فعال‌سازی آفلاین';
 $('offlineLock').hidden=!enabled;
 $('offlineReauth').hidden=!needsAuth;
 $('offlineModeText').textContent=conflicted?'اختلاف نسخه':needsAuth?'ورود آنلاین لازم است':knownOffline||navigator.onLine===false?'آفلاین · ذخیره روی دستگاه':busy?'در حال بررسی':'اتصال آنلاین';
 $('offlinePendingText').textContent=dirtyCount===null?'وضعیت تغییرات: در حال بررسی':dirtyCount===0?'تغییر ارسال‌نشده: ندارد':dirtyCount<0?'تغییرات محلی در انتظار ارسال':dirtyCount+' بخش تغییرکرده در انتظار ارسال';
 $('offlineSyncTime').textContent=lastSyncAt?'آخرین تأیید: '+new Date(lastSyncAt).toLocaleString('fa-IR-u-ca-persian-nu-latn'):'آخرین تأیید: —';
 $('restore').disabled=knownOffline||navigator.onLine===false||needsAuth;
}
async function inspectPending(p=null,d=null){
 if(!opened||!prefix)return;
 const generation=++dirtyGeneration,account=prefix;
 try{p=p||await snapshot();d=d||await digest(p);let count=d===syncedDigest?0:baselineDifference(baseline,await fingerprint(p));if(count===null)count=-1;if(generation!==dirtyGeneration||!opened||account!==prefix)return;dirtyCount=count;updateOfflineUi();}
 catch{if(generation===dirtyGeneration){dirtyCount=-1;updateOfflineUi();}}
}
function schedulePending(){
 if(!opened)return;writeGeneration++;dirtyGeneration++;dirtyCount=-1;updateOfflineUi();clearTimeout(dirtyTimer);
 dirtyTimer=setTimeout(()=>{if(opened&&!restoring)inspectPending();},800);
}
async function acknowledge(p,rr,d){
 const hash=d||await digest(p),fp=await fingerprint(p);
 revision=rr;syncedDigest=hash;baseline=fp;lastSyncAt=new Date().toISOString();
 setMeta();clearPending();knownOffline=false;needsAuth=false;dirtyCount=0;updateOfflineUi();
}
// A failed response can mean the server already committed the snapshot. Compare exact
// content and the preceding revision before acknowledging it; don't replay any invoice.
async function reconcileRemote(local,localDigest,remote){
 if(!remote?.payload||!Number.isSafeInteger(Number(remote.revision)))return false;
 const validated=validate(remote.payload),rr=Number(remote.revision),serverDigest=await digest(validated),pending=readPending();
 if(rr<revision)return false;
 const exact=serverDigest===localDigest;
 const acknowledgedAttempt=pending?.kind==='sync'&&pending.expected+1===rr&&pending.digest===serverDigest;
 if(!exact&&!acknowledgedAttempt)return false;
 await acknowledge(validated,rr,serverDigest);
 return true;
}
async function checkShell(){
 if(!('serviceWorker' in navigator)||!window.isSecureContext)throw Error('مرورگر یا اتصال HTTPS از حالت آفلاین پشتیبانی نمی‌کند.');
 await Promise.race([navigator.serviceWorker.register('./sw.js',{scope:'./',updateViaCache:'none'}),new Promise((_,reject)=>setTimeout(()=>reject(Error('آماده‌سازی فایل‌های آفلاین زمان‌بر شد؛ دوباره امتحان کنید.')),15000))]);
 const reg=await Promise.race([navigator.serviceWorker.ready,new Promise((_,reject)=>setTimeout(()=>reject(Error('دانلود فایل‌های برنامه کامل نشد. اینترنت را بررسی کنید.')),18000))]);
 const worker=reg.active;if(!worker)throw Error('فایل‌های آفلاین هنوز آماده نیستند.');
 const ok=await new Promise((resolve,reject)=>{const channel=new MessageChannel(),timer=setTimeout(()=>{channel.port1.close();reject(Error('پاسخ آماده بودن فایل‌ها دریافت نشد.'));},5000);channel.port1.onmessage=e=>{clearTimeout(timer);channel.port1.close();resolve(e.data?.ok===true);};worker.postMessage({type:'ET_SHELL_READY'},[channel.port2]);});
 if(!ok)throw Error('فایل‌های اصلی برنامه برای آفلاین دانلود نشده‌اند.');
}
function attachSession(){
 window.EasyTechnoSession={storage,dbPrefix:prefix,backup,restore:()=>{if(navigator.onLine===false||knownOffline||needsAuth)return alert('بازیابی نسخه مشترک به اتصال آنلاین نیاز دارد.');$('restoreFile').click();},dashboardReady};
}
function exposeWorkspace(){
 if(!opened)applyStartupTheme();
 $('gate').hidden=true;$('workspace').hidden=false;clearInterval(timer);timer=setInterval(()=>refresh(),15000);
 updateOfflineUi();if(opened)inspectPending();
}
async function beginOffline(pass){
 const p=getProfile();if(!p)throw Error('ابتدا در حالت آنلاین قابلیت آفلاین را فعال کنید.');
 const unlocked=await openProfile(p,pass);
 prefix='et-online:'+p.userId+':';const meta=readMeta();
 if(!meta||!Number.isSafeInteger(meta.revision)||meta.revision<0||!/^[a-f0-9]{64}$/.test(meta.digest)||!storage.getItem('productsWindows11RTL_v1'))throw Error('نسخه محلی معتبر یافت نشد؛ ابتدا با اینترنت وارد شوید.');
 await acquireTab();offlineProfile=p;offlineKey=unlocked.key;
 session={user:{id:p.userId},refresh_token:unlocked.refreshToken,access_token:null,until:0};
 revision=meta.revision;syncedDigest=meta.digest;baseline=meta.fingerprints||null;lastSyncAt=meta.lastSyncAt||null;
 localMode=true;knownOffline=navigator.onLine===false;needsAuth=!session.refresh_token;attachSession();frame(true);exposeWorkspace();
 msg('نسخه محلی باز شد؛ تغییرات روی دستگاه ذخیره می‌شوند.');if(!knownOffline&&!needsAuth)void refresh();
}
function resetSession(){
 clearInterval(timer);clearTimeout(dirtyTimer);dirtyGeneration++;frame(false);if(releaseLock){releaseLock();releaseLock=null;}delete window.EasyTechnoSession;session=null;offlineKey=null;offlineProfile=null;localMode=false;needsAuth=false;knownOffline=false;prefix='';
 $('workspace').hidden=true;$('gate').hidden=false;$('offlinePass').value='';$('password').value='';$('conflict').hidden=true;conflicted=false;updateOfflineUi();
}
function openDeviceDialog(){const p=getProfile(),enabled=p?.userId===session?.user?.id;
 $('deviceDialogTitle').textContent=enabled?'تنظیم ورود آفلاین':'فعال‌سازی حالت آفلاین';
 $('devicePassword').value='';$('deviceRepeat').value='';$('deviceStatus').textContent='';
 $('deviceDisable').hidden=!enabled;$('deviceForm').hidden=false;$('deviceDialog').showModal();
}
async function enableDevice(pass){
 if(pass.length<12)throw Error('رمز محلی مستقل باید حداقل 12 نویسه داشته باشد.');
 if(!session?.user?.id||navigator.onLine===false||knownOffline||needsAuth||conflicted)throw Error('فعال‌سازی اولیه به ورود آنلاین و همگام‌سازی موفق نیاز دارد.');
 const prior=getProfile();if(prior&&prior.userId!==session.user.id&&!confirm('ورود آفلاین دستگاه برای حساب قبلی غیرفعال و با حساب فعلی جایگزین شود؟'))throw Error('عملیات لغو شد.');
 await checkShell();
 if(!(await refresh(true)))throw Error('ابتدا همگام‌سازی موفق را انجام دهید.');
 if(!session.refresh_token)throw Error('نشست آنلاین تأیید نشد؛ یک بار با اینترنت وارد شوید.');
 const salt=crypto.getRandomValues(new Uint8Array(16)),key=await deviceKey(pass,salt);
 storeProfile(await sealProfile(session.user.id,salt,key,session.refresh_token));offlineKey=key;
 try{await navigator.storage?.persist?.();}catch{}
 updateOfflineUi();
}
async function reauthenticate(email,password){
 if(!session?.user?.id||navigator.onLine===false)throw Error('برای ورود مجدد به اینترنت وصل شوید.');
 const id=session.user.id,r=await raw('/auth/v1/token?grant_type=password',{method:'POST',body:JSON.stringify({email,password})});
 if(!r.access_token||r.user?.id!==id)throw Error('برای حفظ اطلاعات محلی، فقط همان حساب قبلی مجاز است.');
 session={...r,until:Date.now()+Number(r.expires_in||3600)*1000};needsAuth=false;knownOffline=false;
 await updateOfflineCredential();updateOfflineUi();await refresh(true);
}
function initDeviceUi(){
 $('offlineManage').onclick=openDeviceDialog;
 $('deviceClose').onclick=()=>$('deviceDialog').close();
 $('deviceDisable').onclick=()=>{if(confirm('ورود آفلاین غیرفعال شود؟ اطلاعات محلی حذف نمی‌شوند؛ برای ورود دوباره اینترنت لازم است.')){localStorage.removeItem(OFFLINE_KEY);offlineProfile=null;offlineKey=null;$('deviceDialog').close();updateOfflineUi();}};
 $('deviceForm').onsubmit=async e=>{e.preventDefault();const p=$('devicePassword').value,q=$('deviceRepeat').value;if(p!==q){$('deviceStatus').textContent='تکرار رمز یکسان نیست.';return;}$('deviceEnable').disabled=true;$('deviceStatus').textContent='در حال آماده‌سازی نسخه آفلاین…';try{await enableDevice(p);$('deviceDialog').close();alert('حالت آفلاین روی این دستگاه فعال شد. رمز محلی را به خاطر بسپارید.');}catch(err){$('deviceStatus').textContent=err.message;}finally{$('deviceEnable').disabled=false;$('devicePassword').value='';$('deviceRepeat').value='';}};
 $('offlineLoginForm').onsubmit=async e=>{e.preventDefault();if(session)return;const pass=$('offlinePass').value;$('offlineSignIn').disabled=true;$('signIn').disabled=true;$('loginMessage').textContent='';try{await beginOffline(pass);}catch(err){if(!opened){if(releaseLock){releaseLock();releaseLock=null;}session=null;offlineKey=null;offlineProfile=null;prefix='';delete window.EasyTechnoSession;}$('loginMessage').textContent=err.message;}finally{$('offlinePass').value='';$('offlineSignIn').disabled=false;$('signIn').disabled=false;}};
 $('offlineLock').onclick=()=>{if(busy||restoring)return alert('صبر کنید تا عملیات فعلی پایان یابد.');if(!getProfile())return;if(confirm('برنامه قفل شود؟ اطلاعات و تغییرات محلی روی این دستگاه باقی می‌مانند.'))resetSession();};
 $('offlineReauth').onclick=()=>{$('reauthEmail').value='';$('reauthPassword').value='';$('reauthStatus').textContent='';$('reauthDialog').showModal();};
 $('reauthClose').onclick=()=>$('reauthDialog').close();
 $('reauthForm').onsubmit=async e=>{e.preventDefault();$('reauthSubmit').disabled=true;try{await reauthenticate($('reauthEmail').value.trim(),$('reauthPassword').value);$('reauthDialog').close();}catch(err){$('reauthStatus').textContent=err.message;}finally{$('reauthSubmit').disabled=false;$('reauthPassword').value='';}};
 window.addEventListener('offline',()=>{knownOffline=true;if(opened){msg('آفلاین؛ تغییرات روی این دستگاه ذخیره می‌شوند.');inspectPending();}updateOfflineUi();});
 window.addEventListener('online',()=>{knownOffline=false;updateOfflineUi();if(opened)void refresh(true);});
 updateOfflineUi();
 if('serviceWorker' in navigator&&window.isSecureContext)navigator.serviceWorker.register('./sw.js',{scope:'./',updateViaCache:'none'}).catch(()=>{});
}

$("login").addEventListener("submit",async e=>{
 e.preventDefault();if(!ready()){$("loginMessage").textContent="ابتدا پیکربندی Supabase را مطابق راهنما انجام دهید.";return;}
 if(session)return;$("signIn").disabled=true;$("offlineSignIn").disabled=true;$("loginMessage").textContent="";
 try{
  const r=await auth($("email").value.trim(),$("password").value);$("password").value="";prefix="et-online:"+r.user.id+":";
  await acquireTab();attachSession();$("signIn").textContent="در حال آماده‌سازی برنامه…";await init();exposeWorkspace();
 }catch(e){if(opened)frame(false);if(releaseLock){releaseLock();releaseLock=null;}session=null;prefix="";delete window.EasyTechnoSession;$("gate").hidden=false;$("workspace").hidden=true;$("loginMessage").textContent=(networkError(e)?"ارتباط اینترنت برقرار نشد. اگر آفلاین فعال است از ورود محلی استفاده کنید. ":"ورود یا بارگذاری اطلاعات مشترک ممکن نشد. ")+e.message;updateOfflineUi();}
 finally{$("password").value="";$("signIn").disabled=false;$("offlineSignIn").disabled=false;$("signIn").textContent="ورود امن";}
});
$("sync").onclick=()=>refresh(true);$("backup").onclick=backup;$("restore").onclick=()=>{if(navigator.onLine===false||knownOffline||needsAuth)return alert("بازیابی به اینترنت نیاز دارد.");$("restoreFile").click();};$("restoreFile").onchange=e=>restore([...e.target.files]);$("saveConflict").onclick=backup;
$("loadCloud").onclick=async()=>{
 if(busy||restoring||needsAuth||navigator.onLine===false||!confirm("اطلاعات ارسال‌نشده این دستگاه با نسخه ابری جایگزین می‌شوند. ابتدا از تغییرات مهم پشتیبان رمزگذاری‌شده بگیرید. ادامه؟"))return;
 busy=true;const wasOpen=opened;$("dashboard").inert=true;
 try{const r=await cloud();frame(false);if(r){const p=validate(r.payload);await apply(p);await acknowledge(p,Number(r.revision));}else{const p={format:"easytechno-cloud-v1",storage:{},documents:[]};await apply(p);await acknowledge(p,0);}conflicted=false;$("conflict").hidden=true;frame(true);msg("نسخه سرور بارگذاری شد.","good");}
 catch(e){if(wasOpen&&!opened)frame(true);msg(e.message,"error");}finally{busy=false;$("dashboard").inert=false;updateOfflineUi();}
};
$("logout").onclick=async()=>{
 if(busy||restoring)return alert("لطفاً صبر کنید.");$("dashboard").inert=true;
 try{
  if(!(await refresh())||conflicted||await digest(await snapshot())!==syncedDigest)return alert("تغییرات محلی هنوز تأیید نشده‌اند. برای خروج موقت از «قفل دستگاه» استفاده کنید.");
  if(!confirm("خروج و پاکسازی نسخه محلی این حساب؟ اطلاعات تأییدشده در سرور باقی می‌ماند؛ برای آفلاین باید دوباره فعال‌سازی کنید."))return;
  const profile=getProfile();clearInterval(timer);frame(false);
  try{await replaceDocs([]);for(const k of keys())storage.removeItem(k);if(profile?.userId===session.user.id)localStorage.removeItem(OFFLINE_KEY);}catch(e){alert("خروج انجام می‌شود اما حافظه محلی کامل پاک نشده است.");}
  resetSession();
 }catch(e){alert(e.message);}finally{$("dashboard").inert=false;}
};
window.addEventListener("beforeunload",e=>{if(session&&opened&&(restoring||!getProfile()&&dirtyCount!==0)){e.preventDefault();e.returnValue="";}});
document.addEventListener("visibilitychange",()=>{if(!document.hidden&&opened)refresh();});
initDeviceUi();
