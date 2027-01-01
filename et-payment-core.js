/* Shared local helpers: bank fields, receipt suggestions, private-link QR. */
(function(g){
'use strict';
const digits=s=>String(s??'').replace(/[۰-۹]/g,c=>String('۰۱۲۳۴۵۶۷۸۹'.indexOf(c))).replace(/[٠-٩]/g,c=>String('٠١٢٣٤٥٦٧٨٩'.indexOf(c)));
const trim=(s,n)=>String(s??'').trim().slice(0,n);
const cleanNum=s=>digits(s).replace(/[\s-]/g,'').toUpperCase();
function ibanOK(v){if(!/^IR[0-9]{24}$/.test(v))return false;const t=v.slice(4)+'1827'+v.slice(2,4);let r=0;for(const d of t)r=(r*10+Number(d))%97;return r===1;}
function bank(b){const out={id:trim(b.id,80),bank:trim(b.bank,80),holder:trim(b.holder,120),card:cleanNum(b.card),iban:cleanNum(b.iban),account:cleanNum(b.account)};if(!out.bank||!out.holder||!out.card&&!out.iban&&!out.account)throw Error('نام بانک، صاحب حساب و حداقل یک شماره لازم است.');if(out.card&&!/^\d{16}$/.test(out.card))throw Error('شماره کارت باید ۱۶ رقم باشد.');if(out.iban&&!ibanOK(out.iban))throw Error('شماره شبای ایران معتبر نیست.');if(out.account&&!/^\d{3,40}$/.test(out.account))throw Error('شماره حساب نامعتبر است.');return out;}
function amount(v){const t=digits(v).replace(/[\s,٬]/g,'');if(!/^\d{1,14}$/.test(t)||!Number.isSafeInteger(+t)||+t<=0||+t>1e13)throw Error('مبلغ تومان معتبر نیست.');return +t;}
function date(v){const s=digits(v).trim().replaceAll('-','/');const m=/^(1[34]\d{2})\/(\d{1,2})\/(\d{1,2})$/.exec(s);if(!m||+m[2]<1||+m[2]>12||+m[3]<1||+m[3]>(+m[2]<=6?31:30))throw Error('تاریخ شمسی را به شکل ۱۴۰۵/۱۰/۱۰ وارد کنید.');return m[1]+'/'+m[2].padStart(2,'0')+'/'+m[3].padStart(2,'0');}
function reference(v){const s=digits(v).trim().replace(/\s/g,'');if(!/^[0-9A-Za-z-]{3,64}$/.test(s))throw Error('شماره پیگیری را وارد کنید.');return s;}
function parseReceipt(text){
 const t=digits(text).replace(/[يى]/g,'ی').replace(/ك/g,'ک').replace(/[\u200c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g,' ').replace(/،/g,',').replace(/\u066c/g,',');
 const dates=[...t.matchAll(/\b1[34]\d{2}\s*[-/]\s*\d{1,2}\s*[-/]\s*\d{1,2}\b/g)].map(x=>{try{return date(x[0].replace(/\s/g,''));}catch{return null;}}).filter(Boolean);
 const lines=t.split(/\r?\n/).map(x=>x.trim()).filter(Boolean), amounts=[], fallback=[];
 const forbidden=/مانده|موجودی|کارمزد|هزینه|شماره|پیگیری|مرجع|کارت|حساب|شبا|balance|fee|reference|card|account/i;
 const label=/مبلغ|واریز|انتقال|amount|total/i,unit=/ریال|تومان|تومن|rial|toman/i;
 function scan(line,explicit){
  if(forbidden.test(line)||!unit.test(line)||/ریال|rial/i.test(line)&&/تومان|تومن|toman/i.test(line))return;
  const m=line.match(/(?:^|[^\d])([0-9][0-9, ]{0,20})\s*(?:ریال|تومان|تومن|rial|toman)/i)||line.match(/(?:ریال|تومان|تومن|rial|toman)\s*[:=]?\s*([0-9][0-9, ]{0,20})/i);
  if(!m)return;
  try{let n=amount(m[1]);if(/ریال|rial/i.test(line)){if(n%10)return;n/=10;}if(n>0)(explicit?amounts:fallback).push(n);}catch{}
 }
 for(let i=0;i<lines.length;i++){const line=lines[i];if(forbidden.test(line))continue;scan(line,label.test(line));if(label.test(line)&&!unit.test(line)&&i+1<lines.length&&!forbidden.test(lines[i+1]))scan(line+' '+lines[i+1],true);}
 const refs=[...t.matchAll(/(?:شماره\s*پیگیری|کد\s*پیگیری|شماره\s*مرجع|شماره\s*ارجاع|reference|tracking|trace)\s*[:=]?\s*([0-9A-Za-z-]{3,64})/gi)].map(x=>x[1]);
 for(const line of lines){const m=line.match(/^\s*([0-9A-Za-z-]{3,64})\s*[:=]?\s*(?:شماره\s*(?:ارجاع|مرجع|پیگیری)|کد\s*پیگیری)\s*$/i);if(m)refs.push(m[1]);}
 const unique=a=>[...new Set(a)], values=unique(amounts.length?amounts:fallback);
 return {amount:values.length===1?values[0]:null,date:unique(dates).length===1?dates[0]:null,reference:unique(refs).length===1?refs[0]:null};
}
function token(){const a=crypto.getRandomValues(new Uint8Array(32));return btoa(String.fromCharCode(...a)).replaceAll('+','-').replaceAll('/','_').replace(/=+$/,'');}
function portalURL(t){if(!/^[A-Za-z0-9_-]{43}$/.test(t))throw Error('Invalid link');const u=new URL('customer-portal.html',location.href);u.hash=t;return u.href;}
function qr(url){if(!/^https?:\/\/[\x21-\x7e]+$/.test(url)||url.length>500)throw Error('آدرس QR معتبر نیست.');const q=new g.ETQRCode(-1,g.ETQRError.M);q.addData(url);q.make();const n=q.getModuleCount();let p='';for(let y=0;y<n;y++)for(let x=0;x<n;x++)if(q.isDark(y,x))p+='M'+(x+4)+' '+(y+4)+'h1v1h-1z';return '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 '+(n+8)+' '+(n+8)+'" width="150" height="150" shape-rendering="crispEdges" role="img" aria-label="QR"><rect width="100%" height="100%" fill="#fff"/><path fill="#000" d="'+p+'"/></svg>';}
async function photo(file){if(!file||!/^image\/(jpeg|png|webp)$/.test(file.type)||file.size>15*1024*1024)throw Error('عکس JPG، PNG یا WebP تا ۱۵ مگابایت انتخاب کنید.');const bmp=await createImageBitmap(file);try{if(!bmp.width||!bmp.height||bmp.width*bmp.height>50000000)throw Error('ابعاد تصویر بیش از حد است.');const c=document.createElement('canvas'),scale=Math.min(1,1600/Math.max(bmp.width,bmp.height));c.width=Math.max(1,Math.round(bmp.width*scale));c.height=Math.max(1,Math.round(bmp.height*scale));const ctx=c.getContext('2d');ctx.fillStyle='#fff';ctx.fillRect(0,0,c.width,c.height);ctx.drawImage(bmp,0,0,c.width,c.height);for(const quality of [.85,.7,.55,.4,.25]){const s=c.toDataURL('image/jpeg',quality).split(',')[1];if(s&&s.length<=800000&&s.startsWith('/9j/'))return s;}throw Error('حجم عکس هنوز زیاد است؛ تصویر کوچک‌تر انتخاب کنید.');}finally{bmp.close();}}
// Receipt-only preprocessing. The stored receipt is never replaced.
function paperBounds(gray,w,h){
 const n=w*h,mask=new Uint8Array(n),queue=new Int32Array(n);let best=null;
 for(let i=0;i<n;i++)mask[i]=gray[i]>=170?1:0;
 for(let i=0;i<n;i++){
  if(mask[i]!==1)continue;let left=w,right=0,top=h,bottom=0,head=0,tail=0;mask[i]=2;queue[tail++]=i;
  while(head<tail){const p=queue[head++],x=p%w,y=(p/w)|0;left=Math.min(left,x);right=Math.max(right,x);top=Math.min(top,y);bottom=Math.max(bottom,y);
   if(x>0&&mask[p-1]===1){mask[p-1]=2;queue[tail++]=p-1;}if(x+1<w&&mask[p+1]===1){mask[p+1]=2;queue[tail++]=p+1;}if(y>0&&mask[p-w]===1){mask[p-w]=2;queue[tail++]=p-w;}if(y+1<h&&mask[p+w]===1){mask[p+w]=2;queue[tail++]=p+w;}
  }
  const ww=right-left+1,hh=bottom-top+1,area=ww*hh;
  if(ww>=w*.14&&hh>=h*.14&&tail>=n*.045&&tail/area>.60&&area<n*.93&&(!best||tail>best.count))best={x:left,y:top,w:ww,h:hh,count:tail};
 }
 return best;
}
function localContrast(data,w,h){
 const stride=w+1,sum=new Float64Array(stride*(h+1));
 for(let y=0;y<h;y++){let row=0;for(let x=0;x<w;x++){const p=4*(y*w+x),v=(data[p]*77+data[p+1]*150+data[p+2]*29)/256;row+=v;sum[(y+1)*stride+x+1]=sum[y*stride+x+1]+row;}}
 const radius=Math.max(10,Math.round(Math.min(w,h)*.025));
 for(let y=0;y<h;y++)for(let x=0;x<w;x++){
  const p=4*(y*w+x),x0=Math.max(0,x-radius),x1=Math.min(w,x+radius+1),y0=Math.max(0,y-radius),y1=Math.min(h,y+radius+1),avg=(sum[y1*stride+x1]-sum[y0*stride+x1]-sum[y1*stride+x0]+sum[y0*stride+x0])/((x1-x0)*(y1-y0));
  const v=(data[p]*77+data[p+1]*150+data[p+2]*29)/256;const k=Math.max(0,Math.min(255,230+(v-avg)*4));data[p]=data[p+1]=data[p+2]=k;
 }
 return data;
}
async function receiptVariants(uri){
 const img=new Image();await new Promise((resolve,reject)=>{img.onload=resolve;img.onerror=()=>reject(Error('تصویر نامعتبر'));img.src=uri;});
 const iw=img.naturalWidth,ih=img.naturalHeight;if(!iw||!ih)throw Error('تصویر نامعتبر');
 const small=document.createElement('canvas'),factor=Math.min(1,480/Math.max(iw,ih));small.width=Math.max(1,Math.round(iw*factor));small.height=Math.max(1,Math.round(ih*factor));
 const sc=small.getContext('2d',{willReadFrequently:true});sc.drawImage(img,0,0,small.width,small.height);const raw=sc.getImageData(0,0,small.width,small.height).data,gray=new Uint8Array(small.width*small.height);for(let j=0;j<gray.length;j++)gray[j]=(raw[j*4]*77+raw[j*4+1]*150+raw[j*4+2]*29)/256;
 const paper=paperBounds(gray,small.width,small.height);let x=0,y=0,w=iw,h=ih;
 if(paper){const pad=6;const l=Math.max(0,paper.x-pad),t=Math.max(0,paper.y-pad),r=Math.min(small.width,paper.x+paper.w+pad),b=Math.min(small.height,paper.y+paper.h+pad);x=Math.floor(l*iw/small.width);y=Math.floor(t*ih/small.height);w=Math.min(iw-x,Math.ceil((r-l)*iw/small.width));h=Math.min(ih-y,Math.ceil((b-t)*ih/small.height));}
 const c=document.createElement('canvas'),scale=Math.min(2.5,1900/Math.max(w,h));c.width=Math.max(1,Math.round(w*scale));c.height=Math.max(1,Math.round(h*scale));const ctx=c.getContext('2d',{willReadFrequently:true});ctx.fillStyle='#fff';ctx.fillRect(0,0,c.width,c.height);ctx.drawImage(img,x,y,w,h,0,0,c.width,c.height);
 const cropped=c.toDataURL('image/png');const pix=ctx.getImageData(0,0,c.width,c.height);localContrast(pix.data,c.width,c.height);ctx.putImageData(pix,0,0);const contrast=c.toDataURL('image/png');
 return {cropped,contrast};
}
function reconcileReads(reads){
 const out={amount:null,date:null,reference:null};for(const key of Object.keys(out)){const vals=[...new Set(reads.map(v=>v[key]).filter(v=>v!==null&&v!==undefined))];if(vals.length===1)out[key]=vals[0];}
 return out;
}

async function ocr(data,onStatus=()=>{}){
 if(!/^\/9j\/[A-Za-z0-9+/]+={0,2}$/.test(data)||data.length>800000)throw Error('تصویر نامعتبر است.');
 const root=new URL('et-ocr-v1/',location.href),uri='data:image/jpeg;base64,'+data;
 if(!g.Tesseract){await new Promise((resolve,reject)=>{const script=document.createElement('script');script.src=new URL('tesseract.min.js',root).href;script.onload=resolve;script.onerror=()=>reject(Error('موتور خواندن تصویر در دسترس نیست.'));document.head.append(script);});}
 let lang='eng';try{const r=await fetch(new URL('fas.traineddata.gz',root),{method:'HEAD'});if(r.ok&&(!r.headers.get('content-type')||!r.headers.get('content-type').includes('text/html')))lang='fas+eng';}catch{}
 let worker,timer,expired=false;try{
 const task=(async()=>{worker=await g.Tesseract.createWorker(lang,1,{workerPath:new URL('worker.min.js',root).href,corePath:new URL('tesseract-core-lstm.js',root).href,langPath:root.href.replace(/\/$/,''),workerBlobURL:false,logger:()=>{}});if(expired){await worker.terminate().catch(()=>{});throw Error("timeout");}const variants=await receiptVariants(uri), results=[];
 const tryRead=async(image,psm)=>{if(expired)throw Error('timeout');await worker.setParameters({tessedit_pageseg_mode:String(psm)});const r=await worker.recognize(image);const text=String(r.data.text||'');results.push({text,fields:parseReceipt(text)});};
 onStatus('در حال خواندن برش رسید…');await tryRead(variants.cropped,6);
 onStatus('در حال خواندن نسخه پرکنتراست…');await tryRead(variants.contrast,11);
 const fields=reconcileReads(results.map(x=>x.fields));
 if(Object.values(fields).some(v=>v===null)){onStatus('در حال بررسی تصویر اصلی…');await tryRead(uri,6);}
 return {text:results.map(x=>x.text).join('\n---\n'),fields:reconcileReads(results.map(x=>x.fields)),lang,preview:variants.contrast};})();
 const result=await Promise.race([task,new Promise((_,reject)=>timer=setTimeout(()=>{expired=true;reject(Error('خواندن تصویر زمان‌بر شد؛ دستی وارد کنید.'));},100000))]);onStatus(result.lang==='eng'?'خواندن ارقام انگلیسی؛ مدل فارسی نصب نیست.':'خواندن فارسی و انگلیسی انجام شد.');return result;
 }finally{clearTimeout(timer);if(worker)await worker.terminate().catch(()=>{});}
}
g.ETPaymentCore={digits,bank,ibanOK,amount,date,reference,parseReceipt,paperBounds,localContrast,reconcileReads,token,portalURL,qr,photo,ocr};
})(globalThis);
