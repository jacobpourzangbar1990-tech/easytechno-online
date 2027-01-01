'use strict';
(()=>{
const $=id=>document.getElementById(id),C=window.ETPaymentCore,token=location.hash.slice(1),cfg=window.ET_CONFIG||{},base=String(cfg.supabaseUrl||'').replace(/\/$/,'');let image='',working=false;
function status(t){$('status').textContent=t;}
function ocrStatus(t){status(t);$('ocrFeedback').textContent=t;}
const errors={DISABLED:'سرویس هوش مصنوعی هنوز فعال نیست؛ اطلاعات را دستی وارد کنید.',LIMIT:'سقف درخواست آنلاین رسیده است؛ دستی وارد کنید.',DUPLICATE:'این تصویر قبلاً برای همین لینک ارسال شده است؛ دوباره ثبت نکنید.',PROVIDER_LIMIT:'اعتبار یا محدودیت سرویس هوش مصنوعی؛ دستی وارد کنید.',AUTH:'مجوز معتبر نیست.',LINK:'لینک معتبر نیست.',UNREADABLE:'تصویر خوانده نشد؛ لطفاً دستی وارد کنید.',PROVIDER:'سرویس هوش مصنوعی پاسخ نداد؛ دستی وارد کنید.'};
async function aiRead(){
 const k=String(cfg.publishableKey||'');if(!/^[A-Za-z0-9_-]{43}$/.test(token)||!/^https:\/\/[a-z0-9-]+\.supabase\.co$/.test(base)||!k)throw Error('لینک معتبر نیست.');
 const headers={apikey:k,'Content-Type':'application/json'};if(k.split('.').length===3)headers.Authorization='Bearer '+k;
 const r=await fetch(base+'/functions/v1/et-receipt-ocr-v47',{method:'POST',headers,body:JSON.stringify({mode:'public',token,image,consent:true}),cache:'no-store',referrerPolicy:'no-referrer',signal:AbortSignal.timeout(70000)});
 const x=await r.json().catch(()=>({}));if(!r.ok||!x.ok)throw Error(errors[x.code]||'خواندن آنلاین ممکن نشد؛ از روش دستی استفاده کنید.');return x.fields;
}
function summary(v){return 'پیشنهاد هوش مصنوعی: '+(v.amount?fmt(v.amount):'مبلغ نامشخص')+' | '+(v.date||'تاریخ نامشخص')+' | '+(v.reference?'پیگیری '+v.reference:'پیگیری نامشخص')+(v.bank?' | بانک '+v.bank:'')+(v.time?' | ساعت '+v.time:'')+(v.from_last4?' | چهار رقم آخر مبدأ '+v.from_last4:'')+(v.to_last4?' | چهار رقم آخر مقصد '+v.to_last4:'')+'؛ این اطلاعات از روی عکس است، نه تأیید بانک.';
}
async function rpc(n,p){
 const key=String(cfg.publishableKey||'');let anonymous=key.startsWith('sb_publishable_'),legacy=false;
 if(key.split('.').length===3){try{const payload=key.split('.')[1].replaceAll('-','+').replaceAll('_','/');legacy=JSON.parse(atob(payload)).role==='anon';}catch{}}
 if(!/^[A-Za-z0-9_-]{43}$/.test(token)||!/^https:\/\/[a-z0-9-]+\.supabase\.co$/.test(base)||(!anonymous&&!legacy))throw Error('لینک یا کلید عمومی سرویس معتبر نیست.');
 const response=await fetch(base+'/rest/v1/rpc/et_portal_public_'+n,{method:'POST',headers:{apikey:key,'Content-Type':'application/json',...(legacy?{Authorization:'Bearer '+key}:{})},body:JSON.stringify({p_token:token,...p}),cache:'no-store',referrerPolicy:'no-referrer'});
 if(!response.ok)throw Error('انجام نشد؛ لینک، اتصال، محدودیت ارسال یا تکراری بودن رسید را بررسی کنید.');return response.json();
}
function row(parent,k,v){if(v==null||v==='')return;const r=document.createElement('div');r.className='row';const a=document.createElement('span'),b=document.createElement('strong');a.textContent=k;b.textContent=v;r.append(a,b);parent.append(r);}
const fmt=v=>Number(v).toLocaleString('fa-IR')+' تومان';
async function load(){const r=await rpc('get',{}),d=r.document;if(!d)throw Error('سند در دسترس نیست.');$('doc').replaceChildren();$('bank').replaceChildren();$('receipts').replaceChildren();row($('doc'),'مشتری',d.name);row($('doc'),'شماره سند',d.number);row($('doc'),'تاریخ سند',d.date);row($('doc'),'مبلغ سند',fmt(d.amount));for(const [k,v] of [['بانک',d.bank?.bank],['صاحب حساب',d.bank?.holder],['شماره کارت',d.bank?.card],['شبا',d.bank?.iban],['شماره حساب',d.bank?.account]])row($('bank'),k,v);for(const v of r.receipts||[])row($('receipts'),v.date+' · '+fmt(v.amount),({pending:'در انتظار بررسی',processing:'در حال رسیدگی',approved:'تأیید شده',rejected:'رد شده'})[v.status]||'—');if(!(r.receipts||[]).length)$('receipts').textContent='رسیدی ارسال نشده است.';$('panel').hidden=false;}
$('file').onchange=async()=>{if(working)return;working=true;$('file').disabled=true;image='';$('preview').hidden=true;$('ocr').disabled=$('aiOCR').disabled=true;$('ocrFeedback').textContent='';$('send').disabled=true;try{image=await C.photo($('file').files[0]);$('preview').src='data:image/jpeg;base64,'+image;$('preview').hidden=false;$('ocr').disabled=$('aiOCR').disabled=false;status('عکس آماده است.');}catch(e){status(e.message);}finally{working=false;$('file').disabled=false;$('send').disabled=false;}if(image)void $('ocr').onclick();};
$('ocr').onclick=async()=>{if(!image||working)return;working=true;$('file').disabled=$('send').disabled=$('ocr').disabled=$('aiOCR').disabled=true;ocrStatus('در حال خواندن محلی تصویر…');try{const r=await C.ocr(image,ocrStatus),v=r.fields||C.parseReceipt(r.text);if(v.amount&&!$('amount').value)$('amount').value=v.amount;if(v.date&&!$('paidDate').value)$('paidDate').value=v.date;if(v.reference&&!$('reference').value)$('reference').value=v.reference;ocrStatus('پیشنهادهای خوانده‌شده را بررسی کنید. '+(r.lang==='eng'?'مدل فارسی نصب نیست. ':'')+(!v.amount&&!v.date&&!v.reference?'اطلاعات واضح نبود؛ دستی وارد کنید.':''));}catch(e){ocrStatus('خواندن خودکار ممکن نشد؛ دستی وارد کنید یا گزینه هوش مصنوعی آنلاین را انتخاب کنید.');}finally{working=false;$('file').disabled=$('send').disabled=$('ocr').disabled=$('aiOCR').disabled=false;}};
$('aiOCR').onclick=async()=>{
 if(!image||working)return;
 if(!confirm('برای خواندن آنلاین، تصویر همین رسید به سرویس OpenAI ارسال می‌شود؛ ممکن است حاوی اطلاعات بانکی باشد و هزینه پردازش دارد. طبق شرایط سرویس، داده‌ها ممکن است در لاگ‌های امنیتی نگه‌داری شوند. این گزینه اختیاری است و ثبت دستی همیشه ممکن است. اجازه ارسال تصویر را می‌دهید؟'))return;
 working=true;$('file').disabled=$('send').disabled=$('ocr').disabled=$('aiOCR').disabled=true;ocrStatus('در حال خواندن با هوش مصنوعی آنلاین…');
 try{const v=await aiRead();ocrStatus(summary(v));if((v.amount||v.date||v.reference)&&confirm(summary(v)+'\nمقادیر پیشنهادی در فرم جایگزین شوند؟')){if(v.amount)$('amount').value=v.amount;if(v.date)$('paidDate').value=v.date;if(v.reference)$('reference').value=v.reference;}}
 catch(e){ocrStatus(e.message||'خواندن آنلاین ممکن نشد؛ دستی وارد کنید.');}
 finally{working=false;$('file').disabled=$('send').disabled=$('ocr').disabled=$('aiOCR').disabled=false;}
};
$('receipt').onsubmit=async e=>{e.preventDefault();if(working||!image||!$('consent').checked)return;working=true;$('file').disabled=$('send').disabled=true;try{const p={p_amount:C.amount($('amount').value),p_date:C.date($('paidDate').value),p_reference:C.reference($('reference').value),p_image:image};await rpc('submit',p);$('receipt').reset();image='';$('preview').hidden=true;$('ocr').disabled=$('aiOCR').disabled=true;$('ocrFeedback').textContent='';status('رسید ارسال شد و در انتظار تأیید مدیریت است.');try{await load();}catch{}}catch(err){status(err.message);}finally{working=false;$('file').disabled=$('send').disabled=false;}};
load().then(()=>status('')).catch(e=>status(e.message));
})();
