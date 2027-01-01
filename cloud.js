"use strict";
const $=id=>document.getElementById(id);
const cfg=window.ET_CONFIG, base=String(cfg.supabaseUrl||"").replace(/\/$/,"");
let session=null, prefix="", revision=0, syncedDigest="", busy=false, conflicted=false, timer=null, opened=false, releaseLock=null, restoring=false;
const mindKey="shopMindNotebookSharedV1";let mindCheckedAt=0,mindReceiveDeferred=false,mindFingerprintCache=null;
const MAX=24*1024*1024, enc=new TextEncoder(),dec=new TextDecoder();
const ready=()=>/^https:\/\/[a-z0-9-]+\.supabase\.co$/.test(base)&&cfg.publishableKey&&!cfg.publishableKey.includes("YOUR-")&&!cfg.publishableKey.startsWith("sb_secret_");
// Percentages mark the processing stages, not an invented network-byte count.
let syncProgressRun=null;
function syncProgressHide(){
 const panel=$('syncProgress');
 if(panel)panel.hidden=true;
 $('status')?.removeAttribute('data-sync-progress');
}
function syncProgressPaint(run){
 if(!run)return;
 const panel=$('syncProgress'),bar=$('syncProgressTrack'),fill=$('syncProgressFill'),number=$('syncProgressPercent'),status=$('status');
 if(!panel||!bar||!fill||!number||!status)return;
 panel.hidden=false;panel.dataset.state=run.kind;status.dataset.syncProgress=run.kind;
 number.textContent=run.value+'%';fill.style.width=run.value+'%';
 bar.setAttribute('aria-valuenow',String(run.value));
}
function syncProgressReset(){
 if(syncProgressRun)clearTimeout(syncProgressRun.timer);
 syncProgressRun=null;syncProgressHide();
}
const msg=(s,c="")=>{
 $("statusText").textContent=s;$("status").className=c;
 if(!syncProgressRun)syncProgressHide();
};
function syncProgressBegin(immediate){
 if(syncProgressRun)clearTimeout(syncProgressRun.timer);
 const run={value:10,kind:'prepare',shown:!!immediate,timer:null};
 syncProgressRun=run;
 if(immediate)syncProgressPaint(run);
 else run.timer=setTimeout(()=>{
  if(syncProgressRun!==run)return;
  run.shown=true;msg("در حال بررسی اطلاعات مشترک…");syncProgressPaint(run);
 },650);
}
function syncProgressAdvance(value,kind){
 const run=syncProgressRun;if(!run)return;
 clearTimeout(run.timer);run.value=Math.min(95,Math.max(run.value,value));run.kind=kind;run.shown=true;syncProgressPaint(run);
}
function syncProgressFinish(outcome){
 const run=syncProgressRun;if(!run)return;
 clearTimeout(run.timer);
 if(outcome==='success'){run.value=100;run.kind='success';}
 else if(outcome==='pending'){run.kind='pending';}
 else run.kind='error';
 // Avoid flashing a bar on tiny, successful revision-only polling requests.
 if(run.shown||outcome!=='success')syncProgressPaint(run);
 else if($('status')?.dataset.syncProgress!=='success')syncProgressHide();
 syncProgressRun=null;
}
async function acquireTab(){
 if(!navigator.locks)return;
 const got=new Promise((resolve,reject)=>{navigator.locks.request(prefix+"open",{ifAvailable:true},async lock=>{if(!lock){reject(Error("برنامه در تب دیگری از همین مرورگر باز است."));return;}resolve();await new Promise(r=>releaseLock=r);}).catch(reject);});
 await got;
}
// Keep the original archive payload/key on the wire. Only local storage changes.
const APPROVAL_KEY='shopInvoiceApprovals_v1';
let approvalAccount='',approvalValue=null,approvalWriting=false;
function archiveCell(account,key,mode,value,expected=undefined){
 return new Promise((resolve,reject)=>{
  const r=indexedDB.open(account+'shop_invoice_archive_v1',1);
  r.onupgradeneeded=()=>{if(!r.result.objectStoreNames.contains('kv'))r.result.createObjectStore('kv');};
  r.onerror=()=>reject(r.error||Error('فضای ذخیره امضا در دسترس نیست.'));
  r.onsuccess=()=>{
   const db=r.result;let tx,result,error;
   try{
    tx=db.transaction('kv',mode);const st=tx.objectStore('kv'),get=st.get(key);
    tx.oncomplete=()=>{db.close();resolve(result??null);};
    tx.onabort=tx.onerror=()=>{db.close();reject(error||tx.error||Error('ذخیره پایدار تأیید نشد.'));};
    get.onsuccess=()=>{
     result=get.result??null;if(mode==='readonly')return;
     if(expected!==undefined&&result!==expected){error=Error('آرشیو در تب دیگری تغییر کرده است؛ دوباره وارد شوید.');tx.abort();return;}
     if(value===null)st.delete(key);else st.put(value,key);
    };
   }catch(e){db.close();reject(e);}
  };
 });
}
function archiveRead(account,key='approval'){return archiveCell(account,key,'readonly');}
function archivePut(account,key,value,expected){return archiveCell(account,key,'readwrite',value,expected);}
function archiveLoaded(){return !!prefix&&approvalAccount===prefix;}
async function loadApprovalArchive(){
 const account=prefix,legacyKey=account+APPROVAL_KEY,legacy=localStorage.getItem(legacyKey),stored=await archiveRead(account);
 if(stored!==null)validateApprovalArchive(stored);
 if(legacy!==null)validateApprovalArchive(legacy);
 let next=stored;
 // A crash between the IDB commit and removing the legacy copy is harmless.
 if(legacy!==null){
  if(stored!==null&&stored!==legacy)throw Error('دو نسخه متفاوت از آرشیو امضا در این دستگاه پیدا شد. هر دو محفوظ هستند؛ داده‌های مرورگر را پاک نکنید و برای بازیابی راهنمایی بگیرید.');
  if(stored===null){await archivePut(account,'approval',legacy,null);next=legacy;}
  if(await archiveRead(account)!==legacy||localStorage.getItem(legacyKey)!==legacy)throw Error('انتقال امضا تأیید نشد؛ نسخه قدیمی حذف نشده است.');
  localStorage.removeItem(legacyKey);
 }
 if(account!==prefix)throw Error('حساب تغییر کرد.');
 approvalAccount=account;approvalValue=next;
 // Recover an interrupted multi-key receive before exposing any financial view.
 const journal=await archiveRead(account,'recovery');
 if(journal!==null){
  if(!Array.isArray(journal)||journal.some(x=>!Array.isArray(x)||x.length!==3||!canSync(x[0])||x.slice(1).some(v=>v!==null&&typeof v!=='string')))throw Error('نسخه نجات محلی نامعتبر است؛ اطلاعات محفوظ است.');
  for(const [k,old,incoming] of journal){const current=storage.getItem(k);if(current!==old&&current!==incoming)throw Error('اطلاعات پس از عملیات ناتمام تغییر کرده است؛ نسخه نجات حفظ شد.');}
  await restoreStorageRows(journal);
  await archivePut(account,'recovery',null);
 }
}
async function writeApproval(value,expected=approvalValue){
 if(!archiveLoaded())throw Error('آرشیو امضا هنوز آماده نیست.');
 if(approvalWriting)throw Error('ثبت امضا در حال انجام است؛ صبر کنید.');
 if(value!==null)validateApprovalArchive(value);
 const account=prefix;if(expected!==approvalValue)throw Error('آرشیو تغییر کرده است؛ دوباره تلاش کنید.');
 if(value===approvalValue)return;
 approvalWriting=true;
 try{
  if(localStorage.getItem(account+APPROVAL_KEY)!==null)throw Error('نسخه قدیمی برنامه در دستگاه دیگری از همین مرورگر باز است؛ ابتدا همه تب‌ها را ببندید.');
  await archivePut(account,'approval',value,expected);
  if(account!==prefix)throw Error('حساب تغییر کرد.');
  approvalValue=value;
  if(await archiveRead(account)!==value)throw Error('تأیید ذخیره آرشیو ممکن نشد.');
  schedulePending();
 }finally{approvalWriting=false;}
}
async function saveApprovalArchive(value,expected){
 if(!session||!opened||busy||approvalWriting||restoring||receivingShared)throw Error('همگام‌سازی یا ذخیره دیگری در حال انجام است؛ پس از پایان دوباره دکمه ذخیره امضا را بزنید.');
 await writeApproval(value,expected);
}
function keys(){
 const all=Array.from({length:localStorage.length},(_,i)=>localStorage.key(i)).filter(k=>k?.startsWith(prefix)).map(k=>k.slice(prefix.length)).filter(k=>!archiveLoaded()||k!==APPROVAL_KEY);
 if(archiveLoaded()&&approvalValue!==null)all.push(APPROVAL_KEY);
 return [...new Set(all)].sort();
}
function getSharedValue(k){return k===APPROVAL_KEY&&archiveLoaded()?approvalValue:localStorage.getItem(prefix+k);}
const storage=new Proxy({},{
 get(_,p){if(p==='length')return keys().length;if(p==='key')return i=>keys()[i]??null;if(p==='getItem')return k=>getSharedValue(String(k));
 if(p==='setItem')return (k,v)=>{k=String(k);v=String(v);if(k===APPROVAL_KEY)throw Error('ثبت آرشیو امضا نیاز به ذخیره پایدار دارد.');const before=localStorage.getItem(prefix+k);if(before===v)return;localStorage.setItem(prefix+k,v);if(canSync(k))schedulePending();};
 if(p==='removeItem')return k=>{k=String(k);if(k===APPROVAL_KEY)throw Error('حذف آرشیو امضا فقط از طریق عملیات تأییدشده مجاز است.');const before=localStorage.getItem(prefix+k);localStorage.removeItem(prefix+k);if(before!==null&&canSync(k))schedulePending();};
 if(p==='clear')return ()=>{throw Error('پاکسازی کلی از این مسیر مجاز نیست.');};
 if(typeof p==='string')return getSharedValue(p);},
 set(_,p,v){storage.setItem(String(p),v);return true;},ownKeys(){return keys();},getOwnPropertyDescriptor(){return {configurable:true,enumerable:true};}
});
async function putSharedValue(k,v){
 if(k===APPROVAL_KEY)await writeApproval(v);
 else if(v===null)storage.removeItem(k);
 else storage.setItem(k,v);
 if(storage.getItem(k)!==v)throw Error('دریافت اطلاعات مشترک تأیید نشد.');
}
function sortedWrites(rows,index){
 // Apply reductions first to free normal localStorage space without deleting unrelated keys.
 const size=v=>v===null?0:v.length;
 return [...rows].sort((a,b)=>(a[0]===APPROVAL_KEY?-1:b[0]===APPROVAL_KEY?1:(size(a[index])-size(a[index===1?2:1]))-(size(b[index])-size(b[index===1?2:1]))));
}
async function restoreStorageRows(rows){
 for(const [k,old] of sortedWrites(rows,1))if(storage.getItem(k)!==old)await putSharedValue(k,old);
}
async function patchSharedValues(changes){
 const rows=changes.map(([k,v])=>[k,storage.getItem(k),v]).filter(([,old,next])=>old!==next);
 if(!rows.length)return;
 const account=prefix;
 if(await archiveRead(account,'recovery')!==null){const e=Error('نسخه نجات قبلی هنوز نیازمند بررسی است؛ برنامه را بدون پاکسازی داده‌ها دوباره باز کنید.');e.recoveryRequired=true;throw e;}
 // Journal old and incoming values before touching normal storage. If the browser
 // closes mid-operation, the next login can roll back only known values.
 await archivePut(account,'recovery',rows);
 try{
  for(const [k,,v] of sortedWrites(rows,2))await putSharedValue(k,v);
  await archivePut(account,'recovery',null);
 }catch(e){
  try{await restoreStorageRows(rows);await archivePut(account,'recovery',null);}
  catch(rollback){const x=Error('بازگردانی محلی کامل نشد؛ نسخه نجات در مرورگر حفظ شده است. داده‌های سایت را پاک نکنید.');x.recoveryRequired=true;throw x;}
  throw e;
 }
}
const canSync=k=>/^(shop|products|reminder|account)/i.test(k)&&!/^shop(?:AutoBackupConfig|FinanceArchiveLast|AccordionState)/.test(k);
const dbName=()=>prefix+"shop_original_documents_v1";
function db(){return new Promise((resolve,reject)=>{const r=indexedDB.open(dbName(),1);r.onupgradeneeded=()=>{if(!r.result.objectStoreNames.contains("documents"))r.result.createObjectStore("documents",{keyPath:"id"});};r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error);});}
async function documents(){const d=await db();return new Promise((resolve,reject)=>{const tx=d.transaction("documents","readonly"),r=tx.objectStore("documents").getAll();tx.oncomplete=()=>{d.close();resolve(r.result);};tx.onabort=tx.onerror=()=>{d.close();reject(tx.error);};});}
async function replaceDocs(rows){const d=await db();return new Promise((resolve,reject)=>{const tx=d.transaction("documents","readwrite"),s=tx.objectStore("documents");s.clear();for(const r of rows)s.put(r);tx.oncomplete=()=>{d.close();resolve();};tx.onabort=tx.onerror=()=>{d.close();reject(tx.error);};});}
function b64(blob){return new Promise((res,rej)=>{const f=new FileReader();f.onload=()=>res(String(f.result).split(",")[1]);f.onerror=()=>rej(f.error);f.readAsDataURL(blob);});}
function unb64(s){const binary=atob(s),a=new Uint8Array(binary.length);for(let i=0;i<binary.length;i++)a[i]=binary.charCodeAt(i);return a;}
// Cache base64 only after checking the actual bytes, never merely by file name/size.
const docEncodingCache=new Map(),DOC_ENCODING_BUDGET=8*1024*1024;
let docEncodingBytes=0;
function clearSyncCaches(){docEncodingCache.clear();docEncodingBytes=0;sectionHashCache.clear();}
async function encodedDocument(row,account){
 const blob=row.blob;
 if(!(blob instanceof Blob))throw Error("سند محلی نامعتبر است");
 if(blob.size>DOC_ENCODING_BUDGET/2)return b64(blob);
 const hash=await crypto.subtle.digest("SHA-256",await blob.arrayBuffer());
 const signature=Array.from(new Uint8Array(hash),v=>v.toString(16).padStart(2,"0")).join("");
 const key=account+"|"+String(row.id),prior=docEncodingCache.get(key);
 if(prior?.signature===signature){docEncodingCache.delete(key);docEncodingCache.set(key,prior);return prior.data;}
 const data=await b64(blob);
 if(account!==prefix)return data;
 const old=docEncodingCache.get(key);if(old){docEncodingBytes-=old.data.length*2;docEncodingCache.delete(key);}
 const bytes=data.length*2;
 if(bytes<=DOC_ENCODING_BUDGET){
  while(docEncodingBytes+bytes>DOC_ENCODING_BUDGET&&docEncodingCache.size){const [id,v]=docEncodingCache.entries().next().value;docEncodingBytes-=v.data.length*2;docEncodingCache.delete(id);}
  docEncodingCache.set(key,{signature,data});docEncodingBytes+=bytes;
 }
 return data;
}
async function snapshot(autoPrivate=true){if(approvalWriting)throw Error("در حال ذخیره امضا؛ کمی صبر کنید.");const account=prefix;const local={};for(const k of keys().filter(canSync))local[k]=storage.getItem(k);const rows=await documents(),docs=[];for(const r of rows.sort((a,b)=>String(a.id).localeCompare(String(b.id)))){if(!(r.blob instanceof Blob))throw Error("سند محلی نامعتبر است");docs.push({id:r.id,owner:r.owner,name:r.name,type:r.type,created:r.created,data:await encodedDocument(r,account)});}return attachMirror({format:"easytechno-cloud-v1",storage:local,documents:docs},{auto:autoPrivate});}
function mindEnvelopeOK(raw){
 if(raw==null)return true;
 try{
  if(typeof raw!=='string'||raw.length>6000000)return false;const x=JSON.parse(raw),b64=/^[A-Za-z0-9+/]+={0,2}$/;
  return x.format==='ETMindEncrypted'&&x.version===1&&typeof x.salt==='string'&&typeof x.iv==='string'&&typeof x.cipher==='string'&&b64.test(x.salt)&&b64.test(x.iv)&&b64.test(x.cipher)&&unb64(x.salt).length===16&&unb64(x.iv).length===12&&x.cipher.length>=24&&x.cipher.length<=5500000&&x.cipher.length%4===0;
 }catch{return false;}
}
function validateApprovalArchive(raw){
 if(raw==null)return true;
 if(typeof raw!=='string'||raw.length>1800000)throw Error('حجم آرشیو تأیید نامعتبر است.');
 const rows=JSON.parse(raw),ids=new Set();
 if(!Array.isArray(rows)||rows.length>2000)throw Error('آرشیو تأیید نامعتبر است.');
 for(const r of rows){
  if(!r||typeof r.id!=='string'||!r.id||ids.has(r.id)||!['signature','sms-request','sms-reply'].includes(r.method)||!r.snapshot||!['invoice','service','quote','statement'].includes(r.snapshot.kind)||typeof r.snapshot.id!=='string'||!r.snapshot.id||!Number.isSafeInteger(r.snapshot.amount)||r.snapshot.amount<0||!Number.isFinite(Date.parse(r.at))||!/^[a-f0-9]{64}$/.test(r.hash||''))throw Error('سابقه تأیید نامعتبر است.');
  if(r.method==='signature'&&(typeof r.signer!=='string'||!r.signer.trim()||typeof r.consent!=='string'||typeof r.image!=='string'||r.image.length>160000||!/^data:image\/png;base64,[A-Za-z0-9+/]+={0,2}$/.test(r.image)))throw Error('امضای ذخیره‌شده نامعتبر است.');
  if(r.method!=='signature'&&(!/^[A-F0-9]{16}$/.test(r.ref||'')||!/^\+?\d{7,15}$/.test(r.phone||'')||r.method==='sms-reply'&&r.manual!==true))throw Error('سابقه پیامکی نامعتبر است.');
  ids.add(r.id);
 }
 return true;
}
function validate(p){if(!p||p.format!=="easytechno-cloud-v1"||!p.storage||typeof p.storage!=="object"||Array.isArray(p.storage)||!Array.isArray(p.documents))throw Error("ساختار نسخه معتبر نیست");
const ks=Object.keys(p.storage);for(const k of ks){if(!canSync(k)||typeof p.storage[k]!=="string")throw Error("کلید نامعتبر در پشتیبان");}for(const k of ["productsWindows11RTL_v1","shopCalendarReminders_v1","shopIndependentAccounts_v1"]){
 if(!(k in p.storage))continue;
 const v=JSON.parse(p.storage[k]);
 if(k==="productsWindows11RTL_v1"){
  if(!v||typeof v!=="object"||!Array.isArray(v.products))throw Error("ساختار کالاهای پشتیبان معتبر نیست.");
  for(const field of ["history","categories"])if(field in v&&!Array.isArray(v[field]))throw Error("ساختار "+field+" نامعتبر است.");
  const productIds=new Set();for(const row of v.products){
   if(!row||typeof row!=="object"||typeof row.name!=="string"||!row.name.trim()||row.id==null||productIds.has(String(row.id)))throw Error("کالای نامعتبر یا شناسه تکراری.");
   productIds.add(String(row.id));for(const key of ["qty","buyPrice"])if(row[key]!=null&&(!Number.isFinite(Number(row[key]))||Number(row[key])<0))throw Error("تعداد یا قیمت نامعتبر در پشتیبان.");
  }
  for(const field of ["debts","trades","accountEntries","quotes"])if(v.etCommerce&&field in v.etCommerce&&!Array.isArray(v.etCommerce[field]))throw Error("ساختار گردش مالی نامعتبر است.");
 }else if(k==="shopCalendarReminders_v1"?!Array.isArray(v):(!v||!Array.isArray(v.people)||!Array.isArray(v.ledger)))throw Error("ساختار حساب یا یادآوری نامعتبر است.");
}
validateApprovalArchive(p.storage.shopInvoiceApprovals_v1);
if(!mindEnvelopeOK(p.storage[mindKey]))throw Error('کتابخانه مشترک باید رمزگذاری شده باشد.');
const seen=new Set();for(const d of p.documents){if(!d||!d.id||!d.owner||typeof d.data!=="string"||d.data.length%4!==0||!/^[A-Za-z0-9+/]*={0,2}$/.test(d.data)||seen.has(String(d.id)))throw Error("سند نامعتبر یا تکراری");seen.add(String(d.id));}
if(p.privateBackup!==undefined)privateBundleOK(p.privateBackup,true);if(enc.encode(JSON.stringify(p)).length>MAX)throw Error("حجم نسخه بیش از ۲۴ مگابایت است. اسناد حجیم را پیش از ادامه کاهش دهید.");return p;}
function normalize(p){const local={};for(const k of Object.keys(p.storage).sort())local[k]=p.storage[k];return {format:p.format,storage:local,documents:[...p.documents].sort((a,b)=>String(a.id).localeCompare(String(b.id))).map(d=>({id:d.id,owner:d.owner,name:d.name,type:d.type,created:d.created,data:d.data})),...(p.privateBackup?{privateBackup:privateBundleOK(p.privateBackup,true)}:{})};}
async function digest(p){const a=await crypto.subtle.digest("SHA-256",enc.encode(JSON.stringify(normalize(p))));return Array.from(new Uint8Array(a),v=>v.toString(16).padStart(2,"0")).join("");}
const metaKey=()=>prefix+"__meta";
function readMeta(){try{return JSON.parse(localStorage.getItem(metaKey())||"null");}catch{return null;}}
function setMeta(){const raw=JSON.stringify({revision,digest:syncedDigest,lastSyncAt,fingerprints:baseline});localStorage.setItem(metaKey(),raw);if(localStorage.getItem(metaKey())!==raw)throw Error("ثبت نسخه همگام‌شده تأیید نشد.");}
async function apply(p,previous=null){
 validate(p);const old=previous??await snapshot(),toRows=docs=>docs.map(({data,...d})=>({...d,blob:new Blob([unb64(data)],{type:d.type||"application/octet-stream"})}));
 const changes=target=>[...new Set([...keys().filter(canSync),...Object.keys(target)])].map(k=>[k,Object.hasOwn(target,k)?target[k]:null]);
 let changed=false;
 try{
  await patchSharedValues(changes(p.storage));changed=true;
  await replaceDocs(toRows(p.documents));await writeMirror(p.privateBackup??null);showMirrorStatus();
 }catch(e){
  if(e.recoveryRequired)throw e;
  if(changed){try{await patchSharedValues(changes(old.storage));await replaceDocs(toRows(old.documents));await writeMirror(old.privateBackup??null);}catch{
    const x=Error('بازگردانی محلی کامل نشد؛ نسخه سرور و نسخه نجات را بررسی کنید. داده‌های سایت را پاک نکنید.');x.recoveryRequired=true;throw x;
  }}
  throw e;
 }
}
async function raw(path,opts={},token){
 if(navigator.onLine===false)throw offlineError();
 const method=String(opts.method||"GET").toUpperCase();
 const {retryNetwork,retries,timeoutMs,onRetry,...fetchOpts}=opts;
 const retryableStatuses=[408,425,429,500,502,503,504];
 // GET requests are safe to retry. POST requests retry only when the caller explicitly opts in.
 const maxAttempts=(method==="GET"||retryNetwork===true)?Math.max(1,Math.min(3,Number.isInteger(retries)?retries+1:2)):1;
 let lastError=null;
 for(let attempt=0;attempt<maxAttempts;attempt++){
  const controller=new AbortController();
  const timeout=setTimeout(()=>controller.abort(),Number.isFinite(timeoutMs)&&timeoutMs>0?timeoutMs:(method==="POST"?90000:30000));
  let retry=false;
  try{
   const res=await fetch(base+path,{...fetchOpts,cache:'no-store',signal:controller.signal,headers:{apikey:cfg.publishableKey,Accept:"application/json","Content-Type":"application/json",...(token?{Authorization:"Bearer "+token}:{}),...(fetchOpts.headers||{})}});
   if(!res.ok){
    const e=Error("ارتباط با سرویس برقرار نشد (HTTP "+res.status+")");e.status=res.status;try{const detail=await res.json();if(typeof detail?.code==="string"&&/^[A-Z0-9]{5,10}$/.test(detail.code))e.serverCode=detail.code;}catch{}
    if(attempt+1<maxAttempts&&retryableStatuses.includes(res.status)){lastError=e;retry=true;}
    else throw e;
   }else return res.status===204?null:await res.json();
  }catch(e){
   const transient=e?.name==='TypeError'||e?.name==='AbortError'||retryableStatuses.includes(e?.status);
   if(attempt+1<maxAttempts&&transient){lastError=e;retry=true;}else throw e;
  }finally{clearTimeout(timeout);}
  if(retry){try{onRetry?.(attempt+1,lastError);}catch{}await new Promise(resolve=>setTimeout(resolve,700*(attempt+1)));}
 }
 throw lastError||Error("ارتباط با سرویس برقرار نشد.");
}
async function auth(email,password){const r=await raw("/auth/v1/token?grant_type=password",{method:"POST",body:JSON.stringify({email,password}),timeoutMs:30000,retryNetwork:true,retries:1,onRetry:()=>{$("loginMessage").textContent="اتصال به سرور کند است؛ در حال تلاش دوباره…";}});if(!r.access_token||!r.user?.id)throw Error("ورود تأیید نشد");session=r;session.until=Date.now()+Number(r.expires_in||3600)*1000;return r;}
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
async function cloud(){
 for(let attempt=0;attempt<2;attempt++){
  let revision=null,offset=0,total=null,updated_at,parts=[],changed=false;
  do{
   let r;try{r=await api("/rest/v1/rpc/easytechno_read_chunk_v45",{method:"POST",body:JSON.stringify({p_expected:revision,p_offset:offset}),timeoutMs:25000,retryNetwork:true,retries:1});}
   catch(e){if(offset===0&&e.serverCode==="PGRST202"){const rows=await api("/rest/v1/easytechno_state?select=revision,payload,updated_at&id=eq.1",{cache:"no-store"});return rows[0]||null;}throw Error("دریافت بخش "+(parts.length+1)+" کامل نشد؛ تغییرات محلی محفوظ‌اند. "+(e.name==="AbortError"?"مهلت اتصال تمام شد.":e.message));}
   if(r===null&&offset===0)return null;
   if(r?.changed){changed=true;break;}
   if(!r||!Number.isSafeInteger(r.revision)||!Number.isSafeInteger(r.total)||r.total<1||r.total>128000000||!Number.isSafeInteger(r.next)||r.next<=offset||r.next>r.total||typeof r.chunk!=="string"||[...r.chunk].length!==r.next-offset||revision!==null&&(revision!==r.revision||total!==r.total))throw Error("پاسخ دریافت مرحله‌ای نامعتبر است.");
   revision=r.revision;total=r.total;updated_at=r.updated_at;offset=r.next;parts.push(r.chunk);
   if(syncProgressRun?.kind==="download")syncPhase("دریافت اطلاعات: "+Math.round(offset/total*100)+"٪ · "+parts.length+" بخش",55+Math.floor(offset/total*23),"download");
  }while(offset<total);
  if(!changed)return {revision,updated_at,payload:JSON.parse(parts.join(""))};
 }
 throw Error("نسخه سرور حین دریافت تغییر کرد؛ دوباره همگام‌سازی کنید.");
}
// A normal sync checks only the version, rather than downloading all records and documents.
async function cloudRevision(){const r=await api("/rest/v1/easytechno_state?select=revision&id=eq.1",{cache:"no-store"});return r[0]||null;}
// The change set is relative to the fingerprint of the acknowledged server revision.
async function buildSyncDelta(p,base){
 if(!base||typeof base!=='object'||Array.isArray(base))return null;
 const current=await fingerprint(p);
 const keys=[...new Set([...Object.keys(base),...Object.keys(current)])].filter(k=>base[k]!==current[k]);
 const patch={storageSet:{},storageDelete:[],documentsSet:[],documentsDelete:[],privateMode:'keep'};
 for(const k of keys){
  if(k.startsWith('key:')){const name=k.slice(4);if(!canSync(name))return null;if(Object.hasOwn(p.storage,name))patch.storageSet[name]=p.storage[name];else patch.storageDelete.push(name);}
  else if(k.startsWith('doc:')){const id=k.slice(4),doc=p.documents.find(x=>String(x.id)===id);if(doc)patch.documentsSet.push(doc);else patch.documentsDelete.push(id);}
  else if(k==='private:mirror'){patch.privateMode=p.privateBackup?'set':'delete';if(p.privateBackup)patch.privateBackup=p.privateBackup;}
  else return null;
 }
 return patch;
}
function deltaUnavailable(e){return e?.status===404&&e?.serverCode==='PGRST202';}
async function commit(p,checkpoint=false,verifiedDigest=null){
 validate(p);const d=verifiedDigest||await digest(p),expected=revision;
 const fullBody=JSON.stringify({p_expected:expected,p_payload:p,p_checkpoint:checkpoint});
 let deltaBody=null;
 if(!checkpoint&&expected>0&&baseline){
  const delta=await buildSyncDelta(p,baseline);
  if(delta){const candidate=JSON.stringify({p_expected:expected,p_patch:delta});if(new Blob([candidate]).size<new Blob([fullBody]).size)deltaBody=candidate;}
 }
 writePending({expected,digest:d,kind:checkpoint?'restore':'sync',at:new Date().toISOString()});
 const send=async(body,delta)=>{
  syncLastUpload=new Blob([body]).size;const began=Date.now(),size=(syncLastUpload/1024).toFixed(1);
  const label=delta?'ارسال فقط تغییرات':'ارسال نسخه کامل';
  const tick=()=>{if(syncProgressRun)msg(label+' · '+size+' KB · '+Math.floor((Date.now()-began)/1000)+' ثانیه');};
  syncPhase(label+' · '+size+' KB · 0 ثانیه',55,'upload');
  const uploadTimer=setInterval(tick,1000);
  try{return await api(delta?'/rest/v1/rpc/easytechno_save_delta_v1':'/rest/v1/rpc/easytechno_save',{method:'POST',body,timeoutMs:delta?60000:120000});}
  finally{clearInterval(uploadTimer);}
 };
 let result;
 if(deltaBody){
  try{result=await send(deltaBody,true);}
  catch(e){
   // Only an explicit missing RPC is safe to fall back from; no replay after timeout.
   if(!deltaUnavailable(e))throw e;
   msg('ارسال سبک هنوز در Supabase فعال نشده است؛ ارسال کامل…');result=await send(fullBody,false);
  }
 }else result=await send(fullBody,false);
 syncPhase('در حال تأیید ذخیره در سرور…',85,'verify');
 const rr=Number(result?.[0]?.new_revision);if(!Number.isSafeInteger(rr)||rr!==expected+1)throw Error('ذخیره تأیید نشد.');
 await acknowledge(p,rr,d);msg('همگام‌سازی شد • نسخه '+revision,'good');
}
// Paint the authenticated shell using the same saved palette as the dashboard,
 // before making the workspace visible. No preferences or business data are modified.
