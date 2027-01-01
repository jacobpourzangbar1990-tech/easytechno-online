'use strict';
(()=>{
 const KEY='shopCustomerMessengers_v1',channels=[
  ['whatsapp','واتساپ','W','#178b53'],['telegram','تلگرام','✈','#208bc3'],['eitaa','ایتا','E','#c45b17'],['bale','بله','ب','#078f85'],['rubika','روبیکا','R','#7754bf'],['soroush','سروش پلاس','S','#305da4']];
 const el=(tag,t,cl)=>{const x=document.createElement(tag);if(t!==undefined)x.textContent=t;if(cl)x.className=cl;return x;};
 const button=(t,fn)=>{const b=el('button',t,'btn-soft');b.type='button';b.onclick=fn;return b;};
 const key=s=>{const k=window.ETPortalLedger?.partyKey(s);if(!k||typeof k!=='string')throw Error('شناسه مشتری معتبر نیست.');return k;};
 const read=()=>{const v=JSON.parse(ETStorage.getItem(KEY)||'{}');if(!v||typeof v!=='object'||Array.isArray(v))throw Error('تنظیمات پیام‌رسان نامعتبر است.');return v;};
 const profile=s=>{const p=read()[key(s)]||{};return {enabled:channels.filter(c=>Array.isArray(p.enabled)&&p.enabled.includes(c[0])).map(c=>c[0]),preferred:channels.some(c=>c[0]===p.preferred)&&Array.isArray(p.enabled)&&p.enabled.includes(p.preferred)?p.preferred:'',telegram:typeof p.telegram==='string'&&/^[A-Za-z][A-Za-z0-9_]{4,31}$/.test(p.telegram)?p.telegram:''};};
 const phone=s=>{let p=String(s||'').replace(/[۰-۹]/g,c=>'۰۱۲۳۴۵۶۷۸۹'.indexOf(c)).replace(/[٠-٩]/g,c=>'٠١٢٣٤٥٦٧٨٩'.indexOf(c)).replace(/[^0-9]/g,'');p=p.replace(/^(?:0098|98)(?=9)/,'0').replace(/^9(?=\d{9}$)/,'09');return /^09\d{9}$/.test(p)?'98'+p.slice(1):'';};
 const money=n=>Number(n||0).toLocaleString('en-US')+' تومان';
 const panel=title=>{const d=el('dialog',undefined,'et-messenger-dialog'),body=el('section'),status=el('p');d.dir='rtl';status.setAttribute('role','status');d.append(el('h3',title),button('بستن',()=>d.close()),status,body);d.onclose=()=>d.remove();document.body.append(d);d.showModal();return {d,body,status};};
 const channelName=id=>channels.find(c=>c[0]===id)?.[1]||'اشتراک‌گذاری';
 function createText(s){
  const lines=['ایزی تکنو',String(s.number||'ریزحساب'),String(s.date||''),'مشتری: '+String(s.name||'')];
  if(s.kind==='statement'){lines.push('بدهی مشتری با کارمزد: '+money(s.receivable),'بدهی فروشگاه: '+money(s.payable));for(const r of s.rows||[])lines.push(r.date+' | '+r.description+' | بدهکار '+money(r.debit)+' | بستانکار '+money(r.credit));}
  else{lines.push('مبلغ: '+money(s.amount));if(s.summary?.credit!==undefined)lines.push('مانده: '+money(s.summary.credit));for(const r of s.lines||[])lines.push(r.name+' × '+r.qty+' | '+money(r.total));if(s.title)lines.push(s.title);}
  return lines.filter(Boolean).join('\n');
 }
 async function copy(text,status){try{await navigator.clipboard.writeText(text);status.textContent='متن کپی شد. در گفتگوی مشتری جای‌گذاری کنید.';}catch{status.textContent='کپی خودکار ممکن نیست؛ متن را انتخاب و کپی کنید.';}}
 function direct(id,s,p,text,status){
  if(!confirm('گفتگوی '+channelName(id)+' برای '+s.name+' باز شود؟ پیش از ارسال، مخاطب و متن را بررسی کنید.'))return;
  if(id==='whatsapp'){const n=phone(s.phone);if(!n){status.textContent='شماره موبایل معتبر نیست؛ از کپی متن استفاده کنید.';return;}const u='https://wa.me/'+n+(text.length<=1400?'?text='+encodeURIComponent(text):'');window.open(u,'_blank','noopener,noreferrer');if(text.length>1400)status.textContent='متن طولانی است؛ آن را کپی و در گفتگو جای‌گذاری کنید.';else status.textContent='گفتگو باز شد؛ ارسال را در واتساپ انجام دهید.';}
  else if(id==='telegram'&&p.telegram){window.open('https://t.me/'+p.telegram,'_blank','noopener,noreferrer');status.textContent='گفتگو باز شد؛ متن را کپی و جای‌گذاری کنید.';}
  else{status.textContent='متن را کپی کنید و پیام‌رسان '+channelName(id)+' را خودتان باز کنید.';}
 }
 function share(s,id='',message='',opts={}){
  const {d,body,status}=panel('ارسال برای '+s.name);let p;try{p=profile(s);}catch(e){status.textContent=e.message;return;}
  const text=el('textarea');text.rows=7;text.readOnly=true;text.value=message||createText(s);
  if(!message&&s.kind==='statement'){const kind=el('select');for(const [v,t] of [['debt','مانده بدهی با کارمزد'],['statement','ریزحساب کامل']]){const o=el('option',t);o.value=v;kind.append(o);}
   const update=()=>{text.value=kind.value==='statement'?createText(s):'ایزی تکنو\nبدهی '+money(s.receivable)+'\n'+s.date+'\n'+s.name;};kind.onchange=update;body.append(kind);update();}
  body.append(text,button('کپی متن',()=>{if(opts.expires&&Date.now()>=opts.expires){status.textContent='اعتبار لینک تمام شده است.';return;}copy(text.value,status);}));
  const actions=el('div',undefined,'et-msg-actions');const ids=id?[id]:p.enabled;
  for(const c of ids)actions.append(button(channelName(c),()=>{if(opts.expires&&Date.now()>=opts.expires){status.textContent='اعتبار لینک تمام شده است.';return;}direct(c,s,p,text.value,status);}));
  if(navigator.share)actions.append(button('اشتراک‌گذاری با گوشی',async()=>{if(opts.expires&&Date.now()>=opts.expires){status.textContent='اعتبار لینک تمام شده است.';return;}try{await navigator.share({text:text.value});status.textContent='متن به پنجره اشتراک‌گذاری تحویل شد؛ ارسال را بررسی کنید.';}catch{status.textContent='اشتراک‌گذاری انجام نشد؛ از کپی متن استفاده کنید.';}}));
  body.append(actions);
  if(!opts.expires){
   const label=el('label','فایل PDF فاکتور (ابتدا از بخش چاپ ذخیره کنید)');const file=el('input');file.type='file';file.accept='application/pdf,.pdf';label.append(file);body.append(label,button('اشتراک‌گذاری PDF انتخاب‌شده',async()=>{const f=file.files?.[0];if(!f){status.textContent='ابتدا فایل PDF را انتخاب کنید.';return;}if(!confirm('فایل انتخاب‌شده متعلق به همین مشتری است؟'))return;try{if(!navigator.canShare?.({files:[f]}))throw Error();await navigator.share({files:[f]});status.textContent='فایل به پنجره اشتراک‌گذاری تحویل شد؛ ارسال را بررسی کنید.';}catch{status.textContent='اشتراک‌گذاری فایل ممکن نیست؛ PDF را در گفتگوی مشتری به‌صورت دستی پیوست کنید.';}}));
   if(opts.getSnapshot&&window.ETAcceptV35?.eligible(s))body.append(button('ایجاد لینک تأیید و امضا (کد پیامکی)',()=>{d.close();window.ETAcceptV35.issue(opts.getSnapshot);}));
  }
  if(opts.expires)setTimeout(()=>{if(d.open){text.value='';status.textContent='مهلت لینک پایان یافت.';body.querySelectorAll('button').forEach(b=>b.disabled=true);}},Math.max(0,opts.expires-Date.now()));
 }
 function configure(s,refresh){
  const {d,body,status}=panel('پیام‌رسان‌های '+s.name);let p,initial;try{initial=ETStorage.getItem(KEY);p=profile(s);}catch(e){status.textContent=e.message;return;}
  const selected=new Set(p.enabled),pref=el('select'),user=el('input');user.value=p.telegram;user.placeholder='نام کاربری تلگرام (اختیاری)';user.maxLength=32;
  const fill=()=>{const old=pref.value||p.preferred;pref.replaceChildren();const none=el('option','بدون اولویت');none.value='';pref.append(none);for(const id of selected){const o=el('option',channelName(id));o.value=id;pref.append(o);}pref.value=selected.has(old)?old:'';};
  for(const [id,name] of channels){const label=el('label',undefined,'et-msg-check'),c=el('input');c.type='checkbox';c.checked=selected.has(id);c.onchange=()=>{if(c.checked)selected.add(id);else selected.delete(id);fill();};label.append(c,el('span',name));body.append(label);}
  fill();body.append(el('label','پیام‌رسان اصلی'),pref,el('label','نام کاربری تلگرام، فقط در صورت تأیید مشتری'),user,button('ذخیره انتخاب‌ها',()=>{try{const username=user.value.trim().replace(/^@/,'');if(username&&!/^[A-Za-z][A-Za-z0-9_]{4,31}$/.test(username))throw Error('نام کاربری تلگرام معتبر نیست.');if(ETStorage.getItem(KEY)!==initial)throw Error('تنظیمات تغییر کرده؛ دوباره باز کنید.');const all=read(),k=key(s);all[k]={enabled:[...selected],preferred:pref.value,telegram:username};const raw=JSON.stringify(all);ETStorage.setItem(KEY,raw);if(ETStorage.getItem(KEY)!==raw)throw Error('ذخیره تأیید نشد.');d.close();refresh?.();}catch(e){status.textContent=e.message;}}));
 }
 function render(s,getSnapshot,refresh){
  const box=el('section',undefined,'et-msg-section');box.append(el('h4','ارتباط با مشتری'));let p;try{p=profile(s);}catch(e){box.append(el('p',e.message));return box;}
  const grid=el('div',undefined,'et-msg-grid');
  for(const [id,name,mark,color] of channels){const b=button('',()=>{if(!p.enabled.includes(id))configure(s,refresh);else share(getSnapshot(),id,'',{getSnapshot});});b.className='et-msg-icon-btn';b.setAttribute('aria-label',name+(p.enabled.includes(id)?'؛ ثبت شده':'؛ ثبت نشده'));const icon=el('span',mark,'et-msg-icon');icon.style.setProperty('--et-msg-color',color);if(!p.enabled.includes(id))icon.classList.add('et-msg-inactive');b.append(icon,el('small',name+(p.preferred===id?' ★':'')));grid.append(b);}
  box.append(grid,button('تنظیم پیام‌رسان‌های مشتری',()=>configure(s,refresh)),button('ارسال بدهی / ریزحساب',()=>share(getSnapshot(),p.preferred,'',{getSnapshot})));return box;
 }
 window.ETMessenger={render,share,createText,phone,profile};
})();
