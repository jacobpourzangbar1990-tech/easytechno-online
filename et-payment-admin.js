'use strict';
(()=>{
const C=window.ETPaymentCore,KEY='shopPortalBank_v1',session=()=>parent.EasyTechnoSession||null,$=id=>document.getElementById(id);
const el=(doc,tag,t)=>{const x=doc.createElement(tag);if(t!==undefined)x.textContent=t;return x;};
const node=(tag,t)=>el(document,tag,t);
const button=(t,fn)=>{const b=node('button',t);b.type='button';b.className='btn-soft';b.onclick=fn;return b;};
const fmt=n=>Number(n).toLocaleString('fa-IR')+' تومان';
function read(){try{const raw=ETStorage.getItem(KEY),v=raw?JSON.parse(raw):{};return {accounts:Array.isArray(v.accounts)?v.accounts.map(C.bank):[],defaultId:String(v.defaultId||''),show:v.show!==false,portal:v.portal===true};}catch{return {accounts:[],defaultId:'',show:true,portal:false};}}
function save(v){const raw=JSON.stringify(v);ETStorage.setItem(KEY,raw);if(ETStorage.getItem(KEY)!==raw)throw Error('ذخیره تنظیمات تأیید نشد.');void session()?.portalPoll?.(true);}
const rpc=(n,p)=>{const s=session();if(!s?.portalRpc)throw Error('برای پنل باید از نسخه آنلاین وارد شوید.');return s.portalRpc(n,p);};
function field(label,value='',type='text'){const l=node('label',label),i=node('input');i.type=type;i.value=value;l.append(i);return {l,i};}
function mount(){
 const page=$('settingsPage');if(!page||$('etPortalSettings'))return;
 const box=node('section');box.id='etPortalSettings';box.className='mini-card';box.style.marginTop='15px';box.append(node('h4','حساب‌های بانکی فاکتور'));
 const list=node('div'),status=node('p'),form=node('form');form.style.display='grid';form.style.gridTemplateColumns='repeat(auto-fit,minmax(160px,1fr))';form.style.gap='8px';
 const fields={bank:field('نام بانک'),holder:field('نام صاحب حساب'),card:field('شماره کارت'),iban:field('شماره شبا'),account:field('شماره حساب (اختیاری)')};
 for(const f of Object.values(fields)){f.i.autocomplete='off';form.append(f.l);}
 const submit=node('button','ذخیره حساب');submit.type='submit';const reset=button('حساب جدید',()=>edit(null));form.append(submit,reset);
 const controls=node('div'),show=node('input'),portal=node('input'),sl=node('label',' نمایش اطلاعات بانکی در فاکتور'),pl=node('label',' فعال‌سازی پنل ارسال رسید (بعد از نصب SQL)');show.type=portal.type='checkbox';sl.prepend(show);pl.prepend(portal);sl.style.display=pl.style.display='block';
 controls.append(sl,pl,button('بررسی اتصال پنل',async()=>{try{const r=await rpc('inbox',{});status.textContent='اتصال مدیر تأیید شد · '+r.count+' رسید در صف';}catch(e){status.textContent='پنل فعال نیست یا مجوز/اتصال برقرار نشده است. فایل راهنما را ببینید.';}}),button('رسیدهای دریافتی',()=>openInbox()),button('مدیریت لینک‌ها',openLinks));
 let editing=null,formRaw=null;
 function edit(a){editing=a?.id||null;formRaw=ETStorage.getItem(KEY);for(const [k,f] of Object.entries(fields))f.i.value=a?.[k]||'';submit.textContent=a?'ذخیره ویرایش':'افزودن حساب';}
 function draw(){const v=read();show.checked=v.show;portal.checked=v.portal;list.replaceChildren();if(!v.accounts.length)list.append(node('p','هنوز حساب بانکی تعریف نشده است.'));
  for(const a of v.accounts){const row=node('div');row.style.cssText='display:flex;align-items:center;gap:8px;flex-wrap:wrap;padding:8px;border-bottom:1px solid #8885';const t=node('strong',a.bank+' · '+a.holder+(a.id===v.defaultId?' (پیش‌فرض)':'')+(a.card?' · '+a.card.slice(-4):''));row.append(t,button('ویرایش',()=>edit(a)),button('پیش‌فرض',()=>{const n=read();n.defaultId=a.id;save(n);draw();edit(null);}),button('حذف',()=>{if(!confirm('این حساب از تنظیمات چاپ حذف شود؟ لینک‌های صادرشده قبلی همچنان معتبرند تا جداگانه ابطال شوند.'))return;const n=read();n.accounts=n.accounts.filter(x=>x.id!==a.id);if(n.defaultId===a.id)n.defaultId=n.accounts[0]?.id||'';save(n);draw();edit(null);}));list.append(row);}
 }
 form.onsubmit=e=>{e.preventDefault();try{if(ETStorage.getItem(KEY)!==formRaw)throw Error('تنظیمات تغییر کرده‌اند؛ حساب را دوباره انتخاب کنید.');const n=read(),a=C.bank({id:editing||crypto.randomUUID(),...Object.fromEntries(Object.entries(fields).map(([k,f])=>[k,f.i.value]))});if(!editing&&n.accounts.length>=10)throw Error('حداکثر ۱۰ حساب مجاز است.');n.accounts=n.accounts.filter(x=>x.id!==a.id);n.accounts.push(a);if(!n.defaultId)n.defaultId=a.id;save(n);status.textContent='حساب ذخیره شد.';draw();edit(null);}catch(e){status.textContent=e.message;}};
 show.onchange=()=>{const n=read();n.show=show.checked;save(n);draw();edit(null);};
 portal.onchange=()=>{const n=read();n.portal=portal.checked;save(n);draw();edit(null);status.textContent=n.portal?'صدور لینک نیاز به فعال‌سازی SQL و مجوز مدیر دارد.':'';};
 box.append(list,form,controls,status);page.append(box);draw();edit(null);
}
function eligible(s){
 if(!s?.name||!s.id||!Number.isSafeInteger(s.amount)||s.amount<=0)return false;
 return s.kind==='invoice'&&s.type==='sale'&&s.status==='active'&&Number(s.summary?.credit)>0||s.kind==='service'&&!s.voided&&s.amount>Number(s.paid)||s.kind==='statement'&&s.receivable>0;
}
async function decoratePrint(w,s){
 try{
 const v=read(),bank=v.accounts.find(x=>x.id===v.defaultId)||v.accounts[0];if(!v.show||!bank||!w||w.closed)return;
 // Do not display payment instructions for purchases, cancelled sales, or a shop debt.
 if(s.kind==='invoice'&&(s.type!=='sale'||s.status!=='active')||s.kind==='service'&&s.voided||s.kind==='statement'&&s.receivable<=0)return;
 const doc=w.document,main=doc.querySelector('main');if(!main||doc.getElementById('etBankPrint'))return;
 const sec=el(doc,'section');sec.id='etBankPrint';sec.style.cssText='margin-top:8px;border:1px solid #999;border-radius:6px;padding:8px;break-inside:avoid;font-size:11px;display:grid;grid-template-columns:minmax(0,1fr) auto;gap:8px;align-items:center';
 const info=el(doc,'div');info.append(el(doc,'strong','اطلاعات بانکی فروشگاه'));
 for(const [k,x] of [['بانک',bank.bank],['صاحب حساب',bank.holder],['شماره کارت',bank.card],['شماره شبا',bank.iban],['شماره حساب',bank.account]])if(x){const a=el(doc,'p',k+' : '+x);a.style.cssText='margin:2px 0;overflow-wrap:anywhere';info.append(a);}
 sec.append(info);main.append(sec);
 if(!v.portal||!eligible(s))return;
 const party_key=window.ETPortalLedger?.partyKey(s);if(!party_key)throw Error('شناسه مشتری یافت نشد.');
 const t=C.token(),url=C.portalURL(t),code=C.qr(url);
 // Send only the selected document metadata and bank info, not the ledger or full invoice.
 const issued=await rpc('create',{p_token:t,p_doc:{kind:s.kind,number:s.number,name:s.name,party_key,document_id:String(s.id),amount:s.kind==='statement'?s.receivable:s.amount,date:s.date,bank}});
 if(w.closed)return;
 const q=el(doc,'div');q.className='et-print-payment-qr';q.style.cssText='text-align:center;max-width:155px';q.innerHTML=code;const caption=el(doc,'p','اسکن برای ارسال رسید');caption.style.margin='2px 0';const validity=el(doc,'small',issued?.permanent===true&&issued?.expires_at==='infinity'?'اعتبار: تا زمان ابطال':Number.isSafeInteger(issued?.expires_in_days)&&issued.expires_in_days>0?'اعتبار لینک: '+issued.expires_in_days.toLocaleString('fa-IR')+' روز':'اعتبار لینک را در مدیریت لینک‌ها بررسی کنید');validity.style.display='block';q.append(caption,validity);sec.append(q);
 }catch(e){try{const sec=w.document.getElementById('etBankPrint');if(sec){const p=el(w.document,'small','لینک دریافت رسید ساخته نشد؛ اتصال یا فعال‌سازی پنل را بررسی کنید.');p.style.gridColumn='1/-1';sec.append(p);}}catch{}}
}
let dialog=null;
function panel(title){if(dialog?.open)dialog.close();const d=node('dialog');dialog=d;d.dir='rtl';d.className='et-receipt-dialog';d.style.cssText='width:min(680px,calc(100vw - 24px));max-height:85dvh;overflow:auto;box-sizing:border-box;margin:auto;inset:0;position:fixed;border:1px solid #b9a57a;border-radius:16px;padding:16px;background:var(--card,#fff8e7);color:var(--text,#30281b);font:inherit';const h=node('h3',title),body=node('div'),status=node('p');status.setAttribute('role','status');const top=node('header');top.className='et-receipt-head';top.append(h,button('بستن',()=>d.close()),status);d.append(top,body);d.addEventListener('close',()=>{d.remove();if(dialog===d)dialog=null;});document.body.append(d);d.showModal();return {d,body,status};}
const stat=v=>({pending:'در انتظار تأیید',processing:'نیازمند تکمیل تأیید',approved:'تأیید شده',rejected:'رد شده'})[v]||v;
async function openInbox(mode='pending',offset=0){
 const {d,body,status}=panel('رسیدهای بانکی دریافتی');status.textContent='در حال دریافت…';
 try{let r,v51=true;try{r=await rpc('page_v51',{p_mode:mode,p_offset:offset});}catch(e){if(e?.serverCode!=='PGRST202')throw e;v51=false;try{r=await rpc('page_v48',{p_mode:mode,p_offset:offset});}catch(e){if(e?.serverCode!=='PGRST202')throw e;mode=mode==='archive'?'archive':'pending';r=await rpc('page_v45',{p_mode:mode,p_offset:offset});}}if(!d.open)return;status.textContent=r.count+(mode==='pending'?' رسید در انتظار رسیدگی':mode==='processing'?' رسید نیازمند تکمیل':' رسید بایگانی‌شده');
 const controls=node('div');controls.append(button('در انتظار رسیدگی',()=>openInbox('pending')),button('تکمیل تأیید'+(r.processing_count?' ('+r.processing_count+')':''),()=>openInbox('processing')),button('بایگانی رسیدها',()=>openInbox('archive')),button('به‌روزرسانی',()=>openInbox(mode,offset)));body.append(controls);if(!v51)body.append(node('p','برای بایگانی رسید نیمه‌تأیید، SQL نسخه V51 را اجرا کنید.'));if(mode==='pending')body.append(node('small','رسید ثبت‌نشده قابل ویرایش یا رد است. رسید نیمه‌تأیید باید با گردش ثبت‌شده تطبیق داده شود؛ پس از تأیید نهایی به بایگانی می‌رود.'));
 const items=(r.items||[]).filter(x=>mode==='pending'?(r.processing_count===undefined?['pending','processing'].includes(x.status):x.status==='pending'):mode==='processing'?x.status==='processing'&&!x.et_archived_at:!!x.et_archived_at||['approved','rejected'].includes(x.status));
 for(const x of items){const card=node('article');card.className='mini-card';card.style.margin='8px 0';if(x.status==='processing')card.style.borderInlineStart='4px solid #b7791f';card.append(node('strong',x.document.name+' · '+fmt(x.approved_amount??x.amount)),node('p',x.document.number+' | '+(x.approved_date||x.paid_date)+' | '+(x.et_archived_at?'بایگانی اداری؛ تأیید نشده':stat(x.status))),button(x.et_archived_at?'مشاهده بایگانی':x.status==='processing'?'تکمیل تأیید':'مشاهده و بررسی',()=>review(x.id)));body.append(card);}
 if(!items.length)body.append(node('p',mode==='pending'?'رسید در انتظار رسیدگی وجود ندارد.':mode==='processing'?'رسید نیمه‌تأیید وجود ندارد.':'رسید بایگانی‌شده وجود ندارد.'));
 if(offset>0)body.append(button('صفحه قبل',()=>openInbox(mode,Math.max(0,offset-30))));if(offset+items.length<r.count&&items.length)body.append(button('صفحه بعد',()=>openInbox(mode,offset+30)));
 }catch(e){status.textContent='اتصال یا مجوز پنل تأیید نشد؛ SQL را نصب و مدیر را مجاز کنید.';}
}
async function review(id){
 const {d,body,status}=panel('بررسی رسید بانکی');status.textContent='در حال دریافت رسید…';let r;
 try{r=await rpc('receipt',{p_id:id});if(!d.open)return;if(!/^\/9j\/[A-Za-z0-9+/]+={0,2}$/.test(r.image)||r.image.length>800000)throw Error('تصویر نامعتبر است.');}catch(e){status.textContent='رسید قابل دریافت نیست.';return;}
 status.textContent=r.et_archived_at?'بایگانی اداری؛ وضعیت مالی تغییر نکرده است.':stat(r.status);body.append(node('h4',r.document.name),node('p','سند: '+r.document.number+' · شماره پیگیری: '+r.reference));const img=node('img');img.alt='رسید پرداخت ارسالی';img.src='data:image/jpeg;base64,'+r.image;img.style.cssText='display:block;max-width:100%;max-height:min(35dvh,320px);object-fit:contain;margin:8px auto';img.onclick=()=>{img.classList.toggle('et-receipt-expanded');};img.title='برای بزرگ‌نمایی لمس کنید';body.append(img,button('بازگشت به فهرست',()=>openInbox(r.et_archived_at||['approved','rejected'].includes(r.status)?'archive':r.status==='processing'?'processing':'pending')));
 if(r.et_archived_at){body.append(node('p','علت بایگانی: '+(r.et_archive_reason||'بررسی دستی')),button('بازگردانی برای تکمیل تأیید',async()=>{if(!confirm('رسید به صف بررسی بازگردد؟ هیچ مبلغی ثبت نمی‌شود.'))return;try{await rpc('archive_v51',{p_id:id,p_archive:false,p_reason:''});await session()?.portalPoll?.(true);await openInbox('processing');}catch(e){status.textContent='بازگردانی تأیید نشد: '+e.message;}}));return;}
 if(!['pending','processing'].includes(r.status)){if(r.status==='approved')body.append(node('p','مبلغ ثبت‌شده: '+fmt(r.approved_amount??r.amount)+' · '+(r.approved_date||r.paid_date)));return;}
 const a=field('مبلغ تأییدشده (تومان)',String(r.approved_amount??r.amount)),date=field('تاریخ واریز شمسی',r.approved_date||r.paid_date);a.i.inputMode='numeric';a.i.disabled=date.i.disabled=r.status==='processing';a.l.className=date.l.className='et-receipt-field';body.append(a.l,date.l);if(r.status==='processing')body.append(node('p','این رسید قبلاً وارد مرحله ثبت شده است. اگر مبلغ اشتباه است، ابتدا گردش مالی مشتری را بررسی کنید؛ تغییر مبلغ یا رد مستقیم پس از شروع ثبت مجاز نیست.'));
 const apply=button(r.status==='processing'?'تکمیل تأیید (بدون ثبت دوباره)':'بررسی و ثبت پرداخت',async()=>{
  if(apply.disabled)return;apply.disabled=true;try{
   if(r.status==='processing'){if(!confirm('فقط وضعیت مبلغ قبلاً ثبت‌شده ('+fmt(r.approved_amount??r.amount)+') بررسی و تکمیل شود؟ برای اصلاح مبلغ، ابتدا گردش مالی را بررسی کنید.'))return;try{const checked=await rpc('finalize_v48',{p_id:id});if(checked?.status==='approved'){await session()?.portalPoll?.(true);return await openInbox('pending');}}catch(e){if(e?.serverCode!=='PGRST202')throw e;}}
   const amount=C.amount(a.i.value),day=C.date(date.i.value),L=window.ETPortalLedger;if(!L)throw Error('موتور مالی آماده نیست.');
   const plan=L.preview(r,amount,day);
   if(r.status==='processing'&&!plan.already)throw Error('ثبت قبلی روی این دستگاه پیدا نشد؛ قبل از هر اقدام همگام‌سازی کامل و گردش مشتری را بررسی کنید. برای جلوگیری از ثبت دوباره، مبلغ جدید اعمال نشد.');
   if(!confirm('آیا واریز واقعی در حساب بانکی را بررسی کرده‌اید؟\n'+r.document.name+' · '+fmt(amount)+' · '+day+'\n'+plan.description+'\n'+(plan.already?'فقط تکمیل تأیید ابری انجام می‌شود.':'پرداخت به گردش مشتری ثبت می‌شود.')))return;
   status.textContent='در حال ثبت مرحله تأیید…';await rpc('claim',{p_id:id,p_amount:amount,p_date:day});r.status='processing';a.i.disabled=date.i.disabled=true;
   const proof=await L.record(r,amount,day,plan.description);status.textContent='گردش محلی ثبت شد؛ در حال تأیید همگام‌سازی…';
   const final=await session().portalVerifyReceipt(proof);if(!final?.finalized)await rpc('finish',{p_id:id});await session()?.portalPoll?.(true);status.textContent='پرداخت و مستندات تأیید شدند.';await openInbox();
  }catch(e){status.textContent=e.message+' اگر ثبت محلی انجام شده، پس از همگام‌سازی از بخش تکمیل تأیید باز کنید. پرداخت مجدد نکنید.';}finally{apply.disabled=false;}
 });body.append(apply);
 if(r.status==='processing')body.append(button('بایگانی رسید گیرکرده (بدون تغییر حساب)',async()=>{if(apply.disabled)return;const reason=prompt('علت بایگانی دستی (مثلاً رسید آزمایشی یا نیازمند بررسی):','');if(!reason||reason.trim().length<3)return;if(!confirm('این رسید فقط از صف بررسی خارج می‌شود؛ تأیید پرداخت یا حذف گردش مالی نیست. مطمئن شوید دستگاه دیگری در حال پردازش آن نیست. ادامه؟'))return;apply.disabled=true;try{await rpc('archive_v51',{p_id:id,p_archive:true,p_reason:reason.trim()});await session()?.portalPoll?.(true);await openInbox('archive');}catch(e){status.textContent=e?.serverCode==='PGRST202'?'ابتدا SQL نسخه V51 را اجرا کنید.':'بایگانی تأیید نشد: '+e.message;}finally{apply.disabled=false;}}));
 if(r.status==='pending')body.append(button('رد رسید',async()=>{if(!confirm('این رسید رد شود؟ هیچ گردش مالی ثبت نمی‌شود.'))return;try{await rpc('reject',{p_id:id});await session()?.portalPoll?.(true);await openInbox();}catch(e){status.textContent='رد رسید تأیید نشد؛ وضعیت را به‌روز کنید.';}}));
}
function linkValidity(r){if(r.revoked)return 'ابطال‌شده';if(r.expires_at==='infinity')return 'دائمی تا زمان ابطال';const dt=new Date(r.expires_at);return r.expires_at&&!Number.isNaN(dt.getTime())?(dt.getTime()<=Date.now()?'منقضی شده: ':'تا ')+dt.toLocaleDateString('fa-IR'):'اعتبار نامشخص';}
async function openLinks(){const {d,body,status}=panel('لینک‌های خصوصی صادرشده');status.textContent='در حال دریافت…';try{const rows=await rpc('links',{});if(!d.open)return;status.textContent='ابطال، دسترسی جدید و ارسال رسید را متوقف می‌کند؛ رسیدهای قبلی محفوظ‌اند.';for(const r of rows||[]){const card=node('article');card.className='mini-card';card.append(node('strong',r.document.name+' · '+r.document.number),node('p',linkValidity(r)));if(!r.revoked)card.append(button('ابطال لینک',async()=>{if(!confirm('لینک خصوصی این سند ابطال شود؟'))return;try{await rpc('revoke',{p_id:r.id});await openLinks();}catch(e){status.textContent='ابطال تأیید نشد.';}}));body.append(card);}if(!rows?.length)body.append(node('p','لینکی صادر نشده است.'));}catch{status.textContent='اتصال یا مجوز پنل تأیید نشد.';}}
window.ETPaymentPortal={decoratePrint,openInbox,openLinks};mount();
})();