// Stable pseudo-random four-theme rotation, no storage writes at schedule boundaries.
// Local dates determine the slot; before 07:00 belongs to the previous evening.
function scheduledThemeKey(kind,now=new Date()){
 const hour=now.getHours(),day=Math.floor(Date.UTC(now.getFullYear(),now.getMonth(),now.getDate())/86400000);
 const slot=day*2+(hour<7?-1:hour>=19?1:0),cycle=Math.floor(slot/4),index=((slot%4)+4)%4;
 const shuffle=(n)=>{
  let x=(Math.imul(n,0x9e3779b1)^(kind==='mobile'?0x87c51e37:0x47d4eb2d))>>>0;
  const out=['21','22','23','24'];
  for(let i=out.length-1;i>0;i--){x^=x<<13;x^=x>>>17;x^=x<<5;const j=(x>>>0)%(i+1);[out[i],out[j]]=[out[j],out[i]];}
  return out;
 };
 const current=shuffle(cycle),previous=shuffle(cycle-1);
 if(current[0]===previous[3])[current[0],current[1]]=[current[1],current[0]];
 return current[index];
}
function applyStartupTheme(){
 const PALETTES={
 '01':{name:'01 قرمز و نارنجی',a:'#ff4543',b:'#ff8500',fg:'#27120e',bg:'#fff4ec',bg2:'#fff9f5',panel:'#fffdfb',soft:'#ffe9db',line:'#efd8c8',text:'#302a26',muted:'#755d53'},
 '02':{name:'02 زرد عسلی و کرم',a:'#d49a23',b:'#f9c849',fg:'#2b1c08',bg:'#fff6df',bg2:'#fffaf0',panel:'#fffdf6',soft:'#fff0c8',line:'#eadbab',text:'#3a2c19',muted:'#796343'},
 '03':{name:'03 فیروزه‌ای',a:'#006f72',b:'#008475',fg:'#ffffff',bg:'#e7f8f6',bg2:'#f2fcfa',panel:'#fcfffe',soft:'#d4f3ed',line:'#b8e3dc',text:'#183839',muted:'#466d69'},
 '04':{name:'04 آبی و سرمه‌ای',a:'#174680',b:'#2069be',fg:'#ffffff',bg:'#edf5ff',bg2:'#f6faff',panel:'#ffffff',soft:'#dcecff',line:'#c7dbf1',text:'#1e314b',muted:'#536b89'},
 '05':{name:'05 بنفش و یاسی',a:'#7139b8',b:'#8650d3',fg:'#ffffff',bg:'#f5effc',bg2:'#fbf7ff',panel:'#fefcff',soft:'#eadcfb',line:'#e0d0f3',text:'#342746',muted:'#78648a'},
 '06':{name:'06 مشکی و طلایی',a:'#ee9e40',b:'#f7bf63',fg:'#23190e',bg:'#1c1e25',bg2:'#21242d',panel:'#292c36',soft:'#37313a',line:'#464652',text:'#f8f1e8',muted:'#cbbfb0'},
 '17':{name:'17 Heritage Gold · چرم فندقی و طلایی',a:'#b87728',b:'#f6d79a',fg:'#291605',bg:'#783b1c',bg2:'#f3dfb9',panel:'#fff5df',soft:'#f2dfb6',line:'#be9557',text:'#382315',muted:'#705238',leather:true,rim:'#c99449',shellText:'#fff2d6',stitch:'#f0c482',shellShadow:'#321708'},
 '18':{name:'18 Onyx Sculpt · چرم مشکی و طلایی',a:'#b78a3f',b:'#f5d894',fg:'#251a09',bg:'#282526',bg2:'#eee3ca',panel:'#fff6e3',soft:'#eee0bd',line:'#bda068',text:'#2c2216',muted:'#68583e',leather:true,rim:'#d5a84e',shellText:'#ffedc7',stitch:'#d6af6b',shellShadow:'#0c0b0b'},
 '19':{name:'19 Olive Jewel · چرم زیتونی و زمردی',a:'#997529',b:'#e8ca85',fg:'#241b0a',bg:'#3f5124',bg2:'#ecdfb8',panel:'#fff6df',soft:'#eee3c5',line:'#ab9653',text:'#2d311a',muted:'#62613e',leather:true,rim:'#c5a45e',shellText:'#fff2d5',stitch:'#d7bf81',shellShadow:'#17230d'},
 '20':{name:'20 Navy Chrome · چرم سرمه‌ای و کروم',a:'#28486b',b:'#496e95',fg:'#ffffff',bg:'#233851',bg2:'#e1e9ee',panel:'#f9fbfd',soft:'#e4ebf2',line:'#91a2b3',text:'#172b42',muted:'#4f6378',leather:true,rim:'#bac5ce',shellText:'#edf7ff',stitch:'#d2dde7',shellShadow:'#0e1828'},
 "21":{"name":"21 یشمی و طلایی","a":"#0c654c","b":"#167858","fg":"#ffffff","bg":"#f4f2e9","bg2":"#f8f6ee","panel":"#fffdf6","soft":"#e2ead8","line":"#ccd9c3","text":"#18352b","muted":"#526b5d","nav":"#073d2d","navText":"#f8f2df","navLine":"#537b62","detail":"#c3a05f","header":"#073d2d","headerText":"#f8f2df","premium":true},
 "22":{"name":"22 سرمه‌ای و آبی یخی","a":"#154fbd","b":"#2162ce","fg":"#ffffff","bg":"#f0f5fb","bg2":"#f7faff","panel":"#ffffff","soft":"#e0effc","line":"#c7d9ed","text":"#162b48","muted":"#536987","nav":"#0a244b","navText":"#ecf5ff","navLine":"#315582","detail":"#74b9ee","header":"#ffffff","headerText":"#162b48","premium":true},
 "23":{"name":"23 گردویی و مسی","a":"#934719","b":"#a55b21","fg":"#ffffff","bg":"#f5eee3","bg2":"#faf4eb","panel":"#fffaf2","soft":"#f5e3cb","line":"#dfcbb4","text":"#39271c","muted":"#715b49","nav":"#4d2c1d","navText":"#fff3de","navLine":"#906043","detail":"#c18a52","header":"#fffaf2","headerText":"#39271c","premium":true},
 "24":{"name":"24 گرافیتی و بنفش","a":"#7133b5","b":"#8141c2","fg":"#ffffff","bg":"#f3f0f9","bg2":"#faf8fd","panel":"#ffffff","soft":"#ece2fa","line":"#dcd0ec","text":"#30253e","muted":"#665777","nav":"#282434","navText":"#f6efff","navLine":"#58466f","detail":"#b18bdc","header":"#ffffff","headerText":"#30253e","premium":true}
};
const DARK={
 '01':{a:'#ff7961',b:'#ffab60',fg:'#281510',soft:'#41303a',line:'#5e4145'},
 '02':{a:'#e5ac38',b:'#ffdb75',fg:'#2b1c08',soft:'#43382b',line:'#645440'},
 '03':{a:'#23c9bd',b:'#7be4c2',fg:'#102e2a',soft:'#233e40',line:'#405e61'},
 '04':{a:'#79b4ff',b:'#4f94f5',fg:'#11283d',soft:'#26384d',line:'#3e5370'},
 '05':{a:'#b48df6',b:'#d0b5ff',fg:'#2b1642',soft:'#3c2d50',line:'#5c4a76'},
 '06':{},
 "21":{"a":"#d8b46b","b":"#ebcb8b","fg":"#182a20","bg":"#071e17","bg2":"#0b281e","panel":"#0f3426","soft":"#194b38","line":"#36664c","text":"#f4f3e8","muted":"#b7d0bc","nav":"#06261c","navText":"#f8f2df","navLine":"#37674e","detail":"#c9aa68","header":"#06261c","headerText":"#f8f2df"},
 "22":{"a":"#66b4ff","b":"#83c8f7","fg":"#10213a","bg":"#08172b","bg2":"#0b213c","panel":"#102b48","soft":"#1a3e64","line":"#365a7d","text":"#f0f6ff","muted":"#b5cbe3","nav":"#08192f","navText":"#ecf5ff","navLine":"#335779","detail":"#68c9f2","header":"#08192f","headerText":"#ecf5ff"},
 "23":{"a":"#e5a14f","b":"#edbb77","fg":"#2e1b0c","bg":"#1b140f","bg2":"#281c15","panel":"#38281f","soft":"#4b3426","line":"#74543d","text":"#f9efdf","muted":"#d4bda8","nav":"#2d1c13","navText":"#fff3de","navLine":"#77543d","detail":"#d39a60","header":"#2d1c13","headerText":"#fff3de"},
 "24":{"a":"#c19aee","b":"#d8b8ff","fg":"#2a173d","bg":"#17151f","bg2":"#201d2a","panel":"#2c2838","soft":"#3e344f","line":"#594a6d","text":"#f8f3ff","muted":"#c9bcdc","nav":"#211e2b","navText":"#f8f0ff","navLine":"#594a6d","detail":"#ba92f0","header":"#211e2b","headerText":"#f8f0ff"}
};
 const root=document.documentElement;
 const read=(key)=>{try{return JSON.parse(storage.getItem(key)||"null");}catch{return null;}};
 let dark=false,modePref="light";try{modePref=storage.getItem("productsWindows11Theme");const hour=new Date().getHours();dark=modePref==="dark"||modePref==="auto"&&(hour<7||hour>=19);}catch{}
 const mode=dark?"dark":"light", raw=read("shopEasyTechnoDesignV2"), appearance=read("productsShopTheme14AppearanceV1");
 const kind=typeof matchMedia==='function'&&matchMedia('(max-width:1080px)').matches?'mobile':'desktop';
 const devicePref=read(kind==='mobile'?'shopEasyTechnoThemeMobileV1':'shopEasyTechnoThemeDesktopV1');
 const prefs=devicePref?.version===1?devicePref:raw?.version===1?raw:null;
 const random=modePref==="auto"&&prefs?.random===true;const key=random?scheduledThemeKey(kind):dark?(Object.hasOwn(PALETTES,prefs?.dark)?prefs.dark:"06"):(["01","02","03","04","05","17","18","19","20","21","22","23","24"].includes(prefs?.light)?prefs.light:"01");
 let p=PALETTES[key].leather?{...PALETTES[key]}:dark?{...(PALETTES[key].premium?PALETTES[key]:PALETTES["06"]),...DARK[key]}:{...PALETTES[key]};
 const defaultPrimary=dark?"#ff7800":"#ff3434", oldPrimary=dark?"#ffd84d":"#1f5eff";
 let primary=appearance?.[mode]?.primary;
 if(!/^#[0-9a-f]{6}$/i.test(primary||"")||primary.toLowerCase()===oldPrimary)primary=defaultPrimary;
 const manual=!random&&(prefs?prefs.manual===true:(!raw&&primary.toLowerCase()!==defaultPrimary));
 if(manual){
  const rgb=[1,3,5].map(i=>parseInt(primary.slice(i,i+2),16)/255);
  const brightness=rgb.map(v=>v<=.04045?v/12.92:Math.pow((v+.055)/1.055,2.4));
  p={...p,a:primary,b:primary,fg:(.2126*brightness[0]+.7152*brightness[1]+.0722*brightness[2])>=.179?"#000000":"#ffffff"};
 }
 let css=document.getElementById("easytechno-theme-bridge-v2");
 if(!css){
  css=document.createElement("style");css.id="easytechno-theme-bridge-v2";
  css.textContent="html[data-et-ux-theme] #workspace:not([hidden]),html[data-et-ux-theme] #workspace>iframe{background:var(--et-ux-bg)!important}";
  document.head.append(css);
 }
 root.classList.toggle("et-dashboard-dark",dark);
 root.dataset.etUxTheme="true";root.dataset.etUxThemeId=key;root.dataset.etUxLeather=String(!!p.leather);root.dataset.etUxPremium=String(!!p.premium);
 for(const [k,v] of Object.entries({bg:p.bg,rim:p.rim||p.line,stitch:p.stitch||p.line,shellText:p.shellText||p.text,shellShadow:p.shellShadow||p.bg,gradient:"linear-gradient(110deg,"+p.a+","+p.b+")",line:p.line,fg:p.fg,panel:p.panel,text:p.text,soft:p.soft,muted:p.muted,accent:p.a,nav:p.nav||p.bg,navText:p.navText||p.text,navLine:p.navLine||p.line,detail:p.detail||p.a,header:p.header||p.panel,headerText:p.headerText||p.text}))root.style.setProperty("--et-ux-"+k,v);
 document.querySelector('meta[name="theme-color"]')?.setAttribute("content",p.a);
}
function dashboardReady(doc){
 const dashboard=$("dashboard");
 if(!opened||dashboard.contentDocument!==doc||doc.body?.dataset.uxReady!=="true")return;
 dashboard.style.visibility="visible";
}
function frame(open,view=null){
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
  try{if(view)dashboard.contentWindow?.etRestoreReceiveView?.(view);}catch{}
  dashboard.style.visibility="visible";
  dashboard.onload=null;
 };
 dashboard.src="dashboard.html?v=stable-v51";showMirrorStatus();
}
function showConflict(reason){conflicted=true;$("conflict").hidden=false;$("conflictText").textContent=reason;msg("همگام‌سازی متوقف شد؛ ابتدا اختلاف نسخه را حل کنید.","error");updateOfflineUi();}
// Remote snapshots remain revision-checked. Auto-receive only a clean local copy,
// or a copy whose unsent changes are exclusively disjoint appearance settings.
const appearanceKeys=new Set(['shopEasyTechnoThemeMobileV1','shopEasyTechnoThemeDesktopV1','shopEasyTechnoDesignV2','productsWindows11Theme','productsShopTheme14AppearanceV1']);
const liveThemeKeys=new Set(['shopEasyTechnoThemeMobileV1','shopEasyTechnoThemeDesktopV1']);
const noteKey='shopCalendarReminders_v1',mainKey='productsWindows11RTL_v1',chatKey='shopAssistantConversations_v1';
function changedStorageKeys(a,b){return [...new Set([...Object.keys(a),...Object.keys(b)])].filter(k=>a[k]!==b[k]);}
function planLiveShared(local,next,lf,nf){
 // The old independently encrypted private mirror and attachment store must be unchanged.
 if([...new Set([...Object.keys(lf),...Object.keys(nf)])].some(k=>!k.startsWith('key:')&&lf[k]!==nf[k]))return null;
 const changes=changedStorageKeys(local.storage,next.storage);if(!changes.length)return null;
 if(changes.some(k=>k!==mainKey&&k!==noteKey&&k!==chatKey&&k!==mindKey&&k!=='shopInvoiceApprovals_v1'&&!liveThemeKeys.has(k)))return null;
 let notes=null,financial=null;
 try{
  if(changes.includes(mainKey)||changes.includes(noteKey)){
   const before=JSON.parse(local.storage[mainKey]||'null'),after=JSON.parse(next.storage[mainKey]||'null');if(!before||!after)return null;
   // Only debt/service/financial records may be refreshed live. Inventory and trade changes
   // use the established safe full refresh, never a partial application.
   const permitted=new Set(['reminders','history','etCommerce','etFinance']),other=o=>Object.fromEntries(Object.entries(o).filter(([k])=>!permitted.has(k)));
   if(JSON.stringify(other(before))!==JSON.stringify(other(after)))return null;
   if(JSON.stringify(before.etCommerce??null)!==JSON.stringify(after.etCommerce??null)||JSON.stringify(before.etFinance??null)!==JSON.stringify(after.etFinance??null)){
    if(JSON.stringify(before.etCommerce?.trades||[])!==JSON.stringify(after.etCommerce?.trades||[]))return null;
    financial={etCommerce:after.etCommerce??null,etFinance:after.etFinance??null};
   }
   const reminders=next.storage[noteKey]!==undefined?JSON.parse(next.storage[noteKey]):after.reminders;
   if(!Array.isArray(reminders)||!Array.isArray(after.history)||reminders.some(r=>!r||typeof r.id!=='string'||typeof r.text!=='string'||typeof r.date!=='string')||new Set(reminders.map(r=>r.id)).size!==reminders.length)return null;
   if(changes.includes(mainKey)&&changes.includes(noteKey)&&Array.isArray(after.reminders)&&JSON.stringify(after.reminders)!==JSON.stringify(reminders))return null;
   notes={reminders,history:after.history};
  }
  if(changes.includes(chatKey)&&next.storage[chatKey]!==undefined){const c=JSON.parse(next.storage[chatKey]);if(c?.version!==1||!Array.isArray(c.chats))return null;}
 }catch{return null;}
 if(changes.includes(mindKey)&&!mindEnvelopeOK(next.storage[mindKey]))return null;
 return {changes,notes,financial,approvals:changes.includes('shopInvoiceApprovals_v1'),chats:changes.includes(chatKey),themes:changes.some(k=>liveThemeKeys.has(k)),mind:changes.includes(mindKey)};
}
function mergeAppearanceOnly(local,remote,lf,rf,clean){
 if(clean)return remote;if(!baseline)return null;
 // If the server changed ONLY the encrypted notebook, disjoint local changes may
 // stay intact. Never choose between two independently changed encrypted notebooks.
 const remoteChanges=[...new Set([...Object.keys(baseline),...Object.keys(rf)])].filter(k=>baseline[k]!==rf[k]);
 const mk='key:'+mindKey;
 if(remoteChanges.length===1&&remoteChanges[0]===mk){
  if(lf[mk]!==baseline[mk]&&lf[mk]!==rf[mk])return null;
  const next={...local,storage:{...local.storage}};
  if(Object.hasOwn(remote.storage,mindKey))next.storage[mindKey]=remote.storage[mindKey];else delete next.storage[mindKey];
  return next;
 }
 const changed=[...new Set([...Object.keys(baseline),...Object.keys(lf)])].filter(k=>baseline[k]!==lf[k]);
 if(!changed.length||changed.some(k=>!k.startsWith('key:')||!appearanceKeys.has(k.slice(4))&&k!=='key:'+chatKey&&k!=='key:'+mindKey||(baseline[k]!==rf[k]&&lf[k]!==rf[k])))return null;
 const next={...remote,storage:{...remote.storage}};for(const k of changed){const name=k.slice(4);if(Object.hasOwn(local.storage,name))next.storage[name]=local.storage[name];else delete next.storage[name];}return next;
}
async function safelyReceiveRemote(local,localDigest,remote,writeStart){
 if(!remote?.payload||!Number.isSafeInteger(Number(remote.revision))||Number(remote.revision)<revision)return 'conflict';
 const payload=validate(remote.payload),rr=Number(remote.revision),serverHash=await digest(payload);
 const [lf,rf]=await Promise.all([fingerprint(local),fingerprint(payload)]),next=mergeAppearanceOnly(local,payload,lf,rf,localDigest===syncedDigest);
 if(!next)return 'conflict';validate(next);
 const merged=next!==payload,nf=merged?await fingerprint(next):rf,live=planLiveShared(local,next,lf,nf),dashboard=$('dashboard');
 let view=null;try{view=dashboard.contentWindow?.etSafeReceiveView?.(live||false);}catch{}
 if(!view||writeGeneration!==writeStart)return 'deferred';
 dashboard.inert=true;
 try{
  // Recheck, after blocking interaction, that nothing was written while fetching the server.
  const fresh=await snapshot(),freshHash=await digest(fresh);if(writeGeneration!==writeStart||freshHash!==localDigest)return 'deferred';
  try{if(!dashboard.contentWindow?.etSafeReceiveView?.(live||false))return 'deferred';}catch{return 'deferred';}
  if(live){
   if(live.financial&&dashboard.contentWindow?.etValidateLiveShared?.(live)!==true)return 'deferred';
   receivingShared=true;
   try{await patchSharedValues(live.changes.map(k=>[k,Object.hasOwn(next.storage,k)?next.storage[k]:null]));}finally{receivingShared=false;}
   // Update the live state before yielding to background scripts.
   try{await dashboard.contentWindow.etReceiveLiveShared(live);}catch(e){console.warn('Live receive view refresh failed',e);frame(true,view);}
   await acknowledge(payload,rr,serverHash);
  }else{
   // Only the dashboard/calendar read view is eligible for a full refresh; no form is discarded.
   frame(false);try{await apply(next,fresh);await acknowledge(payload,rr,serverHash);}finally{frame(true,view);}
  }
  if(merged){dirtyCount=-1;schedulePending();}
  msg('اطلاعات جدید دستگاه دیگر دریافت شد • نسخه '+revision,'good');return 'received';
 }finally{dashboard.inert=false;}
}
async function refresh(force=false,duringRestore=false){
 if(busy||approvalWriting||(!duringRestore&&restoring)||!session||!opened)return false;
 if(conflicted||needsAuth||navigator.onLine===false){
  if(navigator.onLine===false){knownOffline=true;if(!conflicted)msg("آفلاین؛ تغییرات محلی محفوظ‌اند.");}
  await inspectPending();return false;
 }
 busy=true;const started=performance.now();syncLastUpload=0;updateOfflineUi();
 const fullCheck=force||dirtyCount!==0||!baseline||Date.now()-lastFullAudit>=syncPolicy().audit;
 let progressOutcome='error';
 syncProgressBegin(fullCheck);
 try{
  if(fullCheck)syncPhase("در حال بررسی اطلاعات مشترک…",10,"prepare");
  const writeStart=writeGeneration;
  // Most polls require only a tiny revision query; periodically audit storage in full.
  let remote;
  if(!force&&dirtyCount===0&&baseline&&Date.now()-lastFullAudit<syncPolicy().audit){remote=await cloudRevision();if(Number(remote?.revision||0)===revision&&writeGeneration===writeStart&&dirtyCount===0){knownOffline=false;lastSyncAt=new Date().toISOString();mindCheckedAt=Date.now();mindReceiveDeferred=false;syncSucceeded();msg("همگام • نسخه "+revision,"good");progressOutcome="success";return true;}}
  syncPhase("در حال آماده‌سازی اطلاعات محلی…",30,"prepare");
  const [p,checked]=await Promise.all([snapshot(),remote?Promise.resolve(remote):cloudRevision()]);remote=checked;lastFullAudit=Date.now();
  let resnapshot=false,d=await digest(p),rr=Number(remote?.revision||0);knownOffline=false;
  if(rr!==revision){
   syncPhase("در حال دریافت نسخه جدید…",55,"download");
   const full=await cloud();
   syncPhase("در حال بررسی نسخه دریافتی…",80,"verify");
   // An exact snapshot or the immediately acknowledged attempt may be confirmed safely.
   if(!(await reconcileRemote(p,d,full))){
    const received=await safelyReceiveRemote(p,d,full,writeStart);
    if(received==='received'){await inspectPending();syncSucceeded();progressOutcome=dirtyCount===0?'success':'pending';return true;}
    if(received==='deferred'){mindReceiveDeferred=true;progressOutcome='pending';msg('نسخه جدید در ابر آماده است؛ پس از پایان ویرایش یا بازگشت به خانه دریافت می‌شود.');return false;}
    showConflict(d!==syncedDigest?"این دستگاه و سرور هر دو تغییر کرده‌اند. تغییرات دستگاه محفوظ است؛ پیش از انتخاب نسخه دیگر، پشتیبان رمزگذاری‌شده بگیرید.":"نسخه جدیدتری در دستگاه دیگر ثبت شده است. بدون تأیید شما جایگزین نمی‌شود.");
    await inspectPending();return false;
   }
   // The user may have edited again since the earlier commit attempt. Take a fresh snapshot.
   const latest=await snapshot(),latestHash=await digest(latest);
   if(latestHash!==syncedDigest){await commit(latest,false,latestHash);resnapshot=true;}else msg("همگام • نسخه "+revision,"good");
  }else if(d!==syncedDigest||force&&revision===0){await commit(p,false,d);resnapshot=true;}
  else{
   const pending=readPending(); // same server revision confirms no earlier write happened.
   if(pending&&pending.expected===rr)clearPending();
   if(!baseline)await acknowledge(p,revision,d);else{lastSyncAt=new Date().toISOString();setMeta();dirtyCount=0;}msg("همگام • نسخه "+revision,"good");
  }
  if(resnapshot||writeStart!==writeGeneration){
   syncPhase("در حال بررسی تغییرات جدید…",95,"verify");await inspectPending();
  }else updateOfflineUi();
  mindCheckedAt=Date.now();mindReceiveDeferred=false;syncSucceeded();progressOutcome=dirtyCount===0?'success':'pending';return true;
 }catch(e){
  knownOffline=networkError(e);
  if(knownOffline){syncFailed();progressOutcome="pending";}
  if(needsAuth)msg("ارتباط حساب منقضی شده است؛ تغییرات محلی محفوظ‌اند. دوباره آنلاین وارد شوید.","error");
  else if(e.recoveryRequired){showConflict(e.message);progressOutcome="error";}
  else if(e?.name==="QuotaExceededError"||/exceeded the quota/i.test(e?.message||""))msg("فضای ذخیره مرورگر کافی نیست؛ ارسال را متوقف کردیم. از اطلاعات پشتیبان بگیرید و داده‌های سایت را پاک نکنید.","error");
  else if(e?.name==="AbortError")msg("مهلت ارسال/دریافت تمام شد؛ تغییرات محلی محفوظ‌اند. ابتدا نسخه سرور بررسی می‌شود؛ اگر ممکن است با وای‌فای امتحان کنید.");
  else if(knownOffline)msg("آفلاین؛ تغییرات روی دستگاه ذخیره می‌شوند.");
  else msg("همگام‌سازی تأیید نشد؛ تغییرات محلی محفوظ‌اند. "+e.message,"error");
  await inspectPending();return false;
 }finally{
  if(progressOutcome==='success')msg("همگام • نسخه "+revision,"good");
  else if(progressOutcome==='pending'&&dirtyCount!==0&&!mindReceiveDeferred&&!knownOffline&&!needsAuth&&!conflicted)msg("تغییرات جدید در انتظار ارسال‌اند.");
  syncProgressFinish(progressOutcome);
  busy=false;syncLastDuration=Math.round(performance.now()-started);updateOfflineUi();void portalPoll();
  if(syncManualQueued&&!restoring&&session&&opened){const account=prefix;syncManualQueued=false;setTimeout(()=>{if(account===prefix&&opened)void refresh(true);},0);}
 }
}
async function init(){
 const meta=readMeta(),known=!!(meta&&Number.isSafeInteger(meta.revision)&&meta.revision>=0&&/^[a-f0-9]{64}$/.test(meta.digest));
 // Read the local copy first. A previously synchronized device should not wait for a
 // mobile carrier or the cloud API before its dashboard becomes usable.
 if(known){
  revision=meta.revision;syncedDigest=meta.digest;baseline=meta.fingerprints||null;lastSyncAt=meta.lastSyncAt||null;
  // The known local workspace is usable immediately; the first sync still performs a full audit.
  dirtyCount=-1;lastFullAudit=0;
  frame(true);
  msg("نسخه ذخیره‌شده این دستگاه آماده است؛ در حال بررسی اطلاعات مشترک…");
  return true;
 }
 const local=await snapshot(),hash=await digest(local);
 const hasLocal=Object.keys(local.storage).length>0||local.documents.length>0;
 if(!hasLocal){
  revision=0;syncedDigest=hash;baseline=await fingerprint(local);lastSyncAt=null;dirtyCount=0;lastFullAudit=0;
  frame(true);
  msg("برنامه باز شد؛ در حال دریافت اطلاعات مشترک…");
  return true;
 }
 // An unrecognized local store is not silently replaced. Keep the original guarded
 // first-sync behavior for devices that have data but no synchronization checkpoint.
 const remote=await cloud();
 if(remote){
  const payload=validate(remote.payload),remoteHash=await digest(payload);
  if(hash!==remoteHash){revision=Number(remote.revision);syncedDigest=remoteHash;frame(true);showConflict("اطلاعات محلی بدون سابقه معتبر با سرور متفاوت است؛ ابتدا پشتیبان بگیرید و سپس نسخه صحیح را انتخاب کنید.");return false;}
  await acknowledge(payload,Number(remote.revision),remoteHash);
 }else{
  frame(true);showConflict("اطلاعات محلی بدون سابقه همگام‌سازی پیدا شد. قبل از ادامه، پشتیبان بگیرید.");
  return false;
 }
 frame(true);msg("همگام • نسخه "+revision,"good");return false;
}
// The private mirror contains only the existing independently encrypted envelopes.
// It never unlocks either store or syncs their plaintext into a different device.
const privateSpecs={vault:{db:'easytechno_private_vault_v1',key:'vault',format:'EasyTechno-Vault',max:12*1024*1024},documents:{db:'easytechno_private_docs_v1',key:'documents',format:'EasyTechno-Private-Documents',max:36*1024*1024}};
function envelopeOK(kind,raw){
 if(raw==null)return null;
 const spec=privateSpecs[kind];
 if(typeof raw!=='string'||raw.length>spec.max)throw Error('حجم بخش خصوصی نامعتبر است.');
 const e=JSON.parse(raw),b64test=v=>typeof v==='string'&&v.length%4===0&&/^[A-Za-z0-9+/]+={0,2}$/.test(v);
 if(e.format!==spec.format||e.version!==1||e.kdf!=='PBKDF2-SHA256'||e.iterations!==600000||e.cipher!=='AES-256-GCM'||!b64test(e.salt)||!b64test(e.iv)||!b64test(e.ciphertext)||atob(e.salt).length!==16||atob(e.iv).length!==12||e.ciphertext.length<24)throw Error('قالب بخش خصوصی پشتیبان معتبر نیست.');
 return raw;
}
function privateBundleOK(p,mirror=false){if(!p||typeof p!=='object'||Array.isArray(p)||!Object.hasOwn(p,'vault')||!Object.hasOwn(p,'documents'))throw Error('بخش پشتیبان خصوصی معتبر نیست.');
 const out={vault:envelopeOK('vault',p.vault),documents:envelopeOK('documents',p.documents)};
 if(mirror){if(typeof p.device!=='string'||!/^[a-f0-9-]{36}$/i.test(p.device)||!Number.isFinite(Date.parse(p.at)))throw Error('شناسه پشتیبان خصوصی معتبر نیست.');out.device=p.device;out.at=p.at;if(p.docsOnly!==undefined&&typeof p.docsOnly!=='boolean')throw Error('وضعیت منبع مدارک معتبر نیست.');if(p.docsOnly===true)out.docsOnly=true;if(p.docsSync!==undefined&&p.docsSync!==1)throw Error('نسخه همگام‌سازی مدارک نامعتبر است.');if(p.docsSync===1)out.docsSync=1;}
 return out;
}
function privateDb(name){return new Promise((resolve,reject)=>{const r=indexedDB.open(prefix+name,1);r.onupgradeneeded=()=>{if(!r.result.objectStoreNames.contains('encrypted'))r.result.createObjectStore('encrypted');};r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error);r.onblocked=()=>reject(Error('ذخیره خصوصی در تب دیگری باز است.'));});}
async function privateRead(name,key){const d=await privateDb(name);return new Promise((resolve,reject)=>{const tx=d.transaction('encrypted','readonly'),r=tx.objectStore('encrypted').get(key);tx.oncomplete=()=>{d.close();resolve(r.result??null);};tx.onabort=tx.onerror=()=>{d.close();reject(Error('خواندن اطلاعات خصوصی ممکن نشد.'));};});}
async function privateWrite(name,key,next,expected){const d=await privateDb(name);return new Promise((resolve,reject)=>{const tx=d.transaction('encrypted','readwrite'),s=tx.objectStore('encrypted'),r=s.get(key);r.onsuccess=()=>{if(expected!==undefined&&JSON.stringify(key===mirrorKey&&r.result?privateBundleOK(r.result,true):r.result??null)!==JSON.stringify(key===mirrorKey&&expected?privateBundleOK(expected,true):expected)){tx.abort();return;}if(next===null)s.delete(key);else s.put(next,key);};tx.oncomplete=()=>{d.close();resolve();};tx.onabort=tx.onerror=()=>{d.close();reject(Error('ذخیره خصوصی ممکن نشد یا داده در جای دیگری تغییر کرده است.'));};});}
async function livePrivate(){const [vault,documents]=await Promise.all(Object.entries(privateSpecs).map(([k,s])=>privateRead(s.db,s.key).then(v=>envelopeOK(k,v))));return {vault,documents};}
const mirrorDb='easytechno_private_backup_mirror_v1',mirrorKey='mirror',privateMirrorDeviceKey=()=>prefix+'__privateMirrorDevice';
const getMirror=()=>privateRead(mirrorDb,mirrorKey);
const writeMirror=(v,expected)=>privateWrite(mirrorDb,mirrorKey,v,expected);
let docCloud=null,docCloudAt=0;
const docsBaseKey=()=>prefix+'__docsCommonHash',docsPendingKey=()=>prefix+'__docsPendingHash';
const docsCommon=()=>localStorage.getItem(docsBaseKey());
const docsPending=()=>localStorage.getItem(docsPendingKey());
const docHash=raw=>raw?hashText(raw):Promise.resolve(null);
async function rememberCloudDocuments(p){
 const account=prefix;if(!session||!account)return;const raw=p?.privateBackup?.documents??null;
 docCloud=raw;docCloudAt=Date.now();
 if(!raw)return;
 const hash=await docHash(raw),local=envelopeOK('documents',await privateRead(privateSpecs.documents.db,privateSpecs.documents.key));
 if(prefix!==account||!session)return;
 if(local===raw||docsPending()===hash){localStorage.setItem(docsBaseKey(),hash);localStorage.removeItem(docsPendingKey());}
}
async function attachMirror(p,{auto=true}={}){
 let mirror=await getMirror();
 if(mirror){mirror=privateBundleOK(mirror,true);p.privateBackup=mirror;}
 if(!auto||!mirror)return p;
 const device=localStorage.getItem(privateMirrorDeviceKey()),own=device===mirror.device;
 const local=envelopeOK('documents',await privateRead(privateSpecs.documents.db,privateSpecs.documents.key));
 const vault=own&&!mirror.docsOnly?(envelopeOK('vault',await privateRead(privateSpecs.vault.db,privateSpecs.vault.key))??mirror.vault):mirror.vault;
 if((!local||local===mirror.documents)&&vault===mirror.vault)return p;
 const oldHash=local&&local!==mirror.documents?await docHash(mirror.documents):null,base=docsCommon(),pendingHash=docsPending();
 // Changing the document archive is permitted only from a device with its common
 // encrypted version, or the pre-existing source during legacy migration.
 const permit=!!local&&((oldHash&&(base===oldHash||pendingHash===oldHash))||(own&&!mirror.docsSync&&!base&&!pendingHash&&!!mirror.documents));
 const documents=permit?local:mirror.documents;
 if(vault===mirror.vault&&documents===mirror.documents)return p;
 const changeDocs=documents!==mirror.documents;
 const next={vault,documents,device:mirror.device,at:new Date().toISOString(),...(mirror.docsOnly?{docsOnly:true}:{}),...(mirror.docsSync||changeDocs?{docsSync:1}:{})};
 const candidate={...p,privateBackup:next};
 if(enc.encode(JSON.stringify(candidate)).length>MAX){
  if($('privateBackupStatus'))$('privateBackupStatus').textContent='حجم نسخه مشترک بیش از 24MB است؛ نسخه خصوصی جدید فقط در پشتیبان دستی قرار می‌گیرد.';
  return p;
 }
 try{await writeMirror(next,mirror);}catch(e){const latest=await getMirror();if(latest?.device!==next.device||latest.vault!==vault||latest.documents!==documents)throw e;Object.assign(next,privateBundleOK(latest,true));}
 if(changeDocs)localStorage.setItem(docsPendingKey(),await docHash(documents));
 p.privateBackup=next;return p;
}
async function publishPrivate(){
 if(!session||!opened||busy||approvalWriting||restoring||conflicted)return alert('ابتدا همگام‌سازی فعال را به پایان برسانید.');
 if(navigator.onLine===false||knownOffline||needsAuth)return alert('برای فعال‌کردن پشتیبان خصوصی ابری به اینترنت نیاز است.');
 if(!confirm('نسخه رمزگذاری‌شده مستقل گاوصندوق و مدارک این دستگاه در فضای مشترک ذخیره شود؟ رمزهای اصلی منتقل نمی‌شوند. این دستگاه منبع به‌روزرسانی خودکار نسخه خصوصی خواهد بود؛ نسخه پشتیبان ابری قبلی ممکن است جایگزین شود؛ داده خصوصی ذخیره‌شده روی خود دستگاه‌های دیگر بازنویسی نمی‌شود.'))return;
 try{
   if(!(await refresh(true))||conflicted)throw Error('نسخه مشترک تأیید نشد.');
   const old=await getMirror(),live=await livePrivate(),device=localStorage.getItem(privateMirrorDeviceKey())||crypto.randomUUID();
   if(!live.vault&&!live.documents)throw Error('در این دستگاه گاوصندوق یا مدرک خصوصی ثبت نشده است.');
   const next={vault:live.vault??old?.vault??null,documents:live.documents??old?.documents??null,device,at:new Date().toISOString(),...(live.documents||old?.docsSync?{docsSync:1}:{})};
   const p=await snapshot(false);validate({...p,privateBackup:next});await writeMirror(next,old);localStorage.setItem(privateMirrorDeviceKey(),device);if(next.documents)localStorage.setItem(docsPendingKey(),await docHash(next.documents));schedulePending();
   const ok=await refresh(true);$('privateBackupStatus').textContent=ok?'نسخه رمزگذاری‌شده خصوصی به‌روزرسانی و همگام شد.':'نسخه خصوصی محلی آماده است؛ همگام‌سازی هنوز تأیید نشده.';
 }catch(e){alert(e.message);}
}
async function publishPrivateDocuments(){
 if(!session||!opened||busy||approvalWriting||restoring||conflicted)throw Error('ابتدا همگام‌سازی فعال یا اختلاف نسخه را به پایان برسانید.');
 if(navigator.onLine===false||knownOffline||needsAuth)throw Error('برای ارسال امن مدارک به اتصال آنلاین و حساب فعال نیاز است.');
 const raw=envelopeOK('documents',await privateRead(privateSpecs.documents.db,privateSpecs.documents.key));
 if(!raw)throw Error('مدرک رمزگذاری‌شده‌ای برای ارسال وجود ندارد.');
 if(!confirm('نسخه رمزگذاری‌شده مدارک این دستگاه در فضای مشترک ذخیره شود و همگام‌سازی خودکار فعال گردد؟ رمز اصلی ارسال نمی‌شود. در صورت وجود دو نسخه متفاوت، جایگزینی خودکار متوقف می‌شود.'))throw Error('ارسال لغو شد.');
 if(!(await refresh(true))||conflicted)throw Error('همگام‌سازی اولیه تأیید نشد.');
 const old=await getMirror(),own=localStorage.getItem(privateMirrorDeviceKey());
 if(old?.documents===raw){localStorage.setItem(docsBaseKey(),await docHash(raw));return true;}
 if(old?.documents&&docsCommon()!==await docHash(old.documents))throw Error('نسخه مدارک این دستگاه با ابر متفاوت است. برای جلوگیری از حذف، ابتدا پشتیبان هر نسخه را نگه دارید و نسخه موردنظر را دریافت یا بازیابی کنید.');
 const device=old?.device||own||crypto.randomUUID();
 const next={vault:old?.vault??null,documents:raw,device,at:new Date().toISOString(),docsSync:1,...(!old||old.docsOnly?{docsOnly:true}:{})};
 const p=await snapshot(false);validate({...p,privateBackup:next});
 await writeMirror(next,old);if(!old)localStorage.setItem(privateMirrorDeviceKey(),device);
 localStorage.setItem(docsPendingKey(),await docHash(raw));schedulePending();
 if(!(await refresh(true)))throw Error('نسخه رمزگذاری‌شده محلی آماده است، اما ارسال هنوز تأیید نشده. پس از همگام‌سازی دوباره امتحان کنید.');
 const remote=await cloud();const checked=remote?.payload?validate(remote.payload):null;
 if(checked?.privateBackup?.documents!==raw)throw Error('تأیید نهایی نسخه مدارک ممکن نشد. دوباره همگام‌سازی کنید.');
 await rememberCloudDocuments(checked);await showMirrorStatus();return true;
}
// Preserve both encrypted branches locally before any explicit conflict resolution.
// This archive never enters the shared business snapshot or changes the vault.
const docsConflictKey='documentConflictCopies',DOCS_CONFLICT_MAX=24,DOCS_CONFLICT_BYTES=72*1024*1024;
function checkedConflictCopies(value){
 if(value==null)return [];
 if(!Array.isArray(value)||value.length>DOCS_CONFLICT_MAX)throw Error('ساختار نسخه‌های محفوظ مدارک نامعتبر است.');
 const seen=new Set(),out=value.map(x=>{
  if(!x||typeof x.hash!=='string'||!/^[a-f0-9]{64}$/.test(x.hash)||seen.has(x.hash)||typeof x.label!=='string'||x.label.length>120||!Number.isFinite(Date.parse(x.at)))throw Error('نسخه محفوظ مدارک نامعتبر است.');
  const raw=envelopeOK('documents',x.raw);if(!raw)throw Error('فایل رمزگذاری‌شده نسخه محفوظ موجود نیست.');
  seen.add(x.hash);return {hash:x.hash,label:x.label,at:x.at,raw};
 });
 if(out.reduce((n,x)=>n+enc.encode(x.raw).length,0)>DOCS_CONFLICT_BYTES)throw Error('حجم نسخه‌های محفوظ بیش از حد مجاز است.');
 return out;
}
async function listDocumentsConflictCopies(){
 if(!session||!opened)throw Error('ابتدا وارد حساب شوید.');
 return checkedConflictCopies(await privateRead(privateSpecs.documents.db,docsConflictKey));
}
async function preserveConflictCopies(versions){
 const db=privateSpecs.documents.db,old=await privateRead(db,docsConflictKey),copies=checkedConflictCopies(old),seen=new Set(copies.map(x=>x.hash));
 for(const item of versions){
  if(!item.raw)continue;const raw=envelopeOK('documents',item.raw),hash=await docHash(raw);
  if(seen.has(hash))continue;seen.add(hash);copies.push({hash,label:String(item.label||'نسخه محفوظ').slice(0,120),at:item.at||new Date().toISOString(),raw});
 }
 const next=checkedConflictCopies(copies);
 if(JSON.stringify(next)!==JSON.stringify(checkedConflictCopies(old)))await privateWrite(db,docsConflictKey,next,old);
 return next;
}
async function preserveDocumentsConflictCopies(expectedLocal,expectedRemote){
 if(!session||!opened||restoring||needsAuth)throw Error('ابتدا وارد حساب شوید.');
 const local=envelopeOK('documents',expectedLocal),remote=envelopeOK('documents',expectedRemote);
 if(!local||!remote||await privateRead(privateSpecs.documents.db,privateSpecs.documents.key)!==local||docCloud!==remote)throw Error('یکی از نسخه‌ها تغییر کرده است. دوباره بررسی کنید.');
 return preserveConflictCopies([{label:'نسخه دستگاه پیش از حل اختلاف',raw:local},{label:'نسخه ابری پیش از حل اختلاف',raw:remote}]);
}
async function resolveDocumentsConflict(expectedRemote,expectedLocal,originalLocal){
 if(!session||!opened||busy||approvalWriting||restoring||conflicted||needsAuth||navigator.onLine===false)throw Error('ابتدا همگام‌سازی عمومی را کامل کنید؛ سپس حل اختلاف مدارک را دوباره بزنید.');
 const account=prefix,remoteRaw=envelopeOK('documents',expectedRemote),localRaw=envelopeOK('documents',expectedLocal),original=envelopeOK('documents',originalLocal??localRaw);
 if(!remoteRaw||!localRaw||!original)throw Error('هر دو نسخه رمزگذاری‌شده برای حل اختلاف لازم هستند.');
 if(await privateRead(privateSpecs.documents.db,privateSpecs.documents.key)!==localRaw)throw Error('نسخه این دستگاه تغییر کرده؛ دوباره مدارک را بررسی کنید.');
 // Refresh first, then hold the existing sync mutex. Never select a stale server revision.
 if(!(await refresh(true))||conflicted||busy||!session||prefix!==account)throw Error('همگام‌سازی اولیه تأیید نشد؛ هیچ نسخه‌ای جایگزین نشده است.');
 busy=true;updateOfflineUi();
 let staged=false;
 try{
  const server=await cloud();
  if(!session||prefix!==account||!server?.payload||Number(server.revision)!==revision)throw Error('نسخه سرور تغییر کرده است. همگام‌سازی کنید و دوباره تلاش کنید.');
  const payload=validate(server.payload),old=await getMirror(),mirror=payload.privateBackup?privateBundleOK(payload.privateBackup,true):null;
  if(!mirror||mirror.documents!==remoteRaw)throw Error('نسخه ابری از زمان بررسی تغییر کرده است. دوباره نسخه‌ها را بررسی کنید.');
  if(JSON.stringify(old?privateBundleOK(old,true):null)!==JSON.stringify(mirror))throw Error('نسخه محلی ابر هنوز با سرور یکسان نیست؛ یک‌بار دیگر همگام‌سازی کنید.');
  const current=await snapshot(false);
  if(await digest(current)!==syncedDigest||await digest(payload)!==syncedDigest)throw Error('تغییری در اطلاعات عمومی وجود دارد؛ اول همگام‌سازی عمومی را انجام دهید.');
  if(await privateRead(privateSpecs.documents.db,privateSpecs.documents.key)!==localRaw)throw Error('مدارک این دستگاه تغییر کرده‌اند؛ دوباره بررسی کنید.');
  // The chosen local archive is the only changed field; all other remote data and vault are retained.
  const next={...mirror,documents:localRaw,at:new Date().toISOString(),docsSync:1};
  const candidate=validate({...payload,privateBackup:next});
  await preserveConflictCopies([{label:'نسخه دستگاه پیش از حل اختلاف',raw:original},{label:'نسخه ابری پیش از حل اختلاف',raw:remoteRaw}]);
  if(!session||prefix!==account||await privateRead(privateSpecs.documents.db,privateSpecs.documents.key)!==localRaw)throw Error('آرشیو این دستگاه تغییر کرده؛ نسخه‌های قبلی محفوظ‌اند.');
  await writeMirror(next,old);staged=true;
  localStorage.setItem(docsPendingKey(),await docHash(localRaw));schedulePending();
  await commit(candidate);
  const confirmed=await cloud(),checked=confirmed?.payload?validate(confirmed.payload):null;
  if(checked?.privateBackup?.documents!==localRaw)throw Error('تأیید نهایی نسخه مدارک ممکن نشد. دوباره همگام‌سازی کنید.');
  await rememberCloudDocuments(checked);await showMirrorStatus();return true;
 }catch(e){if(staged)throw Error('نسخه‌های پیشین محفوظ‌اند؛ تأیید ارسال هنوز کامل نشده است. '+e.message);throw e;}
 finally{busy=false;updateOfflineUi();void inspectPending();}
}
async function getSharedDocumentsState(force=false){
 if(!session||!opened||restoring||needsAuth||navigator.onLine===false)throw Error('برای دریافت مدارک به اینترنت و حساب فعال نیاز است.');
 if(force||!docCloudAt||(conflicted&&Date.now()-docCloudAt>15000)){
  if(busy)throw Error('همگام‌سازی در حال اجراست؛ دوباره امتحان کنید.');
  const account=prefix,remote=await cloud(),p=remote?.payload?validate(remote.payload):null;
  if(!session||prefix!==account)throw Error('حساب کاربری تغییر کرده است.');await rememberCloudDocuments(p);
 }
 const raw=envelopeOK('documents',docCloud),local=envelopeOK('documents',await privateRead(privateSpecs.documents.db,privateSpecs.documents.key)),base=docsCommon();
 if(!raw)return {raw:null,state:local?'local-only':'empty',at:docCloudAt};
 if(raw===local)return {raw,state:'same',at:docCloudAt};
 if(!local)return {raw,state:'receive',at:docCloudAt};
 const lh=await docHash(local),rh=await docHash(raw);
 const state=base===lh&&lh!==rh?'receive':base===rh||docsPending()===rh?'upload':'conflict';
 return {raw,state,at:docCloudAt};
}
async function acceptDocumentsVersion(raw){
 if(!session||!raw||raw!==docCloud)throw Error('نسخه ابری تغییر کرده؛ دوباره دریافت کنید.');
 const local=await privateRead(privateSpecs.documents.db,privateSpecs.documents.key);
 if(local!==raw)throw Error('دریافت مدارک تأیید نشد.');
 localStorage.setItem(docsBaseKey(),await docHash(raw));localStorage.removeItem(docsPendingKey());return true;
}
async function getSharedDocuments(){const r=await getSharedDocumentsState(true);if(!r.raw)throw Error('هنوز مدارک خصوصی در ابر ثبت نشده‌اند. ابتدا روی دستگاه دارای مدارک، ارسال رمزگذاری‌شده را بزنید.');return r.raw;}
function documentsChanged(){schedulePending();}
async function showMirrorStatus(){try{const m=await getMirror(),own=m&&m.device===localStorage.getItem(privateMirrorDeviceKey());if($('privateBackupStatus'))$('privateBackupStatus').textContent=m?'نسخه خصوصی: '+new Date(m.at).toLocaleString('fa-IR-u-ca-persian-nu-latn')+(own?' · منبع گاوصندوق/پشتیبان قبلی':' · منبع گاوصندوق دستگاه دیگر')+(m.documents?' · همگام‌سازی مدارک فعال':''):'پشتیبان خصوصی ابری هنوز فعال نیست؛ پشتیبان دستی همچنان کامل است.';}catch{}}
async function restorePrivate(bundle){
 if(!bundle)return 0;const checked=privateBundleOK(bundle),old=await livePrivate();let done=[];
 try{for(const kind of Object.keys(privateSpecs)){if(checked[kind]===null||checked[kind]===old[kind])continue;const s=privateSpecs[kind];await privateWrite(s.db,s.key,checked[kind],old[kind]);done.push(kind);}if(done.includes('documents')){localStorage.removeItem(docsBaseKey());localStorage.removeItem(docsPendingKey());if(checked.documents===docCloud)await acceptDocumentsVersion(checked.documents);}return done.length;}
 catch(e){let rolled=true;for(const k of done.reverse()){const s=privateSpecs[k];try{await privateWrite(s.db,s.key,old[k],checked[k]);}catch{rolled=false;}}throw Error(rolled?'بازیابی بخش خصوصی انجام نشد؛ نسخه خصوصی قبلی حفظ شد.':'بازیابی بخش خصوصی ناقص است؛ فایل پشتیبان را نگه دارید.');}
}
async function completeSnapshot(){
 const shared=await snapshot(false),live=await livePrivate(),previousDocuments=envelopeOK('documents',await privateRead(privateSpecs.documents.db,'previousDocuments')),conflictDocuments=checkedConflictCopies(await privateRead(privateSpecs.documents.db,docsConflictKey));validate(shared);
 const deviceStorage={};for(const k of ["mindNotebookLocalV1","mindNotebookScopeV1","shopAutoBackupConfig","shopFinanceArchiveLast_v2","shopAccordionState"]) {const v=storage.getItem(k);if(v!==null)deviceStorage[k]=v;}
 let remotePrivate=null,remoteShared=null,remoteChecked=false,remoteRevision=null;
 if(session&&opened&&!needsAuth&&navigator.onLine!==false&&!busy&&!restoring){
  try{const r=await cloud();if(r?.payload){const p=validate(r.payload);remoteChecked=true;remoteRevision=Number(r.revision);if(await digest(p)!==await digest(shared))remoteShared=p;if(p.privateBackup)remotePrivate=privateBundleOK(p.privateBackup,true);}}catch{}
 }
 return {format:'easytechno-complete-v2',exportedAt:new Date().toISOString(),shared,deviceStorage,revision,remoteRevision,...(remoteShared?{remoteShared}:{}),private:live,...(remotePrivate?{remotePrivate}:{}),...(previousDocuments?{previousDocuments}:{}),...(conflictDocuments.length?{conflictDocuments}:{}),remoteChecked};
}
function backupInventory(p){
 const read=k=>{try{return JSON.parse(p.shared.storage[k]||'null')||{};}catch{return {};}};
 const s=read('productsWindows11RTL_v1'),a=read('shopIndependentAccounts_v1'),r=read('shopCalendarReminders_v1'),trades=s.etCommerce?.trades||[],services=s.etFinance?.serviceInvoices||[];
 const invoices=new Set(trades.map(t=>t.invoiceId?'invoice:'+t.invoiceId:'legacy:'+t.id));
 const active=new Set(trades.filter(t=>!t.voided).map(t=>t.invoiceId?'invoice:'+t.invoiceId:'legacy:'+t.id));
 const count=x=>Array.isArray(x)?x.length:0;
 const docs=[['این دستگاه',p.private.documents],['نسخه ابری ذخیره‌شده',p.shared.privateBackup?.documents],['آخرین نسخه ابری',p.remotePrivate?.documents],['نسخه قبلی محفوظ',p.previousDocuments],...(p.conflictDocuments||[]).map((x,i)=>['نسخه محفوظ اختلاف '+(i+1),x.raw])].filter(([,v])=>v);
 const unique=[];for(const [label,raw] of docs){const found=unique.find(x=>x.raw===raw);if(found)found.label+=' / '+label;else unique.push({label,raw});}
 return {lines:['کالا: '+count(s.products),'فاکتور معامله: '+invoices.size+' (فعال یا دارای ردیف فعال: '+active.size+')','فاکتور خدمات مستقل: '+count(services),'مشتریان بدهکار / پرونده: '+count(s.etCommerce?.debts),'گردش حساب دوطرفه: '+count(s.etCommerce?.accountEntries),'پیش‌فاکتورهای غیرقطعی: '+count(s.etCommerce?.quotes),'اشخاص دارای حساب: '+count(a.people),'گردش حساب اشخاص: '+count(a.ledger),'یادآوری: '+count(r),'گردش‌های دستی مالی: '+count(s.etFinance?.records),'هزینه‌های ثبت‌شده: '+count(s.etOffice?.expenses),'اسناد عمومی: '+count(p.shared.documents),'آرشیو رمزگذاری‌شده گاوصندوق: '+([p.private.vault,p.shared.privateBackup?.vault,p.remotePrivate?.vault].some(Boolean)?'موجود':'ناموجود')],docs:unique};
}
async function backupReport(p){
 const inv=backupInventory(p),lines=inv.lines.slice();
 if(!inv.docs.length)lines.push('مدارک شخصی رمزگذاری‌شده: در نسخه‌های قابل دسترس موجود نیست.');
 else{
  let countPassword=null;
  if(confirm('برای شمارش دقیق مدارک شخصی، رمز اصلی مدارک را یک‌بار وارد می‌کنید؟ اگر انصراف دهید، فایل رمزگذاری‌شده همچنان به‌طور کامل پشتیبان گرفته می‌شود.'))countPassword=prompt('رمز اصلی مدارک شخصی (نه رمز پشتیبان):');
  const getCount=$('dashboard')?.contentWindow?.etCountPrivateDocuments;
  for(const item of inv.docs){let desc='آرشیو رمزگذاری‌شده موجود؛ تعداد بدون باز کردن نامعلوم';if(countPassword&&getCount)try{const n=await getCount(item.raw,countPassword);desc=n.records+' مدرک، '+n.files+' فایل';}catch{desc='آرشیو موجود؛ شمارش با این رمز ممکن نشد';}lines.push('مدارک شخصی ('+item.label+'): '+desc);}
  countPassword=null;
  if(inv.docs.length>1)lines.push('توجه: چند نسخه متفاوت مدارک وجود دارد؛ همه نسخه‌های قابل دسترسی در فایل رمزگذاری‌شده حفظ شده‌اند.');
 }
 try{lines.push('سوابق تأیید و امضا: '+JSON.parse(p.shared.storage.shopInvoiceApprovals_v1||'[]').length);}catch{}
 lines.push(p.deviceStorage?.mindNotebookLocalV1?'دفترچه ذهن محلی: در فایل محفوظ است.':'دفترچه ذهن محلی: موجود نیست.');
 lines.push(p.remoteShared?'نسخه دستگاه و نسخه متفاوت سرور هر دو در فایل محفوظ‌اند.':p.remoteChecked?'نسخه ابری بررسی شد؛ نسخه متفاوتی یافت نشد.':'آخرین نسخه ابری تأیید نشد؛ پشتیبان از نسخه در دسترس دستگاه تهیه شد.');
 return lines.join('\n');
}
function choosePrivateCopy(kind,choices){
 const distinct=[];for(const [label,raw] of choices){if(raw&&!distinct.some(v=>v.raw===raw))distinct.push({label,raw});}
 if(distinct.length<=1)return distinct[0]?.raw??null;
 const label=kind==='documents'?'مدارک':'گاوصندوق';
 const n=prompt('فایل چند نسخه متفاوت '+label+' دارد. نسخه مورد نظر را با شماره انتخاب کنید؛ 0 = این بخش بازیابی نشود.\n'+distinct.map((v,i)=>(i+1)+' - '+v.label).join('\n'),'0');
 if(n===null||n.trim()==='0')return null;const idx=Number(n);if(!Number.isInteger(idx)||idx<1||idx>distinct.length)throw Error('شماره نسخه خصوصی معتبر نیست.');return distinct[idx-1].raw;
}
async function restoreMirrorOnly(){
 if(!session||!opened||busy||approvalWriting||restoring)return;
 try{const m=await getMirror();if(!m)throw Error('نسخه خصوصی مشترک موجود نیست.');if(!confirm('گاوصندوق و مدارک خصوصی این دستگاه با نسخه رمزگذاری‌شده مشترک جایگزین شوند؟ ابتدا از نسخه فعلی پشتیبان بگیرید. برای بازکردن داده‌ها، رمز اصلی همان نسخه لازم است.'))return;frame(false);try{const n=await restorePrivate(m);alert('بخش‌های خصوصی بازیابی‌شده: '+n+'؛ رمز اصلی لازم است.');}finally{frame(true);}}catch(e){alert(e.message);}
}

