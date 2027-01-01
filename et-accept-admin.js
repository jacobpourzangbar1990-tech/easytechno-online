'use strict';(()=>{
const $=id=>document.getElementById(id),el=(tag,t)=>{const x=document.createElement(tag);if(t!==undefined)x.textContent=t;return x;},button=(t,fn)=>{const b=el('button',t);b.type='button';b.className='btn-soft';b.onclick=fn;return b;};
const fmt=n=>Number(n).toLocaleString('fa-IR')+' تومان',stamp=t=>new Date(t).toLocaleString('fa-IR',{timeZone:'Asia/Tehran'}),esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const digits=s=>String(s??'').replace(/[۰-۹]/g,x=>String('۰۱۲۳۴۵۶۷۸۹'.indexOf(x))).replace(/[٠-٩]/g,x=>String('٠١٢٣٤٥٦٧٨٩'.indexOf(x)));
const canonical=x=>JSON.stringify(x,(_,v)=>v&&typeof v==='object'&&!Array.isArray(v)?Object.fromEntries(Object.keys(v).sort().map(k=>[k,v[k]])):v);
const safeImage=s=>typeof s==='string'&&s.length<=160000&&/^data:image\/png;base64,[A-Za-z0-9+/]+={0,2}$/.test(s);
const party=s=>window.ETPortalLedger?.partyKey(s)||s.key;
const eligible=s=>s?.kind==='invoice'&&s.type==='sale'&&s.status==='active'&&Number(s.summary?.credit)>0||s?.kind==='service'&&!s.voided&&s.amount>Number(s.paid)||s?.kind==='statement'&&s.receivable>0;
const rpc=(action,p={})=>{if(!parent.EasyTechnoSession?.acceptRpc)throw Error('نسخه آنلاین و راه‌اندازی سرویس لازم است.');return parent.EasyTechnoSession.acceptRpc(action,p);};
function panel(title){const d=el('dialog');d.dir='rtl';d.className='et-acceptance-dialog et-v35';d.style.cssText='width:min(720px,calc(100vw - 24px));max-height:88dvh;overflow:auto;padding:16px';const body=el('section'),status=el('p');status.setAttribute('role','status');d.append(el('h3',title),button('بستن',()=>d.close()),status,body);d.onclose=()=>d.remove();document.body.append(d);d.showModal();return {d,body,status};}
function field(label,value='',max=250){const l=el('label',label),i=el('input');i.value=value||'';i.maxLength=max;i.style.width='100%';l.style.display='block';l.style.margin='8px 0';l.append(i);return {l,i};}
function download(filename,data){const url=URL.createObjectURL(new Blob([JSON.stringify(data,null,2)],{type:'application/json'})),a=el('a');a.href=url;a.download=filename;a.click();setTimeout(()=>URL.revokeObjectURL(url),30000);}
const delivery=x=>x==='queued'?'در صف ارسال گوشی؛ هنوز ارسال نشده':x==='expired'?'صف منقضی شد؛ ارسال نشد':x==='submitted'?'درخواست ارسال ثبت شد؛ تحویل به گیرنده احراز نشده':'نتیجه ارسال نامشخص؛ پیش از ارسال دوباره بررسی کنید';
async function fullHistory(k){const result={documents:[],messages:[]};for(let offset=0;offset<=100000;offset+=50){const h=await rpc('history',{party:k,offset});result.documents.push(...h.documents);result.messages.push(...h.messages);if(h.documents.length<50&&h.messages.length<50)return result;}throw Error('تعداد سوابق بیش از حد مجاز است.');}
const state=x=>({pending:'در انتظار پاسخ',accepted:'تأیید پیامکی و امضا',rejected:'عدم پذیرش',locked:'قفل‌شده',revoked:'باطل‌شده'}[x.status]||x.status)+(x.status==='pending'&&Date.parse(x.expires_at)<Date.now()?' (منقضی)':'');
function showHistory(body,h,refresh){body.append(el('h4','آخرین ۵۰ سابقه تأیید سند'));for(const r of h.documents||[]){const card=el('section');card.className='mini-card';card.append(el('strong',r.snapshot.number+' · '+state(r)),el('p',stamp(r.created_at)+' | '+delivery(r.delivery)));if(r.verified_at)card.append(el('p','زمان پاسخ: '+stamp(r.verified_at)+' · شناسه '+r.id));if(r.status==='pending'&&Date.parse(r.expires_at)>Date.now())card.append(button('ابطال درخواست',async()=>{if(!confirm('درخواست تأیید باطل شود؟'))return;try{await rpc('revoke',{id:r.id});refresh();}catch{alert('ابطال تأیید نشد.');}}));if(safeImage(r.signature)){const im=el('img');im.src=r.signature;im.alt='امضای مشتری';im.style.cssText='max-width:100%;max-height:115px';card.append(im);}card.append(button('دانلود نسخه و سابقه',()=>download('ET-accept-'+r.id+'.json',r)));body.append(card);}body.append(el('h4','آخرین ۵۰ سابقه یادآوری'));for(const r of h.messages||[])body.append(el('p',stamp(r.created_at)+' · '+delivery(r.delivery)+' · '+r.body));if(!h.documents?.length&&!h.messages?.length)body.append(el('p','سابقه‌ای ثبت نشده است.'));}
// Only an explicitly selected, temporary link may appear on a print of the exact snapshot.
let pendingPrint=null;
function privateLink(value){
 const u=new URL(String(value)),expected=new URL('accept-invoice.html',location.href);
 if(u.origin!==expected.origin||u.pathname!==expected.pathname||u.search||!/^#[A-Za-z0-9_-]{43}$/.test(u.hash)||u.username||u.password)throw Error('لینک تأیید نامعتبر است.');
 return u.href;
}
function qrMarkup(link){return window.ETPaymentCore?.qr(privateLink(link));}
function linkPanel(body,r,s,status,recipientPhone){
 const link=privateLink(r.recipient_link),until=Date.parse(r.expires_at);
 if(!Number.isFinite(until)||until<=Date.now()||until>Date.now()+310000)throw Error('زمان اعتبار نامعتبر است.');
 const box=el('section');box.className='mini-card';box.style.margin='12px 0';
 const qr=el('div');qr.style.cssText='display:flex;justify-content:center;padding:8px;background:#fff';
 try{qr.innerHTML=qrMarkup(link)||'';const svg=qr.querySelector('svg');if(svg){svg.style.width='min(220px,100%)';svg.style.height='auto';}}catch{}
 const open=el('a','باز کردن سند برای امضای مشتری');open.href=link;open.target='_blank';open.rel='noopener noreferrer';open.className='btn';open.style.display='block';
 const label=el('label','در چاپ همین سند، QR موقت درج شود');const opt=el('input');opt.type='checkbox';label.prepend(opt);
 opt.onchange=()=>{if(opt.checked){
   if(Date.now()>=until){opt.checked=false;return;}
   if(!confirm('QR خصوصی است و تا پایان اعتبار به مفاد سند دسترسی می‌دهد. فقط نسخه‌ای را چاپ کنید که مستقیماً به همین مشتری می‌دهید. ادامه؟')){opt.checked=false;return;}
   pendingPrint={id:r.id,party:party(s),snapshot:canonical(s),link,until};
 }else if(pendingPrint?.id===r.id)pendingPrint=null;};
 const expiry=el('p','اعتبار تا '+stamp(r.expires_at)+'؛ فقط برای همین مشتری.');
 box.append(el('h4','تأیید خصوصی سند'),expiry,qr,open,el('p','مشتری روی دستگاه فروشگاه یا گوشی خودش سند را می‌خواند، شخصاً امضا و کد دریافتی را وارد می‌کند. QR را برای دیگران نفرستید.'),label);
 box.append(button('اشتراک لینک خصوصی در پیام‌رسان',()=>{if(Date.now()>=until)return;window.ETMessenger?.share({...s,phone:recipientPhone},'','ایزی تکنو | بررسی و امضای سند\n'+link+'\nکد تأیید از طریق پیامک ارسال می‌شود. کد را فقط در صفحه سند وارد کنید.',{expires:until});}));
 body.append(box);
 const hide=()=>{if(pendingPrint?.id===r.id)pendingPrint=null;box.replaceChildren(el('p','مهلت یا وضعیت این لینک پایان یافته است.'));};
 setTimeout(hide,Math.max(0,until-Date.now()));
 return {hide};
}
async function issue(getSnapshot){
 const s=getSnapshot();if(!eligible(s))return alert('ارسال کد فقط برای اسناد بدهی مشتری فعال است.');
 const k=party(s),{d,body,status}=panel('تأیید پیامکی و امضا');
 status.textContent='در حال بررسی سرویس…';let activeLink=null,activeId=null;
 try{
  const [p,h,health]=await Promise.all([rpc('profile_get',{party:k}),rpc('history',{party:k}),rpc('health')]);if(!d.open)return;
  const ready=health.sms&&health.protocol==='short-v39';
  status.textContent=ready?'گوشی واسط آنلاین است.':health.protocol!=='short-v39'?'تابع پیامکی V39 هنوز نصب نشده است.':'گوشی واسط آفلاین است یا تنظیمات کامل نشده است.';
  const f=field('شماره موبایل مشتری',p.phone||s.phone,18);
  body.append(el('p',s.name+' · '+s.number+' · '+fmt(s.kind==='statement'?s.receivable:s.amount)),el('p','فقط مبلغ بدهی و کد شش‌رقمی پیامک می‌شود. از QR خصوصی یا همین دستگاه برای مشاهده سند و امضای مشتری استفاده کنید. اعتبار ۵ دقیقه.'),f.l);
  const links=el('div'),history=el('div');
  const refresh=async()=>{const nh=await rpc('history',{party:k});history.replaceChildren();showHistory(history,nh,()=>{d.close();issue(getSnapshot);});
   if(activeId){const rec=nh.documents?.find(x=>x.id===activeId);if(rec){status.textContent=delivery(rec.delivery)+' · '+state(rec);if(rec.status!=='pending'||Date.parse(rec.expires_at)<=Date.now())activeLink?.hide();}}
  };
  const b=button('ارسال کد تأیید کوتاه',async()=>{
   if(b.disabled)return;if(canonical(getSnapshot())!==canonical(s))return alert('سند تغییر کرده؛ دوباره باز کنید.');
   const phone=normalizePhone(f.i.value);if(!/^09\d{9}$/.test(phone)){status.textContent='شماره موبایل معتبر نیست.';return;}f.i.value=phone;
   if(!confirm('کد تأیید کوتاه برای '+phone+' · '+s.name+' ارسال شود؟'))return;
   b.disabled=true;pendingPrint=null;
   try{
    const r=await rpc('issue',{party:k,snapshot:s,phone,mode:'short_v39'});
    activeId=r.id;status.textContent=delivery(r.delivery)+' · شناسه درخواست '+r.id;
    if(r.delivery==='queued'&&r.recipient_link){try{activeLink=linkPanel(links,r,s,status,phone);}catch{status.textContent='پیام در صف است؛ لینک نمایش داده نشد. قبل از صدور دوباره سابقه را بررسی کنید.';}}
    try{await refresh();}catch{}
   }catch{status.textContent='ارسال تأیید نشد؛ قبل از صدور دوباره سوابق و گوشی واسط را بررسی کنید.';}
  });
  b.disabled=!ready;
  body.append(b,button('به‌روزرسانی سوابق',async()=>{try{await refresh();}catch{status.textContent='به‌روزرسانی سوابق تأیید نشد.';}}),links,history);
  showHistory(history,h,()=>{d.close();issue(getSnapshot);});
 }catch{status.textContent='سرویس پیامکی نصب نیست یا حساب مدیر مجاز نیست.';}
}
async function appendPendingQr(w,s){
 const p=pendingPrint;if(!p||p.snapshot!==canonical(s)||p.until<=Date.now()||w.closed)return;
 const h=await rpc('history',{party:p.party});const r=h.documents?.find(x=>x.id===p.id);
 if(!r||r.status!=='pending'||Date.parse(r.expires_at)<=Date.now()||canonical(r.snapshot)!==p.snapshot||p!==pendingPrint||p.until<=Date.now()||w.closed)return;
 const doc=w.document,main=doc.querySelector('main');if(!main||doc.getElementById('etPendingAcceptQR'))return;
 const mark=qrMarkup(p.link);if(!mark)return;
 const box=doc.createElement('section');box.id='etPendingAcceptQR';box.style.cssText='display:flex;align-items:center;gap:8px;border:1px solid #999;padding:5px;border-radius:6px;break-inside:avoid;font-size:10px';
 const text=doc.createElement('div');text.textContent='QR خصوصی تأیید این نسخه سند؛ اعتبار تا '+stamp(r.expires_at)+'؛ هنوز تأیید نشده. فقط برای مشتری.';
 const qr=doc.createElement('div');qr.innerHTML=mark;const svg=qr.querySelector('svg');if(svg){svg.style.width='35mm';svg.style.height='35mm';}
 box.append(qr,text);main.append(box);
}
function legalText(a,p,due){return 'پیش‌نویس اظهارنامه مطالبه وجه (نیازمند بازبینی مدیریت/مشاور حقوقی)\nمخاطب: '+a.name+'\nنشانی اعلامی: '+[p.province,p.city,p.address,p.postal].filter(Boolean).join('، ')+'\nموضوع: مطالبه مانده بدهی\nبا سلام، حسب مستندات و گردش حساب پیوست، مانده طلب اعلامی فروشگاه تا تاریخ تهیه گزارش '+fmt(a.receivable)+' است. اصل طلب: '+fmt(a.receivablePrincipal??a.receivable)+'؛ کارمزد محاسبه‌شده (نیازمند بررسی): '+fmt(a.receivableFee??0)+'؛ مبلغ بدهی متقابل فروشگاه: '+fmt(a.payable)+'؛ خالص حساب: '+fmt(a.net)+'. سررسید اعلامی: '+(due||'نیازمند درج تاریخ معتبر')+'. خواهشمند است پس از بررسی مستندات، نسبت به تعیین تکلیف و پرداخت مبلغ مستند و سررسیدشده اقدام فرمایید. در صورت اختلاف یا پرداخت قبلی، مستندات را اعلام کنید. حق پیگیری قانونی محفوظ است.\nاین متن اظهارنامه رسمی ابلاغ‌شده نیست.';}
function todayTehran(){const p=Object.fromEntries(new Intl.DateTimeFormat('en-u-ca-persian',{timeZone:'Asia/Tehran',year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(new Date()).map(x=>[x.type,x.value]));return p.year+'/'+p.month+'/'+p.day;}
function normalizePhone(v){return digits(v).replace(/[\s-]/g,'').replace(/^(?:\+98|0098|98)(?=9)/,'0').replace(/^(9\d{9})$/,'0$1');}
function scheduleStatus(r){
 if(r.state==='claimed')return delivery(r.delivery);
 if(r.state==='pending')return Date.parse(r.planned_at)<=Date.now()?'در انتظار گوشی یا بررسی رسید':'زمان‌بندی‌شده';
 return ({cancelled:'لغو شده',expired:'مهلت گذشته؛ ارسال نشد',skipped:'متوقف؛ نیازمند بررسی حساب یا شماره'})[r.state]||r.state;
}
const schedulesOffsets=[[-3,'۳ روز قبل'],[0,'روز سررسید'],[3,'۳ روز بعد'],[7,'۷ روز بعد']];
function scheduleTable(host,rows,all=false){
 host.replaceChildren();
 if(!rows.length){host.append(el('p','هیچ یادآوری خودکاری ثبت نشده.'));return;}
 for(const r of rows){let name='';if(all){try{name=JSON.parse(r.party)[0]+' · ';}catch{}}
  const item=el('p',name+stamp(r.planned_at)+' · '+(schedulesOffsets.find(x=>x[0]===r.offset_days)?.[1]||'')+' · '+scheduleStatus(r));
  if(r.reason)item.title=r.reason;host.append(item);
 }
}
function scheduleControls({a,k,getCurrent,getPhone,body,due}){
 const box=el('section');box.className='mini-card';box.style.marginTop='12px';
 const status=el('p'),table=el('div'),hour=field('ساعت ارسال (تهران، ۸ تا ۱۸)','10',2);
 hour.i.inputMode='numeric';const choices=schedulesOffsets.map(([v,t])=>{const label=el('label',t),input=el('input');input.type='checkbox';input.checked=true;label.prepend(input);label.style.display='block';return {v,label,input};});
 const reload=async()=>{try{const rows=await rpc('schedule_list',{party:k});scheduleTable(table,rows);status.textContent=rows.filter(x=>x.state==='pending'&&Date.parse(x.deadline)>Date.now()).length+' نوبت فعال';}
 catch{status.textContent='جداول یا تابع نسخه V44 نصب نشده‌اند یا اتصال برقرار نیست.';}};
 const enable=button('فعال‌سازی فقط برای این مشتری',async()=>{
  if(enable.disabled)return;const c=getCurrent(),recipient=normalizePhone(getPhone()),day=digits(due.i.value).trim(),h=Number(digits(hour.i.value)),offsets=choices.filter(x=>x.input.checked).map(x=>x.v);
  if(!c||!Number.isSafeInteger(c.receivable)||c.receivable<=0||c.payable>0||!/^09\d{9}$/.test(recipient)||!/^\d{4}\/\d{2}\/\d{2}$/.test(day)||!Number.isInteger(h)||h<8||h>18||!offsets.length){status.textContent='مبلغ، شماره، سررسید، ساعت و نوبت‌ها را بررسی کنید.';return;}
  if(!confirm('یادآوری خودکار فقط برای '+a.name+' ('+recipient+') با سررسید '+day+'؟\nمانده پیش از ارسال از آخرین اطلاعات همگام‌شده محاسبه می‌شود. پرداخت آفلاین یا خارج از برنامه دیده نمی‌شود. برای اختلاف، پرداخت همگام‌نشده یا تغییر گیرنده، ابتدا توقف را بزنید. اخطار نهایی خودکار نیست.'))return;
  enable.disabled=true;
  try{const r=await rpc('schedule_enable',{party:k,phone:recipient,due:day,hour:h,offsets,amount:c.receivable});await reload();status.textContent=r.pending+' نوبت فعال شد؛ نوبت‌های منقضی یا قبلاً ارسال‌شده تکرار نمی‌شوند.';}
  catch{status.textContent='فعال‌سازی تأیید نشد؛ شماره ثبت‌شده، همگام‌سازی و تاریخ را بررسی کنید. ابتدا وضعیت نوبت‌ها را به‌روزرسانی کنید.';}
  finally{enable.disabled=false;}
 });
 const cancel=button('توقف یادآوری خودکار این مشتری',async()=>{if(!confirm('نوبت‌های آینده این مشتری لغو شوند؟ پیام در حال ارسال ممکن است دیگر قابل برگشت نباشد.'))return;try{await rpc('schedule_cancel',{party:k});await reload();}catch{status.textContent='توقف تأیید نشد؛ دوباره وضعیت را بررسی کنید.';}});
 box.append(el('h4','یادآوری خودکار (اختیاری)'),el('p','تاریخ سررسید از فیلد بالا گرفته می‌شود. فقط نوبت‌های انتخاب‌شده و تا ساعت ۲۰ همان روز قابل ارسال‌اند؛ اخطار نهایی دستی است.'),hour.l,...choices.map(x=>x.label),enable,cancel,button('نمایش نوبت‌ها',reload),status,table);body.append(box);
 // No RPC or implicit opt-in until the manager presses a button.
}
function mountScheduleSettings(page){
 const box=el('section');box.className='mini-card';const status=el('p'),table=el('div');
 const reload=async()=>{try{const rows=await rpc('schedule_list');scheduleTable(table,rows,true);status.textContent=rows.filter(x=>x.state==='pending'&&Date.parse(x.deadline)>Date.now()).length+' نوبت فعال (آخرین ۴۰۰ نوبت نشان داده می‌شوند).';}catch{status.textContent='سرویس V44 فعال نیست یا اتصال برقرار نشد.';}};
 const stop=button('توقف تمام یادآوری‌های خودکار',async()=>{if(!confirm('تمام نوبت‌های آینده لغو شوند؟ پیام در حال ارسال ممکن است دیگر قابل برگشت نباشد.'))return;try{await rpc('schedule_cancel_all');await reload();}catch{status.textContent='توقف تأیید نشد؛ دوباره بررسی کنید.';}});
 box.append(el('h4','مدیریت یادآوری خودکار'),el('p','فعال‌سازی فقط از پرونده مشتری و با تأیید مدیر انجام می‌شود.'),button('بررسی نوبت‌های پیامکی',reload),stop,status,table);page.append(box);
}

function reminderForm({a,k,getCurrent,getPhone,body,status,health,refresh}){
 const validDate=v=>typeof v==='string'&&/^\d{4}\/\d{2}\/\d{2}$/.test(v);
 let serverToday=validDate(health.today)?health.today:todayTehran();
 const due=field('سررسید مورد پیگیری (شمسی)',serverToday,10),stage=el('select'),balance=el('p'),feedback=el('p');
 feedback.setAttribute('role','status');feedback.style.cssText='font-size:0.95em;line-height:1.55;border:1px solid currentColor;border-radius:8px;padding:8px;margin:8px 0';
 const setStatus=t=>{feedback.textContent=t;status.textContent=t;};
 for(const [v,t] of [['before','قبل از سررسید'],['due','روز سررسید'],['late','بدهی معوق'],['final','اخطار نهایی']]){const o=el('option',t);o.value=v;stage.append(o);}
 stage.value='due';due.i.placeholder=serverToday;due.i.inputMode='text';
 const autoStage=()=>{const v=digits(due.i.value).trim();if(validDate(v)){if(v<serverToday){if(stage.value!=='final')stage.value='late';}else stage.value=v===serverToday?'due':'before';}};
 due.i.onchange=autoStage;
 const todayButton=button('امروز',()=>{due.i.value=serverToday;stage.value='due';});
 const stageLabel=el('label','نوع یادآوری');stageLabel.append(stage);
 const updateBalance=()=>{const c=getCurrent();balance.textContent=c?'مانده کل حساب مشتری با کارمزد: '+fmt(c.receivable):'حساب دیگر در دسترس نیست.';};updateBalance();
 const errors={
  REMDATE:'تاریخ و نوع یادآوری با تاریخ سرور سازگار نیست. وضعیت را به‌روزرسانی و تاریخ را بررسی کنید.',
  REMINVALID:'اطلاعات درخواست معتبر نیست؛ مبلغ، تاریخ و پرونده را بررسی کنید.',
  REMPHONE:'شماره گیرنده معتبر نیست.',
  REMPAUSE:'ارسال پیامک متوقف است؛ از ابزارهای داشبورد فعال کنید.',
  SCHSYNC:'مانده یا شماره ثبت‌شده در سرور تأیید نشد؛ مشخصات را ذخیره و همگام‌سازی کنید.',
  REMOFFLINE:'گوشی واسط آفلاین است. Termux را فعال و وضعیت را به‌روزرسانی کنید.',
  REMCONFIG:'تنظیمات پیامک کامل نیست.',
  REMLIMIT:'برای این شماره اخیراً یادآوری ثبت شده یا محدودیت ارسال فعال است؛ سوابق را بررسی کنید.',
  REMAUTH:'مجوز مدیر برای ثبت یادآوری تأیید نشد.',
  REMFORMAT:'ساخت متن پیامک ناموفق بود.',
  REMDBERR:'ثبت یادآوری در پایگاه داده تأیید نشد؛ قبل از تلاش دوباره سابقه را بررسی کنید.',
  REMQUEUE:'وضعیت ورود به صف نامشخص است؛ ابتدا سوابق را بررسی کنید.',
  REMHEALTH:'اتصال صف پیامک برقرار نشد.',
  REMOTHER:'درخواست یادآوری تأیید نشد.'
 };
 let attempted=false;
 const send=button('بررسی و ارسال یادآوری',async()=>{
  if(send.disabled||attempted)return;
  const c=getCurrent();
  if(!c||!Number.isSafeInteger(c.receivable)||c.receivable<=0||c.net<=0||c.payable>0){setStatus('طلب قابل پیگیری نیست یا حساب دوطرفه است. ابتدا مبلغ را بررسی کنید.');return;}
  const day=digits(due.i.value).trim(),phone=normalizePhone(getPhone()),mode=stage.value;
  if(!validDate(day)){setStatus('سررسید را با قالب ۱۴۰۵/۱۰/۱۰ وارد کنید.');return;}
  const [,m,d]=day.split('/').map(Number);
  if(m<1||m>12||d<1||d>(m<=6?31:30)){setStatus('روز یا ماه سررسید معتبر نیست.');return;}
  if((mode==='before'&&day<=serverToday)||(mode==='due'&&day!==serverToday)||(['late','final'].includes(mode)&&day>=serverToday)){setStatus('نوع یادآوری با تاریخ سررسید سازگار نیست.');return;}
  if(!/^09\d{9}$/.test(phone)){setStatus('شماره موبایل گیرنده معتبر نیست.');return;}
  if(!confirm('گیرنده: '+phone+' · '+a.name+'\nمانده کل حساب با کارمزد: '+fmt(c.receivable)+'\nسررسید: '+day+' · '+stage.selectedOptions[0].textContent+'\nفقط پس از بررسی مبلغ، کارمزد و نبود پرداخت یا اعتراض، ارسال کنید. ادامه؟'))return;
  send.disabled=true;attempted=true;setStatus('در حال ثبت و فرستادن به صف گوشی…');
  try{const r=await rpc('reminder',{party:k,phone,amount:c.receivable,due:day,stage:mode});setStatus(delivery(r.delivery)+' · شناسه درخواست '+r.id);}
  catch(e){const code=e?.serverCode;const safe=['REMDATE','REMINVALID','REMPHONE','REMPAUSE','SCHSYNC','REMOFFLINE','REMCONFIG','REMFORMAT','REMHEALTH'].includes(code);if(safe){attempted=false;send.disabled=code==='REMOFFLINE'||code==='REMCONFIG'||code==='REMHEALTH';}setStatus((errors[code]||'نتیجه ارسال تأیید نشد؛ سوابق و وضعیت گوشی را بررسی کنید.')+(errors[code]?' ('+code+')':e?.status?' (HTTP '+e.status+')':''));}
  try{await refresh();}catch{}
 });
 send.disabled=!health.sms;
 setStatus(health.sms?'تاریخ امروز و نوع یادآوری پیش‌فرض وارد شده‌اند؛ پیش از ارسال سررسید واقعی را بررسی کنید.':'گوشی واسط آفلاین است یا تنظیمات ناقص است.');
 const refreshBtn=button('به‌روزرسانی وضعیت ارسال',async()=>{
  refreshBtn.disabled=true;
  try{const h=await rpc('health');if(validDate(h.today))serverToday=h.today;updateBalance();await refresh();send.disabled=attempted||!h.sms;setStatus(h.sms?'گوشی واسط آنلاین است؛ وضعیت هر پیام در سوابق زیر نمایش داده می‌شود.':h.smsEnabled===false?'ارسال پیامک متوقف است؛ از ابزارهای داشبورد فعال کنید.':'گوشی واسط آفلاین است یا تنظیمات ناقص است.');}
  catch{setStatus('به‌روزرسانی وضعیت تأیید نشد.');}
  finally{refreshBtn.disabled=false;}
 });
 body.append(el('h4','پیامک یادآوری از گوشی واسط'),balance,due.l,todayButton,stageLabel,send,refreshBtn,feedback);
 scheduleControls({a,k,getCurrent,getPhone,body,due});
 return due;
}
async function reminder(a,getCurrent){
 const k=party(a),{d,body,status}=panel('ارسال یادآوری · '+a.name);
 status.textContent='در حال بررسی گوشی واسط…';
 try{
  const [p,h,health]=await Promise.all([rpc('profile_get',{party:k}),rpc('history',{party:k}),rpc('health')]);if(!d.open)return;
  status.textContent=health.sms?'گوشی واسط آنلاین است.':health.smsEnabled===false?'ارسال پیامک متوقف است.':'گوشی واسط آفلاین است یا تنظیمات ناقص است.';
  const phone=field('شماره گیرنده',p.phone||a.phone,18),hist=el('div');
  body.append(phone.l);
  const draw=h=>{hist.replaceChildren();showHistory(hist,h,()=>{d.close();reminder(a,getCurrent);});};
  reminderForm({a,k,getCurrent,getPhone:()=>phone.i.value,body,status,health,refresh:async()=>draw(await rpc('history',{party:k}))});
  body.append(hist);draw(h);
 }catch{status.textContent='اتصال سرویس یا مجوز مدیر تأیید نشد.';}
}
async function customer(a,getCurrent){const k=party(a),{d,body,status}=panel('مشخصات و پیگیری مطالبات · '+a.name);status.textContent='در حال دریافت…';try{const [p,h,health]=await Promise.all([rpc('profile_get',{party:k}),rpc('history',{party:k}),rpc('health')]);if(!d.open)return;status.textContent='اطلاعات در پرونده سرور ذخیره می‌شوند.';const fields={phone:field('موبایل برای پیامک',p.phone||a.phone,18),province:field('استان',p.province,80),city:field('شهر',p.city,80),address:field('نشانی کامل',p.address,350),postal:field('کد پستی ۱۰ رقمی',p.postal,10),nationalId:field('کد ملی (اختیاری و محرمانه)',p.nationalId,10),secondPhone:field('شماره تماس دوم',p.secondPhone,18)};const form=el('div');Object.values(fields).forEach(f=>form.append(f.l));let saved=p;const save=button('ذخیره مشخصات',async()=>{save.disabled=true;try{const profile=Object.fromEntries(Object.entries(fields).map(([k,f])=>[k,['phone','secondPhone'].includes(k)?normalizePhone(f.i.value):['postal','nationalId'].includes(k)?digits(f.i.value).trim():f.i.value.trim()]));saved=await rpc('profile_save',{party:k,profile});status.textContent='مشخصات در سرور ذخیره شد.';}catch{status.textContent='ذخیره ناموفق؛ کد پستی، ملی، موبایل و اتصال را بررسی کنید.';}finally{save.disabled=false;}});body.append(form,save);
const due=reminderForm({a,k,getCurrent,getPhone:()=>fields.phone.i.value,body,status,health,refresh:async()=>{const nh=await rpc('history',{party:k});hist.replaceChildren();showHistory(hist,nh,()=>{d.close();customer(a,getCurrent);});}});
const exportBtn=button('خروجی کامل سوابق پیامکی و مشخصات',async()=>{try{const history=await fullHistory(k);download('ET-customer-evidence-'+Date.now()+'.json',{party:a.name,profile:saved,history,exportedAt:new Date().toISOString()});}catch{status.textContent='دریافت سوابق تأیید نشد.';}}),printBtn=button('چاپ پیش‌نویس اظهارنامه و سوابق',async()=>{const w=window.open('','_blank');if(!w)return alert('پنجره بازشو را مجاز کنید.');try{const current=getCurrent();if(!current)throw Error();const history=await fullHistory(k);const rows=(current.rows||[]).map(r=>'<tr><td>'+esc(r.date)+'</td><td>'+esc(r.description)+'</td><td>'+fmt(r.debit)+'</td><td>'+fmt(r.credit)+'</td></tr>').join('');const docs=history.documents.map(r=>'<section><strong>'+esc(r.snapshot.number)+' · '+esc(state(r))+'</strong><p>شناسه '+esc(r.id)+' · '+esc(r.verified_at?stamp(r.verified_at):'بدون تأیید')+'</p><p>اثر دیجیتال '+esc(r.doc_hash)+'</p>'+(safeImage(r.signature)?'<img style="max-width:180px;max-height:80px" src="'+r.signature+'">':'')+'</section>').join('');w.document.write('<!doctype html><html dir="rtl"><meta charset="utf-8"><style>body{font:14px Vazir,Tahoma,sans-serif;margin:22px}pre{white-space:pre-wrap;font:inherit;line-height:1.8}table{width:100%;border-collapse:collapse}td,th{border:1px solid #aaa;padding:5px}section{break-inside:avoid;border-bottom:1px solid #ccc;padding:8px}p{overflow-wrap:anywhere}</style><h1>EasyTechno</h1><pre>'+esc(legalText(current,saved,digits(due.i.value)))+'</pre><h2>ریزگردش</h2><table><tr><th>تاریخ</th><th>شرح</th><th>بدهکار</th><th>بستانکار</th></tr>'+rows+'</table><h2>سوابق تأیید (نسخه کامل در خروجی JSON)</h2>'+docs+'<h2>سوابق پیامک‌ها</h2>'+history.messages.map(r=>'<p>'+esc(stamp(r.created_at)+' · '+delivery(r.delivery)+' · '+r.body)+'</p>').join('')+'<p>امضای مدیریت: ......................</p></html>');w.document.close();w.print();}catch{w.close();status.textContent='آماده‌سازی گزارش ناموفق بود.';}});body.append(el('h4','پرونده پیگیری حقوقی'),exportBtn,printBtn);const hist=el('div');body.append(hist);showHistory(hist,h,()=>{d.close();customer(a,getCurrent);});
}catch{status.textContent='اتصال سرویس پیامکی یا مجوز مدیر تأیید نشد.';}}
async function decoratePrint(w,s){if(!eligible(s)||!w||w.closed)return;try{const r=await rpc('proof',{party:party(s),snapshot:s});if(w.closed)return;const doc=w.document,main=doc.querySelector('main');if(!main||doc.getElementById('etSmsProof'))return;if(!r||r.status!=='accepted'||canonical(r.snapshot)!==canonical(s)||!safeImage(r.signature)){await appendPendingQr(w,s);return;}const box=doc.createElement('section');box.id='etSmsProof';box.style.cssText='border:1px solid #999;border-radius:6px;padding:6px;break-inside:avoid;font-size:10px;margin:5px 0';const label=doc.createElement('strong');label.textContent='تأیید پیامکی و امضای مشتری برای همین نسخه سند';box.append(label);for(const t of ['شناسه تأیید: '+r.id,'تاریخ و ساعت تهران: '+stamp(r.verified_at),'موبایل: '+r.phone.slice(0,4)+'***'+r.phone.slice(-4),'اثر دیجیتال سند: '+r.doc_hash,[r.profile?.province,r.profile?.city,r.profile?.address,r.profile?.postal].filter(Boolean).join('، ')])if(t){const p=doc.createElement('div');p.textContent=t;p.style.overflowWrap='anywhere';box.append(p);}const img=doc.createElement('img');img.src=r.signature;img.alt='امضای تأییدشده';img.style.cssText='max-width:100%;max-height:18mm;display:block;margin:auto';box.append(img);const target=main.querySelector('[data-et-customer-signature]');if(target)target.replaceChildren(box);else main.append(box);
}catch{/* Local signature remains distinct; no SMS badge without server proof. */}}
function openSmsControl(){
 const {d,body,status}=panel('کنترل گوشی واسط پیامک');
 const toggle=button('در حال بررسی…',async()=>{}),refresh=button('به‌روزرسانی وضعیت',load);let enabled=null,busy=false;
 async function load(){if(busy)return;busy=true;toggle.disabled=true;try{const r=await rpc('sms_control_get');if(!d.open)return;enabled=r.enabled===true;status.textContent=(enabled?'فعال برای ارسال':'ارسال متوقف است')+' · '+(r.online?'گوشی آنلاین':'گوشی آفلاین');toggle.textContent=enabled?'خاموش کردن ارسال پیامک':'روشن کردن ارسال پیامک';toggle.disabled=false;}catch{status.textContent='وضعیت تأیید نشد؛ نصب SQL و Edge V45 را بررسی کنید.';}finally{busy=false;}}
 toggle.onclick=async()=>{if(busy||enabled===null)return;if(!confirm(enabled?'ارسال‌های در صف لغو شوند؟ پیام تحویل‌شده به گوشی ممکن است ارسال شده باشد. یادآوری‌های خودکار فقط در بازه معتبر خود پس از فعال‌سازی قابل ارسال‌اند.':'ارسال پیامک و یادآوری‌های معتبر فعال شوند؟'))return;toggle.disabled=true;busy=true;try{await rpc('sms_control_set',{enabled:!enabled});}catch{status.textContent='تغییر وضعیت تأیید نشد؛ دوباره وضعیت را بررسی کنید.';}finally{busy=false;await load();}};
 body.append(el('p','این دکمه مجوز ارسال را کنترل می‌کند؛ Termux باید مانند قبل در گوشی نصب و در حال اجرا باشد. شماره سیم‌کارت تنظیم‌شده: 09385258209.'),toggle,refresh);void load();
}
function mountControl(){const actions=document.querySelector('.layout>.content>.topbar>.top-actions');if(actions&&!$('etSmsControlV45')){const b=button('کنترل پیامک / Termux',openSmsControl);b.id='etSmsControlV45';b.setAttribute('data-et-mobile-extra','');actions.append(b);}}
function mountSettings(){const page=$('settingsPage');if(!page)return;const box=el('section');box.className='mini-card';box.style.marginTop='14px';const status=el('p');box.append(el('h4','تأیید پیامکی و مستندات حقوقی'),button('کنترل ارسال پیامک',openSmsControl),el('p','اطلاعات سرویس فقط در Supabase تنظیم می‌شود. صدور و یادآوری با تأیید شما صورت می‌گیرد.'),button('بررسی سرویس',async()=>{try{const r=await rpc('health');status.textContent=r.protocol!=='short-v39'?'سرویس V39 هنوز نصب نشده است.':r.sms?'اتصال برقرار؛ گوشی ارسال پیامک کوتاه V39 آنلاین است.':r.smsEnabled===false?'اتصال برقرار؛ ارسال پیامک متوقف است.':'اتصال سرور برقرار؛ گوشی آفلاین یا تنظیمات ناقص است.';}catch{status.textContent='SQL، Edge Function یا مجوز مدیر هنوز فعال نیست.';}}),button('پشتیبان همه پرونده‌های پیامکی',async()=>{if(!confirm('فایل شامل مشخصات خصوصی و امضاهاست؛ در محلی امن نگه دارید. دانلود شود؟'))return;try{const data={profiles:[],documents:[],messages:[]};for(let offset=0;offset<=100000;offset+=20){const r=await rpc('export',{offset});for(const k of Object.keys(data))data[k].push(...r[k]);if(Object.keys(data).every(k=>r[k].length<20)){download('ET-V35-private-backup-'+Date.now()+'.json',{format:'ET-V35-evidence-export',exportedAt:new Date().toISOString(),...data});status.textContent='خروجی مستندات دریافت شد؛ این فایل واردکننده خودکار ندارد.';return;}}throw Error();}catch{status.textContent='پشتیبان کامل دریافت نشد.';}}),status);page.append(box);mountScheduleSettings(page);}
window.ETAcceptV35={issue,customer,reminder,decoratePrint,eligible};mountSettings();mountControl();
const old=window.ETPaymentPortal?.decoratePrint;if(old)window.ETPaymentPortal.decoratePrint=async(w,s)=>{await decoratePrint(w,s);await old(w,s);};
})();
