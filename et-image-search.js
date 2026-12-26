/* EasyTechno catalog photo matching. All processing is local and on demand. */
(()=>{
"use strict";
const SIZE=32, allowed=/^data:image\/(png|jpeg|jpg|webp|gif);base64,/i;
const pause=()=>new Promise(r=>setTimeout(r,0));
const cache=new Map();
const clamp=(n,lo,hi)=>Math.max(lo,Math.min(hi,n));
function vector(bytes,w=SIZE,h=SIZE){
 const n=w*h, gray=new Float32Array(n),color=new Float32Array(64),cells=new Float32Array(16*3),edges=new Float32Array(16*4);
 let mean=0,variance=0;
 for(let i=0;i<n;i++){
  const r=bytes[i*4],g=bytes[i*4+1],b=bytes[i*4+2];
  gray[i]=(.299*r+.587*g+.114*b)/255;mean+=gray[i];
  const bin=(r>>6)*16+(g>>6)*4+(b>>6);color[bin]+=1/n;
  const x=i%w,y=Math.floor(i/w),c=(Math.min(3,Math.floor(y*4/h))*4+Math.min(3,Math.floor(x*4/w)))*3;
  cells[c]+=r/255/(n/16);cells[c+1]+=g/255/(n/16);cells[c+2]+=b/255/(n/16);
 }
 mean/=n;for(const z of gray)variance+=(z-mean)**2/n;
 const sd=Math.sqrt(variance);
 for(let y=1;y<h-1;y++)for(let x=1;x<w-1;x++){
  const i=y*w+x,dx=gray[i+1]-gray[i-1],dy=gray[i+w]-gray[i-w],strength=Math.hypot(dx,dy);
  const c=Math.min(3,Math.floor(y*4/h))*4+Math.min(3,Math.floor(x*4/w));
  let a=Math.atan2(dy,dx);if(a<0)a+=Math.PI;if(a>=Math.PI)a-=Math.PI;
  edges[c*4+Math.min(3,Math.floor(a*4/Math.PI))]+=strength;
 }
 // Gradient structure is invariant to overall brightness; color helps distinguish similar shapes.
 let total=0;for(const e of edges)total+=e;
 if(total>0)for(let i=0;i<edges.length;i++)edges[i]/=total;
 const low=new Float32Array(64);
 for(let y=0;y<8;y++)for(let x=0;x<8;x++){
  let sum=0;for(let yy=0;yy<4;yy++)for(let xx=0;xx<4;xx++)sum+=gray[(y*4+yy)*w+x*4+xx];
  low[y*8+x]=clamp((sum/16-mean)/Math.max(sd,.08),-3,3);
 }
 return {color,cells,edges,low};
}
const l1=(a,b)=>{let d=0;for(let i=0;i<a.length;i++)d+=Math.abs(a[i]-b[i]);return d;};
function distance(a,b){
 return .32*Math.min(1,l1(a.color,b.color)/2)+.18*Math.min(1,l1(a.cells,b.cells)/48)+.22*Math.min(1,l1(a.edges,b.edges)/2)+.28*Math.min(1,l1(a.low,b.low)/96);
}
function compare(a,b){
 let best=1;
 for(let i=0;i<a.length;i++)for(let j=0;j<b.length;j++)best=Math.min(best,distance(a[i],b[j])+((i||j)?0.012:0));
 return clamp(1-best,0,1);
}
function imageFrom(source){
 return new Promise((resolve,reject)=>{
  const im=new Image();let timer=setTimeout(()=>{im.onload=im.onerror=null;reject(Error('decode timeout'));},12000);
  im.onload=()=>{clearTimeout(timer);im.onload=im.onerror=null;resolve(im);};
  im.onerror=()=>{clearTimeout(timer);im.onload=im.onerror=null;reject(Error('decode failed'));};
  im.src=source;
 });
}
function signatures(im){
 const cw=im.naturalWidth||im.videoWidth||im.width,ch=im.naturalHeight||im.videoHeight||im.height;
 if(!(cw>0&&ch>0))throw Error('empty image');
 const canvas=document.createElement('canvas');canvas.width=canvas.height=SIZE;
 const ctx=canvas.getContext('2d',{willReadFrequently:true});if(!ctx)throw Error('canvas unavailable');
 const out=[];
 // Full frame plus central crop: comparison tolerates moderate framing changes.
 for(const factor of [1,.75]){
  let w=cw*factor,h=ch*factor,x=(cw-w)/2,y=(ch-h)/2;
  ctx.fillStyle='#fff';ctx.fillRect(0,0,SIZE,SIZE);
  ctx.drawImage(im,x,y,w,h,0,0,SIZE,SIZE);
  out.push(vector(ctx.getImageData(0,0,SIZE,SIZE).data));
 }
 return out;
}
const el=(tag,attrs={},text='')=>{
 const n=document.createElement(tag);for(const [k,v] of Object.entries(attrs)){if(k==='class')n.className=v;else n.setAttribute(k,String(v));}
 if(text)n.textContent=text;return n;
};
const $id=id=>document.getElementById(id);
const tr=s=>window.ETLanguage?.t(s)||s;
const style=el('style');style.textContent=`
#etImageSearchDialog{width:min(650px,calc(100vw - 22px));max-height:90dvh;overflow:auto;padding:16px;border:1px solid var(--ux-rim,var(--line,#ac936f));border-radius:18px;background:var(--ux-panel,var(--panel-strong,#fff7e2));color:var(--ux-text,var(--text,#29231b));box-shadow:0 12px 45px #0005;text-align:start}
#etImageSearchDialog::backdrop{background:rgba(20,15,12,.55)}
#etImageSearchDialog[open]{display:flex;flex-direction:column;gap:12px}
.et-img-head,.et-img-actions{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.et-img-head h3{margin:0;flex:1}
.et-img-actions>*{flex:1 1 125px}
.et-img-preview{display:block;width:100%;height:auto;max-height:190px;object-fit:contain;background:var(--ux-soft,#eee);border-radius:12px}
.et-img-preview[hidden],#etImageCameraBox[hidden],#etImageProgress[hidden],#etImageResults[hidden]{display:none!important}
#etImageProgress{width:100%;accent-color:var(--ux-accent,#b78c44)}
#etImageResults{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,240px),1fr));gap:8px}
.et-img-result{display:flex!important;align-items:center!important;gap:10px!important;padding:9px!important;min-width:0!important;white-space:normal!important;text-align:start!important;border:1px solid var(--ux-rim,var(--line,#cfbca1))!important;background:var(--ux-soft,var(--panel,#fff))!important;color:inherit!important;border-radius:12px!important;font:inherit!important;cursor:pointer}
.et-img-result img{display:block;flex:none;width:64px;height:64px;object-fit:contain;background:#fff;border-radius:8px}
.et-img-result>span{display:flex;flex-direction:column;gap:4px;min-width:0}
.et-img-product-name{font-weight:800;overflow-wrap:anywhere;line-height:1.45}
.et-img-result small{font-size:12px;line-height:1.5}
.et-img-caption{margin:0;font-size:12px;line-height:1.65;opacity:.85}
.et-img-search-inputs{display:flex;gap:8px;align-items:stretch}
.et-img-search-inputs>input{flex:1;min-width:0}
.et-img-global-trigger{flex:0 0 auto;min-width:46px;padding:8px!important;line-height:1.3}
.et-img-global-trigger span{display:inline}
@media(max-width:550px){.et-img-global-trigger span{display:none}.et-img-result img{width:55px;height:55px}#etImageSearchDialog[open]{padding:12px}}
`;document.head.append(style);
const dialog=el('dialog',{id:'etImageSearchDialog','aria-labelledby':'etImageSearchTitle'});
const head=el('div',{class:'et-img-head'});head.append(el('h3',{id:'etImageSearchTitle'},'جست‌وجوی کالا با عکس'));
const close=el('button',{type:'button',class:'btn-soft','aria-label':'بستن'},'×');head.append(close);
const intro=el('p',{class:'et-img-caption'},'فقط میان عکس‌های کالاهای ثبت‌شده جست‌وجو می‌شود؛ عکس شما ارسال یا ذخیره نمی‌شود.');
const controls=el('div',{class:'et-img-actions'});
const choose=el('button',{type:'button',class:'btn'},'انتخاب عکس');
const camera=el('button',{type:'button',class:'btn-soft'},'دوربین');
controls.append(choose,camera);
const upload=el('input',{type:'file',accept:'image/*',hidden:'',id:'etImageUpload'});
const capture=el('input',{type:'file',accept:'image/*',capture:'environment',hidden:'',id:'etImageCapture'});
upload.style.display=capture.style.display='none';
const camBox=el('div',{id:'etImageCameraBox',hidden:''});
const video=el('video',{class:'et-img-preview',autoplay:'',playsinline:'',muted:''});
video.muted=true;
const camControls=el('div',{class:'et-img-actions'}),snap=el('button',{type:'button',class:'btn'},'گرفتن عکس'),stop=el('button',{type:'button',class:'btn-soft'},'بستن دوربین');
camControls.append(snap,stop);camBox.append(video,camControls);
const preview=el('img',{class:'et-img-preview',alt:'تصویر',hidden:''});
const status=el('p',{role:'status','aria-live':'polite'},'یک عکس واضح از کالا انتخاب کنید.');
const progress=el('progress',{id:'etImageProgress',max:100,value:0,hidden:''});
const results=el('div',{id:'etImageResults',hidden:''});
const hint=el('p',{class:'et-img-caption',hidden:''},'نتایج تقریبی هستند؛ قبل از انتخاب، نام و تصویر را مقایسه کنید.');
dialog.append(head,intro,controls,upload,capture,camBox,preview,status,progress,results,hint);document.body.append(dialog);
let stream=null,token=0,previewURL=null;
function busy(isBusy){progress.hidden=!isBusy;dialog.setAttribute('aria-busy',String(isBusy));}
function statusText(s){status.textContent=s;}
function stopCamera(){if(stream)for(const track of stream.getTracks())track.stop();stream=null;video.srcObject=null;camBox.hidden=true;}
function clearPreview(){if(previewURL)URL.revokeObjectURL(previewURL);previewURL=null;preview.removeAttribute('src');preview.hidden=true;}
function reset(){token++;stopCamera();clearPreview();results.replaceChildren();results.hidden=true;hint.hidden=true;busy(false);statusText('یک عکس واضح از کالا انتخاب کنید.');}
function isOpen(){return dialog.open;}
function open(){
 if(dialog.open)return;
 reset();if(typeof dialog.showModal==='function')dialog.showModal();else dialog.setAttribute('open','');choose.focus();
}
function dismiss(){reset();if(typeof dialog.close==='function'&&dialog.open)dialog.close();else dialog.removeAttribute('open');}
close.addEventListener('click',dismiss);dialog.addEventListener('close',reset);
dialog.addEventListener('cancel',e=>{e.preventDefault();dismiss();});
dialog.addEventListener('click',e=>{if(e.target===dialog){const r=dialog.getBoundingClientRect();if(e.clientX<r.left||e.clientX>r.right||e.clientY<r.top||e.clientY>r.bottom)dismiss();}});
choose.addEventListener('click',()=>{token++;busy(false);stopCamera();upload.value='';upload.click();});
camera.addEventListener('click',async()=>{
 stopCamera();
 // Native capture is preferred on handsets; desktop gets a live camera if supported.
 if(matchMedia('(pointer:coarse)').matches){capture.value='';capture.click();return;}
 if(!navigator.mediaDevices?.getUserMedia){capture.value='';capture.click();return;}
 const id=++token;busy(false);
 try{
  const next=await navigator.mediaDevices.getUserMedia({video:{facingMode:{ideal:'environment'}},audio:false});
  if(!isOpen()||id!==token){for(const track of next.getTracks())track.stop();return;}
  stream=next;video.srcObject=stream;camBox.hidden=false;await video.play().catch(()=>{});
 }catch{if(isOpen()&&id===token)statusText('دوربین در دسترس نیست؛ از انتخاب عکس استفاده کنید.');}
});
stop.addEventListener('click',()=>{token++;stopCamera();});
function localProducts(){
 try{return Array.isArray(state.products)?state.products:[];}catch{return [];}
}
function openProduct(id){
 dismiss();
 if(typeof switchPage==='function')switchPage('productsPage');
 if(typeof etOpenInventoryDetails==='function')etOpenInventoryDetails(id);
}
function resultCard({p,score}){
 const button=el('button',{type:'button',class:'et-img-result'});
 const img=el('img',{src:p.imageData,alt:'',loading:'lazy',decoding:'async'});
 const desc=el('span'),name=el('strong',{class:'et-img-product-name',dir:'auto','data-et-user':''},String(p.name||'—'));
 const meta=el('small',{dir:'auto','data-et-user':''},String(p.code||'—'));
 const stock=el('small');stock.append(el('span',{},'موجودی:'),document.createTextNode(' '+Number(p.qty||0).toLocaleString('en-US')));
 let price=0;try{price=salePrice(p);}catch{}
 const cost=el('small');cost.append(el('span',{},'فروش:'),document.createTextNode(' '+Number(price||0).toLocaleString('en-US')+' '),el('span',{},'تومان'));
 const similarity=el('small');similarity.append(el('span',{},'شباهت تصویری'),document.createTextNode(' '+Math.round(score*100)+'%'));
 desc.append(name,meta,stock,cost,similarity);button.append(img,desc);
 button.addEventListener('click',()=>openProduct(p.id));return button;
}
async function searchImage(im,id,sourceURL){
 if(id!==token||!isOpen())return;
 statusText('در حال بررسی عکس...');results.replaceChildren();results.hidden=true;hint.hidden=true;progress.value=0;busy(true);
 let query;
 try{query=signatures(im);}catch{if(id===token){statusText('عکس انتخاب‌شده قابل خواندن نیست.');busy(false);}return;}
 if(sourceURL){preview.src=sourceURL;preview.hidden=false;}
 const all=localProducts().slice(),withPhotos=all.filter(p=>typeof p.imageData==='string'&&allowed.test(p.imageData));
 if(!withPhotos.length){busy(false);statusText('عکس کالاها ثبت نشده است.');return;}
 const liveIds=new Set(withPhotos.map(p=>String(p.id)));for(const k of cache.keys())if(!liveIds.has(k))cache.delete(k);
 const matches=[];let checked=0;
 for(let i=0;i<withPhotos.length;i+=3){
  if(id!==token||!isOpen())return;
  const batch=withPhotos.slice(i,i+3);
  const ranked=await Promise.all(batch.map(async p=>{
   try{
    const k=String(p.id);let entry=cache.get(k);
    if(!entry||entry.src!==p.imageData){entry={src:p.imageData,sig:signatures(await imageFrom(p.imageData))};if(id===token)cache.set(k,entry);}
    return {p,score:compare(query,entry.sig)};
   }catch{return null;}
  }));
  if(id!==token||!isOpen())return;
  for(const item of ranked)if(item)matches.push(item);
  checked+=batch.length;progress.value=100*checked/withPhotos.length;await pause();
 }
 if(id!==token||!isOpen())return;
 busy(false);matches.sort((a,b)=>b.score-a.score);
 statusText(matches.length&&matches[0].score>=.76?'نتایج مشابه':'هیچ نتیجه نزدیکی پیدا نشد. عکس واضح‌تری امتحان کنید.');
 // Even weaker matches are labelled approximate, so the operator may inspect them.
 for(const row of matches.slice(0,8))results.append(resultCard(row));
 results.hidden=!matches.length;hint.hidden=!matches.length;
}
async function fileSearch(file){
 if(!file)return;
 stopCamera();const id=++token;clearPreview();results.replaceChildren();results.hidden=true;hint.hidden=true;
 if(file.size>20*1024*1024){busy(false);statusText('تصویر بیشتر از ۲۰ مگابایت است.');return;}
 if(file.type&&!file.type.startsWith('image/')){busy(false);statusText('عکس انتخاب‌شده قابل خواندن نیست.');return;}
 const url=URL.createObjectURL(file);previewURL=url;busy(true);progress.value=0;statusText('در حال بررسی عکس...');
 try{const im=await imageFrom(url);if(id!==token)return;await searchImage(im,id,url);}
 catch{if(id===token){busy(false);statusText('عکس انتخاب‌شده قابل خواندن نیست.');clearPreview();}}
}
for(const input of [upload,capture])input.addEventListener('change',()=>fileSearch(input.files?.[0]));
snap.addEventListener('click',()=>{
 if(!video.videoWidth||!video.videoHeight)return;
 const canvas=document.createElement('canvas'),scale=Math.min(1,1280/Math.max(video.videoWidth,video.videoHeight));
 canvas.width=Math.max(1,Math.round(video.videoWidth*scale));canvas.height=Math.max(1,Math.round(video.videoHeight*scale));
 canvas.getContext('2d').drawImage(video,0,0,canvas.width,canvas.height);stopCamera();
 canvas.toBlob(blob=>{if(blob&&isOpen())fileSearch(blob);},'image/jpeg',.9);
});
function searchButton(global=false){
 const b=el('button',{type:'button',class:global?'btn-soft et-img-global-trigger':'btn-soft','aria-label':'جست‌وجوی تصویری',title:'جست‌وجوی تصویری'});
 b.append(document.createTextNode('📷 '),el('span',{},'جست‌وجوی تصویری'));b.addEventListener('click',open);return b;
}
document.querySelector('#productsPage .advanced-tools')?.append(searchButton());
const search=$id('globalSearch');
if(search){const row=el('div',{class:'et-img-search-inputs'});search.before(row);row.append(search,searchButton(true));}
window.ETImageSearch={open,vector,distance,compare,signatures};
window.addEventListener('pagehide',()=>{stopCamera();clearPreview();token++;});
})();