function download(bytes,name){const url=URL.createObjectURL(new Blob([bytes],{type:"application/octet-stream"})),a=document.createElement("a");a.href=url;a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(url),2000);}
async function derive(pass,salt,usage){const k=await crypto.subtle.importKey("raw",enc.encode(pass),"PBKDF2",false,["deriveKey"]);return crypto.subtle.deriveKey({name:"PBKDF2",hash:"SHA-256",salt,iterations:600000},k,{name:"AES-GCM",length:256},false,[usage]);}
async function encrypt(payload,pass){const salt=crypto.getRandomValues(new Uint8Array(16)),iv=crypto.getRandomValues(new Uint8Array(12)),key=await derive(pass,salt,"encrypt");const gz=await new Response(new Blob([JSON.stringify(payload)]).stream().pipeThrough(new CompressionStream("gzip"))).arrayBuffer();const ct=await crypto.subtle.encrypt({name:"AES-GCM",iv,additionalData:enc.encode("ETBK1")},key,gz);return new Blob([enc.encode("ETBK1"),salt,iv,ct]);}
async function decrypt(blob,pass){if(blob.size>120*1024*1024)throw Error("حجم فایل پشتیبان بیش از حد مجاز است.");const bytes=new Uint8Array(await blob.arrayBuffer());if(dec.decode(bytes.slice(0,5))!=="ETBK1"||bytes.length<49)throw Error("ساختار پشتیبان رمزگذاری‌شده معتبر نیست");const key=await derive(pass,bytes.slice(5,21),"decrypt");let plain;try{plain=await crypto.subtle.decrypt({name:"AES-GCM",iv:bytes.slice(21,33),additionalData:enc.encode("ETBK1")},key,bytes.slice(33));}catch{throw Error("رمز اشتباه است یا فایل کامل نیست");}const reader=new Blob([plain]).stream().pipeThrough(new DecompressionStream("gzip")).getReader();let total=0;const chunks=[];try{while(true){const {done,value}=await reader.read();if(done)break;total+=value.byteLength;if(total>160*1024*1024)throw Error("حجم بازشده پشتیبان بیش از حد مجاز است.");chunks.push(value);}}catch(e){await reader.cancel().catch(()=>{});throw e;}return JSON.parse(await new Blob(chunks).text());}
async function backup(){if(!session)return;try{
 const p=await completeSnapshot(),report=await backupReport(p);
 if(!confirm('گزارش محتوای فایل پشتیبان\n\n'+report+'\n\nدانلود فایل رمزگذاری‌شده انجام شود؟'))return;
 const pass=prompt("رمز مستقل پشتیبان را وارد کنید (حداقل ۱۲ نویسه). بدون آن بازیابی ممکن نیست.");if(pass===null)return;if(pass.length<12)return alert("رمز باید حداقل ۱۲ نویسه باشد.");if(prompt("رمز پشتیبان را دوباره وارد کنید")!==pass)return alert("تکرار رمز یکسان نیست.");
 const blob=await encrypt(p,pass);const check=await decrypt(blob,pass);validateRestore(check.shared);if(await digest(check.shared)!==await digest(p.shared))throw Error("تأیید سلامت پشتیبان ناموفق بود.");
 try{await stableArchivePut(blob,"manual");}catch(e){alert("آرشیو محلی ثبت نشد؛ فایل دانلودی را حتماً بیرون از مرورگر نگه دارید.");}download(blob,"EasyTechno-"+new Date().toISOString().replace(/[:.]/g,"-")+".etbackup");
 }catch(e){alert(e.message);}}
