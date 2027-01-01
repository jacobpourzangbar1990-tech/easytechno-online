'use strict';
(()=>{
const $=id=>document.getElementById(id),C=window.ETPaymentCore,token=location.hash.slice(1),cfg=window.ET_CONFIG||{},base=String(cfg.supabaseUrl||'').replace(/\/$/,'');let image='',working=false;
function status(t){$('status').textContent=t;}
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
$('file').onchange=async()=>{if(working)return;working=true;$('file').disabled=true;image='';$('preview').hidden=true;$('send').disabled=true;try{image=await C.photo($('file').files[0]);$('preview').src='data:image/jpeg;base64,'+image;$('preview').hidden=false;status('عکس آماده است؛ مبلغ، تاریخ و شماره پیگیری را وارد کنید.');}catch(e){status(e.message);}finally{working=false;$('file').disabled=false;$('send').disabled=false;}};
$('receipt').onsubmit=async e=>{e.preventDefault();if(working||!image||!$('consent').checked)return;working=true;$('file').disabled=$('send').disabled=true;try{const p={p_amount:C.amount($('amount').value),p_date:C.date($('paidDate').value),p_reference:C.reference($('reference').value),p_image:image};await rpc('submit',p);$('receipt').reset();image='';$('preview').hidden=true;status('رسید ارسال شد و در انتظار تأیید مدیریت است.');try{await load();}catch{}}catch(err){status(err.message);}finally{working=false;$('file').disabled=$('send').disabled=false;}};
load().then(()=>status('')).catch(e=>status(e.message));
})();