function validateRestore(p){validate(p);if(!Object.hasOwn(p.storage,"productsWindows11RTL_v1"))throw Error("فایل فاقد اطلاعات اصلی فروشگاه است و قابل بازیابی نیست.");return p;}
function legacy(p){if(p.format==="easytechno-cloud-v1")return validateRestore(p);if(p.format!=="shop-complete-with-documents"||!p.data||!Array.isArray(p.data.products)||!Array.isArray(p.data.people)||!Array.isArray(p.data.ledger)||!Array.isArray(p.data.reminders)||!Array.isArray(p.documents))throw Error("برای انتقال از فایل پشتیبان کامل JSON شامل اسناد (نسخه ۶) استفاده کنید.");const d=p.data,local={};for(const [k,v] of Object.entries(p.localSettings||{})){if(canSync(k)&&typeof v==="string")local[k]=v;}local.productsWindows11RTL_v1=JSON.stringify({...d,people:undefined,ledger:undefined});local.shopCalendarReminders_v1=JSON.stringify(d.reminders);local.shopIndependentAccounts_v1=JSON.stringify({people:d.people,ledger:d.ledger});return validateRestore({format:"easytechno-cloud-v1",storage:local,documents:p.documents});}
async function restore(files){
 $("restoreFile").value="";
 if(!files.length||restoring)return;
 if(approvalWriting)return alert("ابتدا ثبت امضا پایان یابد.");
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
  let p,privateSection=null,archivedConflicts=[],deviceRestore=null,restorePassword=null;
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
   const pass=prompt("رمز پشتیبان رمزگذاری‌شده:");restorePassword=pass;
   if(pass===null){msg("بازیابی لغو شد.");return;}
   const decoded=await decrypt(new Blob(sorted),pass);if(decoded.format==="easytechno-complete-v2"){p=legacy(decoded.shared);if(decoded.remoteShared){const other=validateRestore(decoded.remoteShared);const choice=prompt("پشتیبان شامل دو نسخه است. 1 = دستگاه مبدأ، 2 = نسخه سرور هنگام پشتیبان‌گیری. برای لغو انصراف دهید.","1");if(!["1","2"].includes(choice))return;if(choice==="2")p=other;}if(decoded.deviceStorage){deviceRestore=validateDeviceBackup(decoded.deviceStorage);if(!confirm("دفترچه ذهن محلی و تنظیمات محلی موجود در فایل نیز روی این دستگاه بازیابی شوند؟"))deviceRestore=null;}const localPrivate=privateBundleOK(decoded.private),saved=p.privateBackup?privateBundleOK(p.privateBackup,true):null,remote=decoded.remotePrivate?privateBundleOK(decoded.remotePrivate,true):null;archivedConflicts=checkedConflictCopies(decoded.conflictDocuments);
    privateSection={vault:choosePrivateCopy('vault',[['دستگاه مبدأ',localPrivate.vault],['نسخه ابری ذخیره‌شده',saved?.vault],['آخرین نسخه ابری فایل',remote?.vault]]),documents:choosePrivateCopy('documents',[['دستگاه مبدأ',localPrivate.documents],['نسخه ابری ذخیره‌شده',saved?.documents],['آخرین نسخه ابری فایل',remote?.documents],['نسخه قبلی محفوظ',envelopeOK('documents',decoded.previousDocuments??null)],...archivedConflicts.map((x,i)=>['نسخه محفوظ اختلاف '+(i+1),x.raw])])};
    if(remote){const candidate={...p,privateBackup:remote};try{p=validate(candidate);}catch(e){if(!confirm('نسخه ابری جدید همراه با اطلاعات مشترک از حد مجاز حجم سرور بیشتر است. نسخه خصوصی جداگانه انتخاب‌شده بازیابی می‌شود ولی نسخه جدید ابری در فایل پشتیبان محفوظ خواهد ماند. ادامه؟'))throw e;}}}else{p=legacy(decoded);if(p.privateBackup)privateSection=privateBundleOK(p.privateBackup);}
  }
  if(!confirm("بازیابی اطلاعات و "+p.documents.length+" سند؟ نسخه فعلی ابتدا در سرور ذخیره و سپس جایگزین می‌شود.")){
   msg("بازیابی لغو شد.");return;
  }
  if(privateSection&&(privateSection.vault||privateSection.documents)&&!confirm("بخش‌های خصوصی موجود در فایل نیز روی همین دستگاه جایگزین شوند؟ برای بازکردن بخش‌ها رمز اصلی گاوصندوق و مدارک لازم است. اگر انصراف بزنید فقط داده مشترک برمی‌گردد."))privateSection=null;
  validateRestore(p);
  const financialCheck=dashboard.contentWindow?.etValidateRestoreCommerce;if(typeof financialCheck!=='function')throw Error('کنترل مالی در دسترس نیست؛ برنامه را دوباره باز کنید.');financialCheck(p.storage.productsWindows11RTL_v1);
  if(!(await refresh(false,true)))throw Error("همگام‌سازی قبل از بازیابی تأیید نشد؛ اطلاعات قبلی تغییر نکرده است.");
  const checkpointPass=restorePassword&&restorePassword.length>=12?restorePassword:prompt("رمز مستقل حداقل ۱۲ نویسه برای نسخه نجات قبل از بازیابی:");
  if(!checkpointPass||checkpointPass.length<12)throw Error("بدون نسخه نجات رمزگذاری‌شده بازیابی انجام نمی‌شود.");
  const checkpoint=await completeSnapshot(),checkpointBlob=await encrypt(checkpoint,checkpointPass);await decrypt(checkpointBlob,checkpointPass);
  await stableArchivePut(checkpointBlob,"checkpoint");download(checkpointBlob,"EasyTechno-before-restore-"+Date.now()+".etbackup");
  if(!confirm("نسخه نجات رمزگذاری‌شده آماده و در آرشیو محلی ثبت شد. فایل دانلودی را خارج از مرورگر نگه دارید. بازیابی ادامه پیدا کند؟"))return;
  if(archivedConflicts.length&&privateSection)await preserveConflictCopies(archivedConflicts);
  busy=true;ownBusy=true;
  const local=validate(await snapshot()),h=await digest(local);
  if(h!==syncedDigest)await commit(local);
  frame(false);closed=true;
  await commit(p,true);committed=true;
  await apply(p);
  let privateError=null,n=0;try{n=await restorePrivate(privateSection);if(deviceRestore)restoreDeviceBackup(deviceRestore);}catch(e){privateError=e.message;}
  frame(true);closed=false;
  alert(privateError?"نسخه مشترک بازیابی شد؛ "+privateError:"بازیابی نسخه مشترک انجام شد. بخش‌های خصوصی بازیابی‌شده: "+n);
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
function networkError(err){return navigator.onLine===false||err?.name==='TypeError'||err?.name==='AbortError'||err?.code==='ET_OFFLINE'||[408,425,429,500,502,503,504].includes(err?.status);}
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
// Bounded in-memory cache compares exact serialized content before reusing a hash.
const sectionHashCache=new Map();
async function fingerprint(p){
 const entries=[...Object.entries(p.storage).map(([k,v])=>['key:'+k,v]),...p.documents.map(d=>['doc:'+d.id,JSON.stringify({id:d.id,owner:d.owner,name:d.name,type:d.type,created:d.created,data:d.data})]),...(p.privateBackup?[['private:mirror',JSON.stringify(privateBundleOK(p.privateBackup,true))]]:[])];
 const account=prefix,out={},next=new Map();let bytes=0;
 for(const [k,v] of entries){
  const prior=sectionHashCache.get(k);out[k]=prior?.account===account&&prior.value===v?prior.hash:await hashText(v);
  if(typeof v==='string'&&bytes+v.length*2<=8*1024*1024){next.set(k,{account,value:v,hash:out[k]});bytes+=v.length*2;}
 }
 if(account===prefix){sectionHashCache.clear();for(const [k,v] of next)sectionHashCache.set(k,v);}
 return out;
}
function baselineDifference(a,b){if(!a)return null;return [...new Set([...Object.keys(a),...Object.keys(b)])].filter(k=>a[k]!==b[k]).length;}
function updateOfflineUi(){
 const profile=getProfile(),enabled=!!(session&&profile?.userId===session.user?.id);
 $('offlineLoginForm').hidden=!profile;
 $('offlineManage').textContent=enabled?'تنظیم آفلاین':'فعال‌سازی آفلاین';
 $('offlineLock').hidden=!session;
 $('offlineReauth').hidden=!needsAuth;
 $('offlineModeText').textContent=conflicted?'اختلاف نسخه':needsAuth?'ورود آنلاین لازم است':knownOffline||navigator.onLine===false?'آفلاین · ذخیره روی دستگاه':busy?'در حال بررسی':'اتصال آنلاین';
 $('offlinePendingText').textContent=dirtyCount===null?'وضعیت تغییرات: در حال بررسی':dirtyCount===0?'تغییر ارسال‌نشده: ندارد':dirtyCount<0?'تغییرات محلی در انتظار ارسال':dirtyCount+' بخش تغییرکرده در انتظار ارسال';
 if($('syncDetails')){
  const retry=Math.max(0,Math.ceil((syncNotBefore-Date.now())/1000));
  const metrics=syncLastDuration===null?'—':(syncLastDuration/1000).toFixed(1)+' s · '+(syncLastUpload/1024).toFixed(1)+' KB ↑';
  $('syncDetails').textContent='V34 · '+(retry&&syncMode!=='manual'?'وقفه موقت شبکه · '+metrics:metrics);
 }
 $('offlineSyncTime').textContent=lastSyncAt?'آخرین تأیید: '+new Date(lastSyncAt).toLocaleString('fa-IR-u-ca-persian-nu-latn'):'آخرین تأیید: —';
 $('restore').disabled=knownOffline||navigator.onLine===false||needsAuth;
}
async function inspectPending(p=null,d=null){
 if(!opened||!prefix)return;
 const generation=++dirtyGeneration,account=prefix,writeStart=writeGeneration;
 try{p=p||await snapshot();d=d||await digest(p);let count=d===syncedDigest?0:baselineDifference(baseline,await fingerprint(p));if(count===null)count=-1;if(generation!==dirtyGeneration||writeStart!==writeGeneration||!opened||account!==prefix)return;dirtyCount=count;updateOfflineUi();}
 catch{if(generation===dirtyGeneration){dirtyCount=-1;updateOfflineUi();}}
}
let receivingShared=false,lastFullAudit=0;
let syncMode='smart',syncFailures=0,syncNotBefore=0,syncLastDuration=null,syncLastUpload=0,syncManualQueued=false;
const syncModes=['smart','fast','low','manual'];
const syncModeKey=()=>prefix+'__syncMode';
function syncPolicy(){
 const conn=navigator.connection||navigator.mozConnection||navigator.webkitConnection;
 const weak=!!(conn?.saveData||['slow-2g','2g','3g'].includes(conn?.effectiveType));
 const mobile=typeof matchMedia==='function'&&matchMedia('(max-width:1080px)').matches;
 if(syncMode==='manual')return {poll:0,delay:0,audit:60000};
 if(syncMode==='fast')return {poll:8000,delay:900,audit:60000};
 if(syncMode==='low'||syncMode==='smart'&&weak)return {poll:45000,delay:5000,audit:120000};
 return {poll:mobile?15000:12000,delay:1100,audit:90000};
}
function syncPhase(s,value=30,kind="prepare"){msg(s);syncProgressAdvance(value,kind);}
function syncSucceeded(){syncFailures=0;syncNotBefore=0;}
function syncFailed(){syncFailures=Math.min(syncFailures+1,6);syncNotBefore=Date.now()+Math.min(120000,5000*2**(syncFailures-1));}
function automaticSync(){
 if(!session||!opened||busy||approvalWriting||restoring||conflicted||needsAuth||navigator.onLine===false||document.hidden||syncMode==='manual'||Date.now()<syncNotBefore)return;
 void refresh();
}
function setSyncTimer(){
 clearInterval(timer);timer=null;
 const ms=syncPolicy().poll;if(ms)timer=setInterval(automaticSync,ms);
}
function requestManualSync(){
 if(restoring)return;
 if(busy){syncManualQueued=true;return;}
 void refresh(true);
}
function configureSyncMode(){
 try{const stored=localStorage.getItem(syncModeKey());syncMode=syncModes.includes(stored)?stored:'smart';}catch{syncMode='smart';}
 if($('syncMode'))$('syncMode').value=syncMode;
 setSyncTimer();
}
function schedulePending(){
 if(!opened||receivingShared)return;writeGeneration++;dirtyGeneration++;dirtyCount=-1;updateOfflineUi();clearTimeout(dirtyTimer);
 const policy=syncPolicy();if(!policy.poll)return;
 // Batch bursts of edits; do not repeatedly retry a weak or disconnected network.
 const send=()=>{if(!opened||restoring||conflicted||needsAuth||navigator.onLine===false||syncMode==='manual'||document.hidden)return;if(Date.now()<syncNotBefore)return;if(busy||approvalWriting){dirtyTimer=setTimeout(send,1000);return;}automaticSync();};
 dirtyTimer=setTimeout(send,policy.delay);
}
async function acknowledge(p,rr,d){
 const hash=d||await digest(p),fp=await fingerprint(p);
 dirtyGeneration++;revision=rr;syncedDigest=hash;baseline=fp;lastSyncAt=new Date().toISOString();mindCheckedAt=Date.now();mindReceiveDeferred=false;
 setMeta();clearPending();knownOffline=false;needsAuth=false;dirtyCount=0;updateOfflineUi();try{await rememberCloudDocuments(p);}catch{}
}
// A failed response can mean the server already committed the snapshot. Compare exact
// content and the preceding revision before acknowledging it; don't replay any invoice.
async function reconcileRemote(local,localDigest,remote){
 if(!remote?.payload||!Number.isSafeInteger(Number(remote.revision)))return false;
 const validated=validate(remote.payload),rr=Number(remote.revision),serverDigest=await digest(validated),pending=readPending();
 if(rr<revision)return false;
 const exact=serverDigest===localDigest;
 const acknowledgedAttempt=pending?.kind==='sync'&&pending.expected+1===rr&&pending.digest===serverDigest;
 if(!exact&&!acknowledgedAttempt){
  if(!baseline)return false;
  const [lf,rf]=await Promise.all([fingerprint(local),fingerprint(validated)]),isPrivate=k=>k==='private:mirror';
  const nonPrivateSame=[...new Set([...Object.keys(baseline),...Object.keys(rf)])].filter(k=>!isPrivate(k)).every(k=>baseline[k]===rf[k]);
  if(!nonPrivateSame||lf['private:mirror']!==baseline['private:mirror'])return false;
  const old=await getMirror(),oldHash=old?await hashText(JSON.stringify(privateBundleOK(old,true))):undefined;
  if(oldHash!==baseline['private:mirror'])return false;
  await writeMirror(validated.privateBackup??null,old);
 }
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
async function interpretAssistant(text){
 if(cfg.assistantOnline!==true)throw Error('سرویس آنلاین تنظیم نشده است.');
 if(!session||!opened||localMode||needsAuth||navigator.onLine===false)throw Error('ورود آنلاین به حساب لازم است.');
 if(typeof text!=='string'||!text.trim()||text.length>2000)throw Error('متن فرمان نامعتبر است.');
 // This request contains only the text explicitly approved by the user, never a business snapshot.
 const result=await api('/functions/v1/easytechno-assistant',{method:'POST',body:JSON.stringify({text:text.trim()})});
 if(!result||!['command','answer','clarify'].includes(result.kind)||typeof result.text!=='string'||!result.text.trim()||result.text.length>4000)throw Error('پاسخ سرویس آنلاین نامعتبر است.');
 return {kind:result.kind,text:result.text};
}
async function getMindSyncState(){
 const account=prefix,raw=storage.getItem(mindKey);
 let fp;
 if(raw!==null){if(mindFingerprintCache?.account===account&&mindFingerprintCache.raw===raw)fp=mindFingerprintCache.fp;else{fp=await hashText(raw);if(account===prefix&&raw===storage.getItem(mindKey))mindFingerprintCache={account,raw,fp};}}
 const sameAccount=account===prefix&&!!session&&opened,remote=baseline?.['key:'+mindKey];
 const online=sameAccount&&!needsAuth&&!knownOffline&&navigator.onLine!==false;
 const checked=!!mindCheckedAt&&Date.now()-mindCheckedAt<60000;
 const synchronized=!!baseline&&fp===remote&&!!mindCheckedAt;
 const canCreate=online&&checked&&!mindReceiveDeferred&&!busy&&!restoring&&!conflicted&&raw===null&&!!baseline&&remote===undefined;
 return {canCreate,synchronized,hasLocal:raw!==null,hasRemote:remote!==undefined,revision,online,checked,
  status:!sameAccount?'waiting':conflicted?'conflict':needsAuth?'login':!online?'offline':busy||restoring?'checking':mindReceiveDeferred?'deferred':!checked?'waiting':!synchronized?'pending':raw===null?'empty':'synced'};
}
async function confirmMindCreation(){
 const r=await getMindSyncState();if(!r.canCreate)return false;
 const account=prefix,expected=revision;
 try{
  const remote=await cloudRevision();
  if(prefix!==account||revision!==expected||busy||restoring||conflicted||Number(remote?.revision||0)!==expected||storage.getItem(mindKey)!==null)return false;
  mindCheckedAt=Date.now();return true;
 }catch{return false;}
}
async function syncMindShared(){
 if(!busy&&!restoring&&opened&&session)await refresh(true);
 return getMindSyncState();
}
// Restricted merchant portal methods; no anonymous receipt API is exposed through this bridge.
let portalPollAt=0,portalPollGeneration=0;
const portalMethods=new Set(['create','inbox','page_v45','page_v48','page_v51','archive_v51','finalize_v48','count','receipt','claim','finish','reject','links','revoke']);
async function acceptRpc(action,p={}){
 if(!session||!opened||needsAuth||!['health','export','issue','history','proof','profile_get','profile_save','reminder','revoke','schedule_list','schedule_enable','schedule_cancel','schedule_cancel_all','sms_control_get','sms_control_set'].includes(action))throw Error('ابتدا آنلاین وارد شوید.');
 if(action==='schedule_enable'){
  if(busy||restoring||conflicted||knownOffline||navigator.onLine===false||!syncedDigest)throw Error('ابتدا همگام‌سازی کامل کنید.');
  const account=prefix,raw=storage.getItem('productsWindows11RTL_v1'),remote=await cloud();
  if(account!==prefix||raw!==storage.getItem('productsWindows11RTL_v1')||Number(remote?.revision)!==revision||remote?.payload?.storage?.productsWindows11RTL_v1!==raw)throw Error('ابتدا همگام‌سازی کامل کنید.');
 }
 return api('/functions/v1/et-accept-v35',{method:'POST',body:JSON.stringify({...p,action}),timeoutMs:action==='proof'?8000:45000});
}
async function portalRpc(method,args={}){
 if(!session||!opened||!portalMethods.has(method)||needsAuth)throw Error('ابتدا آنلاین وارد شوید.');
 return api('/rest/v1/rpc/et_portal_'+method,{method:'POST',body:JSON.stringify(args),timeoutMs:25000});
}
async function portalPoll(force=false){
 const button=$('portalInbox');if(!button||!opened||!session)return;
 let cfg;try{cfg=JSON.parse(storage.getItem('shopPortalBank_v1')||'null');}catch{}
 if(!cfg?.portal){button.hidden=true;return;}button.hidden=false;
 if(!force&&Date.now()-portalPollAt<60000)return;
 if(navigator.onLine===false||needsAuth)return;
 const account=prefix,seq=++portalPollGeneration;portalPollAt=Date.now();
 try{const data=await portalRpc('count');if(account!==prefix||seq!==portalPollGeneration)return;const n=Number(data?.count)||0;button.textContent='رسیدهای دریافتی'+(n?' ('+n+')':'');}catch{if(account===prefix&&seq===portalPollGeneration)button.textContent='رسیدهای دریافتی';}
}
async function portalVerifyReceipt(v){
 if(!/^[0-9a-f-]{36}$/i.test(v.id)||!Number.isSafeInteger(v.amount)||v.amount<=0||typeof v.image!=='string')throw Error('رسید نامعتبر است.');
 const account=prefix,deadline=Date.now()+20000;while((busy||approvalWriting)&&Date.now()<deadline&&account===prefix)await new Promise(r=>setTimeout(r,350));
 if(account!==prefix||busy||approvalWriting||restoring||conflicted||needsAuth)throw Error('صبر کنید و همگام‌سازی را کامل کنید؛ سپس تأیید رسید را دوباره بزنید.');
 if(!(await refresh(true))||account!==prefix||conflicted||dirtyCount!==0)throw Error('گردش محلی ممکن است ثبت شده باشد؛ همگام‌سازی هنوز تأیید نشده است. دوباره همان رسید را بررسی کنید.');
 try{const result=await portalRpc('finalize_v48',{p_id:v.id});if(result?.status==='approved')return {finalized:true};if(result?.status==='unverified')throw Error('گردش و تصویر در نسخه ابری هنوز کامل نیستند؛ رسید به بخش تکمیل تأیید منتقل شد.');}catch(e){if(e?.serverCode!=='PGRST202')throw e;}
 const remote=await cloud();if(account!==prefix)throw Error('حساب تغییر کرد.');const p=validate(remote?.payload),s=JSON.parse(p.storage.productsWindows11RTL_v1),m='ETP:'+v.id,rows=[];
 for(const d of s.etCommerce?.debts||[])for(const ev of d.events||[])if(ev.type==='payment'&&String(ev.note||'').split(' | ').includes(m))rows.push(ev);
 for(const x of s.etCommerce?.accountEntries||[])if(x.type==='receipt'&&x.note===m)rows.push(x);
 if(rows.some(r=>r.date!==v.date)||rows.reduce((n,r)=>n+r.amount,0)!==v.amount||!p.documents.some(d=>d.id==='portal-receipt-'+v.id&&d.data===v.image))throw Error('گردش و تصویر در نسخه ابری دقیقاً تأیید نشدند؛ دوباره بررسی کنید.');
 return {finalized:false};
}
function attachSession(){
 window.EasyTechnoSession={storage,dbPrefix:prefix,saveApprovalArchive,acceptRpc,portalRpc,portalPoll,portalVerifyReceipt,getMindSyncState,syncMindShared,confirmMindCreation,onlineAssistantEnabled:cfg.assistantOnline===true,interpretAssistant,backup,publishDocuments:publishPrivateDocuments,getSharedDocuments,getSharedDocumentsState,acceptDocumentsVersion,documentsChanged,resolveDocumentsConflict,preserveDocumentsConflictCopies,listDocumentsConflictCopies,restore:()=>{if(navigator.onLine===false||knownOffline||needsAuth)return alert('بازیابی نسخه مشترک به اتصال آنلاین نیاز دارد.');$('restoreFile').click();},dashboardReady};
}
function exposeWorkspace(){
 if(!opened)applyStartupTheme();
 $('gate').hidden=true;$('workspace').hidden=false;clearInterval(timer);
 configureSyncMode();
 updateOfflineUi();void portalPoll(true);
}
async function beginOffline(pass){
 const p=getProfile();if(!p)throw Error('ابتدا در حالت آنلاین قابلیت آفلاین را فعال کنید.');
 const unlocked=await openProfile(p,pass);
 prefix='et-online:'+p.userId+':';const meta=readMeta();
 if(!meta||!Number.isSafeInteger(meta.revision)||meta.revision<0||!/^[a-f0-9]{64}$/.test(meta.digest)||!storage.getItem('productsWindows11RTL_v1'))throw Error('نسخه محلی معتبر یافت نشد؛ ابتدا با اینترنت وارد شوید.');
 await acquireTab();await loadApprovalArchive();offlineProfile=p;offlineKey=unlocked.key;
 session={user:{id:p.userId},refresh_token:unlocked.refreshToken,access_token:null,until:0};
 revision=meta.revision;syncedDigest=meta.digest;baseline=meta.fingerprints||null;lastSyncAt=meta.lastSyncAt||null;
 localMode=true;knownOffline=navigator.onLine===false;needsAuth=!session.refresh_token;dirtyCount=-1;attachSession();frame(true);exposeWorkspace();
 msg('نسخه محلی باز شد؛ تغییرات روی دستگاه ذخیره می‌شوند.');if(!knownOffline&&!needsAuth&&syncMode!=='manual')void refresh();else void inspectPending();
}
// Stable diagnostics and encrypted, device-scoped recovery archive.
const stableDiagnostics=[];function stableRecord(kind){stableDiagnostics.push({at:new Date().toISOString(),kind});if(stableDiagnostics.length>100)stableDiagnostics.shift();}
let stableAutoPassword=null,stableArchiveBusy=false,stableAutoDay='',stableTimer=null,stableLockMinutes=0,stableActivity=Date.now();
function validateDeviceBackup(raw){
 if(!raw||typeof raw!=='object'||Array.isArray(raw))throw Error('ساختار بخش محلی پشتیبان نامعتبر است.');
 const allowed=new Set(['mindNotebookLocalV1','mindNotebookScopeV1','shopAutoBackupConfig','shopFinanceArchiveLast_v2','shopAccordionState']),out={};
 for(const [k,v] of Object.entries(raw)){if(!allowed.has(k)||typeof v!=='string'||v.length>6000000)throw Error('بخش محلی نامعتبر است.');if(k==='mindNotebookScopeV1'&&!['local','shared'].includes(v))throw Error('محل ذخیره دفترچه نامعتبر است.');if(k==='mindNotebookLocalV1'){const obj=JSON.parse(v);if(!obj||typeof obj!=='object'||Array.isArray(obj))throw Error('ساختار دفترچه محلی نامعتبر است.');}out[k]=v;}
 return out;
}
function restoreDeviceBackup(raw){
 const items=Object.entries(validateDeviceBackup(raw)),old=items.map(([k])=>[k,storage.getItem(k)]);
 try{for(const [k,v] of items){storage.setItem(k,v);if(storage.getItem(k)!==v)throw Error('ذخیره محلی تأیید نشد.');}}
 catch(e){for(const [k,v] of old)try{v===null?storage.removeItem(k):storage.setItem(k,v);}catch{}throw Error('بخش محلی بازیابی نشد؛ از فایل نجات استفاده کنید.');}
}
function stableArchiveDB(){
 if(!prefix)throw Error('حساب فعال نیست.');
 return new Promise((resolve,reject)=>{const req=indexedDB.open(prefix+'stable_recovery_v1',1);req.onupgradeneeded=()=>req.result.createObjectStore('archives',{keyPath:'id'});req.onsuccess=()=>resolve(req.result);req.onerror=()=>reject(req.error);});
}
async function stableArchiveList(){
 const db=await stableArchiveDB();return new Promise((res,rej)=>{const tx=db.transaction('archives','readonly'),req=tx.objectStore('archives').getAll();tx.oncomplete=()=>{db.close();res(req.result||[]);};tx.onerror=tx.onabort=()=>{db.close();rej(tx.error);};});
}
function stableKeepAuto(rows){
 const keep=new Set(),day=new Set(),week=new Set(),month=new Set();
 for(const r of rows.filter(r=>r.kind==='auto').sort((a,b)=>b.at.localeCompare(a.at))){
  const d=new Date(r.at),dd=r.at.slice(0,10),ww=Math.floor((Date.parse(dd)/86400000+3)/7),mm=dd.slice(0,7);
  if(day.size<30&&!day.has(dd)){day.add(dd);keep.add(r.id);}if(week.size<12&&!week.has(ww)){week.add(ww);keep.add(r.id);}if(month.size<12&&!month.has(mm)){month.add(mm);keep.add(r.id);}
 }
 return keep;
}
async function stableArchivePut(blob,kind){
 if(!session||!prefix)throw Error('حساب فعال نیست.');if(!(blob instanceof Blob)||!blob.size)throw Error('فایل پشتیبان نامعتبر است.');
 const at=new Date().toISOString(),id=at+'-'+crypto.randomUUID(),row={id,at,kind,blob,size:blob.size};const db=await stableArchiveDB();
 await new Promise((res,rej)=>{const tx=db.transaction('archives','readwrite');tx.objectStore('archives').put(row);tx.oncomplete=()=>{db.close();res();};tx.onabort=tx.onerror=()=>{db.close();rej(tx.error);};});
 // Retention is applied only to automatic snapshots; manual & rescue archives are never auto-deleted.
 if(kind==='auto')try{const all=await stableArchiveList(),keep=stableKeepAuto(all),db2=await stableArchiveDB();await new Promise((res,rej)=>{const tx=db2.transaction('archives','readwrite');for(const r of all)if(r.kind==='auto'&&!keep.has(r.id))tx.objectStore('archives').delete(r.id);tx.oncomplete=()=>{db2.close();res();};tx.onerror=tx.onabort=()=>{db2.close();rej(tx.error);};});}catch{}
 return row;
}
function stableStatus(text){const t=$('stableHealthStatus');if(t)t.textContent=text;}
async function stableHealthRender(){
 const box=$('stableHealthInfo'),list=$('stableArchiveList');if(!box||!list||!session)return;
 box.replaceChildren();const add=(k,v)=>{const p=document.createElement('p');p.textContent=k+' : '+v;box.append(p);};
 add('نسخه برنامه','27');add('همگام‌سازی',$('offlineModeText').textContent);add('آخرین تأیید',$('offlineSyncTime').textContent);add('در انتظار ارسال',$('offlinePendingText').textContent);
 add('پشتیبان خودکار این نشست',stableAutoPassword?'فعال':'غیرفعال');add('قفل خودکار',stableLockMinutes?stableLockMinutes+' دقیقه':'غیرفعال');
 try{const st=await navigator.storage?.estimate?.();if(st?.quota)add('فضای مصرف‌شده مرورگر',Math.round(st.usage/1048576)+' / '+Math.round(st.quota/1048576)+' مگابایت (برآورد)');}catch{}
 try{const rows=(await stableArchiveList()).sort((a,b)=>b.at.localeCompare(a.at));list.replaceChildren();if(!rows.length){list.textContent='هنوز پشتیبان رمزگذاری‌شده محلی ثبت نشده است.';return;}
 for(const r of rows){const line=document.createElement('div'),label=document.createElement('span'),button=document.createElement('button');label.textContent=new Date(r.at).toLocaleString('fa-IR')+' · '+({manual:'دستی',checkpoint:'نجات',auto:'خودکار'}[r.kind]||r.kind)+' · '+Math.ceil(r.size/1024)+' KB';button.type='button';button.textContent='دریافت';button.onclick=()=>download(r.blob,'EasyTechno-'+r.id.replace(/[:.]/g,'-')+'.etbackup');line.append(label,button);list.append(line);}
 }catch(e){stableStatus('آرشیو محلی قابل خواندن نیست: '+e.message);}
}
async function stableVerifyFile(file){
 const pass=prompt('رمز پشتیبان را برای بررسی سلامت وارد کنید. هیچ اطلاعاتی بازیابی نمی‌شود.');if(pass===null)return;
 const p=await decrypt(file,pass);if(p.format==='easytechno-complete-v2'){validateRestore(p.shared);if(p.remoteShared)validateRestore(p.remoteShared);if(p.deviceStorage)validateDeviceBackup(p.deviceStorage);privateBundleOK(p.private);if(p.previousDocuments)envelopeOK('documents',p.previousDocuments);if(p.conflictDocuments)checkedConflictCopies(p.conflictDocuments);}else legacy(p);
 stableStatus('رمزگشایی و کنترل ساختار فایل موفق بود. هیچ اطلاعاتی تغییر نکرد. بررسی منطقی کامل هنگام بازیابی همچنان ضروری است.');
}
async function stableAutoTick(force=false){
 if(!stableAutoPassword||stableArchiveBusy||busy||approvalWriting||restoring||!session||!opened||document.hidden)return;
 const day=new Date().toISOString().slice(0,10);
 if(!force&&stableAutoDay===day)return;
 stableArchiveBusy=true;const account=prefix,pass=stableAutoPassword;
 try{const existing=await stableArchiveList();if(!force&&existing.some(r=>r.kind==='auto'&&r.at.slice(0,10)===day)){stableAutoDay=day;return;}
 const p=await completeSnapshot();validateRestore(p.shared);const blob=await encrypt(p,pass);await decrypt(blob,pass);if(prefix!==account||stableAutoPassword!==pass)return;
 await stableArchivePut(blob,'auto');stableAutoDay=day;stableStatus('پشتیبان خودکار رمزگذاری‌شده در آرشیو دستگاه ثبت شد.');
 }catch(e){stableStatus('پشتیبان خودکار تأیید نشد: '+e.message);}finally{stableArchiveBusy=false;}
}
function stableTouch(){stableActivity=Date.now();}
function stableLockCheck(){
 if(!stableLockMinutes||!session||!opened||busy||approvalWriting||restoring||stableArchiveBusy||Date.now()-stableActivity<stableLockMinutes*60000)return;
 try{const w=$('dashboard')?.contentWindow;if(w?.etDebtViewBusy?.()||w?.etTradeViewBusy?.())return;const doc=w?.document;if(!doc||doc.getElementById('dashboardPage')?.classList.contains('hidden')||doc.querySelector('dialog[open], [aria-modal=true], input:focus, textarea:focus, select:focus, [contenteditable=true]:focus')||$('stableHealth')?.open||document.querySelector('dialog[open]'))return;}catch{return;}
 // Do not discard unsaved drafts in other modules: auto-lock only with an explicit setting.
 if(dirtyCount!==0)return;
 resetSession();
}
function initStableHealth(){
 $('stableHealthOpen').onclick=()=>{$('stableHealth').showModal();stableHealthRender();};
 $('stableHealthClose').onclick=()=>$('stableHealth').close();
 $('stableHealthRefresh').onclick=stableHealthRender;
 $('stableHealthDiagnostic').onclick=()=>download(JSON.stringify({version:31,createdAt:new Date().toISOString(),syncMode,syncLastDurationMs:syncLastDuration,syncLastUploadBytes:syncLastUpload,syncFailures,online:navigator.onLine,opened,conflicted,needsAuth,dirtyCount,events:stableDiagnostics},null,2),'EasyTechno-diagnostic.json');
 window.addEventListener('error',()=>stableRecord('javascript-error'));window.addEventListener('unhandledrejection',()=>stableRecord('unhandled-promise'));window.addEventListener('offline',()=>stableRecord('offline'));window.addEventListener('online',()=>stableRecord('online'));
 $('stableHealthBackup').onclick=async()=>{await backup();await stableHealthRender();};
 $('stableVerify').onclick=()=>$('stableVerifyFile').click();
 $('stableVerifyFile').onchange=async e=>{try{if(e.target.files[0])await stableVerifyFile(e.target.files[0]);}catch(err){stableStatus('فایل تأیید نشد: '+err.message);}finally{e.target.value='';}};
 $('stableAuto').onclick=async()=>{if(stableAutoPassword){stableAutoPassword=null;stableStatus('پشتیبان خودکار این نشست متوقف شد.');}else{const p=prompt('پشتیبان خودکار فقط هنگام باز بودن برنامه در این نشست کار می‌کند. رمز مستقل حداقل ۱۲ نویسه:');if(!p)return;if(p.length<12||prompt('تکرار رمز مستقل پشتیبان:')!==p){stableStatus('رمز یا تکرار آن نامعتبر است.');return;}stableAutoPassword=p;stableAutoDay='';await stableAutoTick(true);}await stableHealthRender();};
 $('stableLock').onchange=e=>{stableLockMinutes=Number(e.target.value)||0;stableTouch();stableHealthRender();};
 for(const ev of ['pointerdown','keydown','touchstart'])document.addEventListener(ev,stableTouch,{passive:true});
 $('dashboard').addEventListener('load',()=>{try{const doc=$('dashboard').contentDocument;$('dashboard').contentWindow?.addEventListener('error',()=>stableRecord('dashboard-error'));$('dashboard').contentWindow?.addEventListener('unhandledrejection',()=>stableRecord('dashboard-promise'));for(const ev of ['pointerdown','keydown','touchstart'])doc?.addEventListener(ev,stableTouch,{passive:true});}catch{}stableTouch();});
 stableTimer=setInterval(()=>{if(session&&!document.hidden){void stableAutoTick();stableLockCheck();}},60000);
}

function resetSession(){
 approvalAccount="";approvalValue=null;portalPollAt=0;if($('portalInbox'))$('portalInbox').hidden=true;syncProgressReset();clearSyncCaches();syncMode='smart';syncSucceeded();syncLastDuration=null;syncLastUpload=0;syncManualQueued=false;
 stableAutoPassword=null;stableLockMinutes=0;if($('stableLock'))$('stableLock').value='0';clearInterval(timer);clearTimeout(dirtyTimer);dirtyGeneration++;lastFullAudit=0;mindCheckedAt=0;mindReceiveDeferred=false;mindFingerprintCache=null;frame(false);if(releaseLock){releaseLock();releaseLock=null;}delete window.EasyTechnoSession;session=null;docCloud=null;docCloudAt=0;offlineKey=null;offlineProfile=null;localMode=false;needsAuth=false;knownOffline=false;prefix='';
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
 $('offlineLock').onclick=()=>{if(busy||restoring||approvalWriting)return alert('صبر کنید تا عملیات فعلی پایان یابد.');if(confirm('برنامه قفل شود؟ اطلاعات و تغییرات محلی روی این دستگاه باقی می‌مانند.'))resetSession();};
 $('offlineReauth').onclick=()=>{$('reauthEmail').value='';$('reauthPassword').value='';$('reauthStatus').textContent='';$('reauthDialog').showModal();};
 $('reauthClose').onclick=()=>$('reauthDialog').close();
 $('reauthForm').onsubmit=async e=>{e.preventDefault();$('reauthSubmit').disabled=true;try{await reauthenticate($('reauthEmail').value.trim(),$('reauthPassword').value);$('reauthDialog').close();}catch(err){$('reauthStatus').textContent=err.message;}finally{$('reauthSubmit').disabled=false;$('reauthPassword').value='';}};
 window.addEventListener('offline',()=>{knownOffline=true;if(opened){msg('آفلاین؛ تغییرات روی این دستگاه ذخیره می‌شوند.');inspectPending();}updateOfflineUi();});
 window.addEventListener('online',()=>{knownOffline=false;syncSucceeded();updateOfflineUi();automaticSync();});
 $('syncMode').onchange=()=>{if(!opened||!session)return;const mode=$('syncMode').value;if(!syncModes.includes(mode))return;syncMode=mode;try{localStorage.setItem(syncModeKey(),mode);}catch{}clearTimeout(dirtyTimer);setSyncTimer();updateOfflineUi();automaticSync();};
 navigator.connection?.addEventListener?.('change',()=>{if(opened&&syncMode==='smart')setSyncTimer();});
 updateOfflineUi();
 if('serviceWorker' in navigator&&window.isSecureContext)navigator.serviceWorker.register('./sw.js',{scope:'./',updateViaCache:'none'}).catch(()=>{});
}

$("login").addEventListener("submit",async e=>{
 e.preventDefault();if(!ready()){$("loginMessage").textContent="ابتدا پیکربندی Supabase را مطابق راهنما انجام دهید.";return;}
 if(session)return;$("signIn").disabled=true;$("offlineSignIn").disabled=true;$("loginMessage").textContent="";
 try{
  const r=await auth($("email").value.trim(),$("password").value);$("password").value="";prefix="et-online:"+r.user.id+":";
  await acquireTab();await loadApprovalArchive();attachSession();$("signIn").textContent="در حال آماده‌سازی برنامه…";const backgroundSync=await init();exposeWorkspace();if(backgroundSync){if(syncMode==='manual'&&readMeta())void inspectPending();else void refresh(true);}
 }catch(e){if(opened)frame(false);if(releaseLock){releaseLock();releaseLock=null;}session=null;approvalAccount="";approvalValue=null;clearSyncCaches();prefix="";delete window.EasyTechnoSession;$("gate").hidden=false;$("workspace").hidden=true;$("loginMessage").textContent=(networkError(e)?"ارتباط اینترنت برقرار نشد. اگر آفلاین فعال است از ورود محلی استفاده کنید. ":"ورود یا بارگذاری اطلاعات مشترک ممکن نشد. ")+e.message;updateOfflineUi();}
 finally{$("password").value="";$("signIn").disabled=false;$("offlineSignIn").disabled=false;$("signIn").textContent="ورود امن";}
});
$('portalInbox').onclick=()=>{try{$('dashboard').contentWindow.ETPaymentPortal.openInbox();$('etHeaderMore').open=false;}catch{alert('صفحه برنامه هنوز آماده نیست.');}};
$("sync").onclick=requestManualSync;$("backup").onclick=backup;$("restore").onclick=()=>{if(navigator.onLine===false||knownOffline||needsAuth)return alert("بازیابی به اینترنت نیاز دارد.");$("restoreFile").click();};$("restoreFile").onchange=e=>restore([...e.target.files]);$("saveConflict").onclick=backup;
$("loadCloud").onclick=async()=>{
 if(busy||approvalWriting||restoring||needsAuth||navigator.onLine===false||!confirm("اطلاعات ارسال‌نشده این دستگاه با نسخه ابری جایگزین می‌شوند. ابتدا از تغییرات مهم پشتیبان رمزگذاری‌شده بگیرید. ادامه؟"))return;
 busy=true;const wasOpen=opened;$("dashboard").inert=true;
 try{const r=await cloud();frame(false);if(r){const p=validate(r.payload);await apply(p);await acknowledge(p,Number(r.revision));}else{const p={format:"easytechno-cloud-v1",storage:{},documents:[]};await apply(p);await acknowledge(p,0);}conflicted=false;$("conflict").hidden=true;frame(true);msg("نسخه سرور بارگذاری شد.","good");}
 catch(e){if(wasOpen&&!opened)frame(true);if(e.recoveryRequired)showConflict(e.message);else msg(e.message,"error");}finally{busy=false;$("dashboard").inert=false;updateOfflineUi();}
};
$("logout").onclick=async()=>{
 if(busy||restoring||approvalWriting)return alert("لطفاً صبر کنید.");$("dashboard").inert=true;
 try{
  if(!(await refresh())||conflicted||await digest(await snapshot())!==syncedDigest)return alert("تغییرات محلی هنوز تأیید نشده‌اند. برای خروج موقت از «قفل دستگاه» استفاده کنید.");
  if(!confirm("خروج و پاکسازی نسخه محلی این حساب؟ اطلاعات تأییدشده در سرور باقی می‌ماند؛ برای آفلاین باید دوباره فعال‌سازی کنید."))return;
  const profile=getProfile();clearInterval(timer);frame(false);
  try{await replaceDocs([]);await writeMirror(null);for(const k of keys())if(!["mindNotebookLocalV1","mindNotebookScopeV1"].includes(k))await putSharedValue(k,null);if(profile?.userId===session.user.id)localStorage.removeItem(OFFLINE_KEY);}catch(e){alert("خروج انجام می‌شود اما حافظه محلی کامل پاک نشده است.");}
  resetSession();
 }catch(e){alert(e.message);}finally{$("dashboard").inert=false;}
};
window.addEventListener("beforeunload",e=>{if(session&&opened&&(approvalWriting||restoring||!getProfile()&&dirtyCount!==0)){e.preventDefault();e.returnValue="";}});
document.addEventListener("visibilitychange",()=>{if(!document.hidden&&opened){updateOfflineUi();automaticSync();}});
initDeviceUi();
$("privateBackupPublish").onclick=publishPrivate;$("privateBackupRestore").onclick=restoreMirrorOnly;

initStableHealth();
