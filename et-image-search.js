/* EasyTechno catalog photo matching, v2. Private, no network/model download. */
(()=>{
"use strict";
const SIZE=48, allowed=/^data:image\/(png|jpeg|jpg|webp|gif|bmp|avif);base64,/i;
const pause=()=>new Promise(r=>setTimeout(r,0));
const cache=new Map(), MAX_CACHE=320;
const clamp=(n,lo,hi)=>Math.max(lo,Math.min(hi,n));
const l1=(a,b)=>{let d=0;for(let i=0;i<a.length;i++)d+=Math.abs(a[i]-b[i]);return d;};
function surface(w,h){const canvas=document.createElement('canvas');canvas.width=w;canvas.height=h;const ctx=canvas.getContext('2d',{willReadFrequently:true});if(!ctx)throw Error('canvas unavailable');return {canvas,ctx};}
function pixels(im,w,h,rect,rotation=0){
 const {ctx}=surface(w,h);ctx.fillStyle='#fff';ctx.fillRect(0,0,w,h);ctx.translate(w/2,h/2);ctx.rotate(rotation*Math.PI/2);
 const dw=rotation%2?h:w,dh=rotation%2?w:h;
 ctx.drawImage(im,rect.x,rect.y,rect.w,rect.h,-dw/2,-dh/2,dw,dh);return ctx.getImageData(0,0,w,h).data;
}
function shapeSignature(gray,w,h){
 // Identify a darker interior silhouette against a light border, ignoring exposure.
 const border=[],all=Array.from(gray).sort((a,b)=>a-b);
 for(let y=0;y<h;y++)for(let x=0;x<w;x++)if(x<2||y<2||x>=w-2||y>=h-2)border.push(gray[y*w+x]);
 border.sort((a,b)=>a-b);const bg=border[Math.floor(border.length*.65)],dark=all[Math.floor(all.length*.15)],contrast=bg-dark;
 if(contrast<.14)return null;
 const threshold=bg-contrast*.43,mask=new Uint8Array(w*h),queue=new Int32Array(w*h),seen=new Uint8Array(w*h);let best=[];
 for(let i=0;i<gray.length;i++){
  if(seen[i]||gray[i]>=threshold)continue;let head=0,tail=1;queue[0]=i;seen[i]=1;
  while(head<tail){const k=queue[head++],x=k%w,y=(k/w)|0;for(let dy=-1;dy<=1;dy++)for(let dx=-1;dx<=1;dx++){
   if(!dx&&!dy||x+dx<0||x+dx>=w||y+dy<0||y+dy>=h)continue;
   const j=k+dy*w+dx;if(seen[j]||gray[j]>=threshold)continue;seen[j]=1;queue[tail++]=j;
  }}
  if(tail>best.length)best=Array.from(queue.subarray(0,tail));
 }
 if(best.length<w*h*.10||best.length>w*h*.83)return null;
 let x0=w,x1=0,y0=h,y1=0;for(const k of best){const x=k%w,y=(k/w)|0;mask[k]=1;x0=Math.min(x,x0);x1=Math.max(x,x1);y0=Math.min(y,y0);y1=Math.max(y,y1);}
 const bw=x1-x0+1,bh=y1-y0+1;if(bw<7||bh<7||((x0===0||x1===w-1)&&(y0===0||y1===h-1)))return null;
 const sz=24,normalized=new Float32Array(sz*sz),ink=new Float32Array(sz*sz);let fill=0;
 for(let y=0;y<sz;y++)for(let x=0;x<sz;x++){
  const srcX=Math.min(w-1,Math.floor(x0+(x+.5)*bw/sz)),srcY=Math.min(h-1,Math.floor(y0+(y+.5)*bh/sz)),j=srcY*w+srcX,k=y*sz+x;
  normalized[k]=mask[j];fill+=mask[j];ink[k]=mask[j]?clamp((bg-gray[j])/Math.max(.14,contrast),0,1.35):0;
 }
 return {mask:normalized,ink,aspect:bw/bh,fill:fill/(sz*sz)};
}
function shapeCompare(a,b){
 if(!a||!b)return null;
 const sz=24;let best=1;
 for(let dy=-1;dy<=1;dy++)for(let dx=-1;dx<=1;dx++){
  let inter=0,union=0,ink=0,seen=0;
  for(let y=0;y<sz;y++)for(let x=0;x<sz;x++){
   const k=y*sz+x,xx=x+dx,yy=y+dy,valid=xx>=0&&xx<sz&&yy>=0&&yy<sz,j=yy*sz+xx,aa=a.mask[k],bb=valid?b.mask[j]:0;
   inter+=aa*bb;union+=Math.max(aa,bb);if(aa&&bb){ink+=Math.abs(a.ink[k]-b.ink[j]);seen++;}
  }
  const iou=inter/Math.max(1,union),interior=ink/Math.max(1,seen);best=Math.min(best,.75*(1-iou)+.25*Math.min(1,interior));
 }
 return clamp(1-best,0,1);
}
function vector(bytes,w=SIZE,h=SIZE){
 const n=w*h,gray=new Float32Array(n),color=new Float32Array(40),cells=new Float32Array(16*3),edges=new Float32Array(16*8),low=new Float32Array(64);let mean=0,variance=0,energy=0;
 for(let i=0;i<n;i++){
  const r=bytes[i*4]/255,g=bytes[i*4+1]/255,b=bytes[i*4+2]/255,max=Math.max(r,g,b),min=Math.min(r,g,b),delta=max-min,s=max?delta/max:0;
  gray[i]=.299*r+.587*g+.114*b;mean+=gray[i];
  // Hue is much more stable than coarse RGB under changes in illumination.
  if(s<.17||delta<.045){const q=clamp(gray[i]*7,0,7);color[Math.floor(q)]+=(1-q%1)/n;color[Math.min(7,Math.floor(q)+1)]+=(q%1)/n;}
  else{let hue=max===r?(g-b)/delta:max===g?2+(b-r)/delta:4+(r-g)/delta;hue=(hue+6)%6*16/6;const k=Math.floor(hue),sat=s>.55?16:0; color[8+sat+k]+=(1-hue%1)/n;color[8+sat+(k+1)%16]+=(hue%1)/n;}
  const x=i%w,y=Math.floor(i/w),c=(Math.min(3,Math.floor(y*4/h))*4+Math.min(3,Math.floor(x*4/w)))*3;
  cells[c]+=gray[i]/(n/16);cells[c+1]+=(r-g)/(n/16);cells[c+2]+=(b-g)/(n/16);
 }
 mean/=n;for(const z of gray)variance+=(z-mean)**2/n;const sd=Math.sqrt(variance);
 for(let y=1;y<h-1;y++)for(let x=1;x<w-1;x++){
  const i=y*w+x,dx=gray[i+1]-gray[i-1],dy=gray[i+w]-gray[i-w],strength=Math.hypot(dx,dy);energy+=strength;
  const c=Math.min(3,Math.floor(y*4/h))*4+Math.min(3,Math.floor(x*4/w));let a=(Math.atan2(dy,dx)+Math.PI)%Math.PI*8/Math.PI,k=Math.floor(a);edges[c*8+k]+=strength*(1-a%1);edges[c*8+(k+1)%8]+=strength*(a%1);
 }
 let total=0;for(const e of edges)total+=e;if(total>0)for(let i=0;i<edges.length;i++)edges[i]/=total;
 for(let y=0;y<8;y++)for(let x=0;x<8;x++){
  let sum=0,count=0;for(let yy=Math.floor(y*h/8);yy<Math.floor((y+1)*h/8);yy++)for(let xx=Math.floor(x*w/8);xx<Math.floor((x+1)*w/8);xx++){sum+=gray[yy*w+xx];count++;}
  low[y*8+x]=clamp((sum/Math.max(1,count)-mean)/Math.max(sd,.075),-2.5,2.5);
 }
 return {color,cells,edges,low,energy:energy/n,sd,shape:shapeSignature(gray,w,h)};
}
function distance(a,b){
 let cell=0;for(let i=0;i<a.cells.length;i+=3)cell+=.35*Math.abs(a.cells[i]-b.cells[i])+.65*(Math.abs(a.cells[i+1]-b.cells[i+1])+Math.abs(a.cells[i+2]-b.cells[i+2]));
 const structure=clamp(l1(a.low,b.low)/90,0,1),gradient=l1(a.edges,b.edges)/2,chromatic=l1(a.color,b.color)/2;
 return .27*structure+.33*gradient+.28*chromatic+.12*clamp(cell/16,0,1);
}
function imageFrom(source){return new Promise((resolve,reject)=>{const im=new Image();let timer=setTimeout(()=>{im.onload=im.onerror=null;im.src='';reject(Error('decode timeout'));},10000);im.onload=()=>{clearTimeout(timer);im.onload=im.onerror=null;resolve(im);};im.onerror=()=>{clearTimeout(timer);im.onload=im.onerror=null;reject(Error('decode failed'));};im.src=source;});}
function foreground(im,w,h){
 // Only trim a background if the four corners are similar. Never segment a cluttered image blindly.
 const s=64,full={x:0,y:0,w,h},data=pixels(im,s,s,full),corners=[];
 for(const [x,y] of [[1,1],[s-4,1],[1,s-4],[s-4,s-4]]){const c=[0,0,0];for(let j=y;j<y+3;j++)for(let i=x;i<x+3;i++)for(let k=0;k<3;k++)c[k]+=data[(j*s+i)*4+k]/9;corners.push(c);}
 const bg=corners[0].map((_,k)=>corners.reduce((sum,c)=>sum+c[k],0)/4);
 const diff=(a,b)=>Math.max(...a.map((v,k)=>Math.abs(v-b[k])));
 if(corners.some(c=>diff(c,bg)>34))return null;
 const rows=new Uint16Array(s),cols=new Uint16Array(s);let count=0;
 for(let y=0;y<s;y++)for(let x=0;x<s;x++){const i=(y*s+x)*4;if(Math.max(Math.abs(data[i]-bg[0]),Math.abs(data[i+1]-bg[1]),Math.abs(data[i+2]-bg[2]))>38){rows[y]++;cols[x]++;count++;}}
 if(count<s*s*.025||count>s*s*.9)return null;
 let x0=0,x1=s-1,y0=0,y1=s-1;while(x0<x1&&cols[x0]<2)x0++;while(x1>x0&&cols[x1]<2)x1--;while(y0<y1&&rows[y0]<2)y0++;while(y1>y0&&rows[y1]<2)y1--;
 x0=Math.max(0,x0-2);x1=Math.min(s-1,x1+2);y0=Math.max(0,y0-2);y1=Math.min(s-1,y1+2);
 if((x1-x0+1)*(y1-y0+1)>s*s*.94||x1-x0<9||y1-y0<9)return null;
 return {x:x0*w/s,y:y0*h/s,w:(x1-x0+1)*w/s,h:(y1-y0+1)*h/s};
}
// Rotation-normalized binary patch descriptors. The deterministic pattern is local to the app.
let rng=0x5fa17d2b;function random(){rng=(Math.imul(rng,1664525)+1013904223)|0;return (rng>>>0)/4294967296;}
function point(){let x,y;do{x=(random()*2-1)*11;y=(random()*2-1)*11;}while(x*x+y*y>121);return [x,y];}
const pattern=Array.from({length:128},()=>[...point(),...point()]);
function features(im,w,h){
 const out=[],full={x:0,y:0,w,h};
 for(const max of [192,128,88]){
  const scale=Math.min(1,max/Math.max(w,h)),ww=Math.max(1,Math.round(w*scale)),hh=Math.max(1,Math.round(h*scale));if(Math.min(ww,hh)<32)continue;
  const bytes=pixels(im,ww,hh,full),g=new Float32Array(ww*hh),blur=new Float32Array(ww*hh),scores=new Float32Array(ww*hh);
  for(let i=0;i<g.length;i++)g[i]=.299*bytes[i*4]+.587*bytes[i*4+1]+.114*bytes[i*4+2];
  for(let y=1;y<hh-1;y++)for(let x=1;x<ww-1;x++){const i=y*ww+x;blur[i]=(4*g[i]+2*(g[i-1]+g[i+1]+g[i-ww]+g[i+ww])+g[i-ww-1]+g[i-ww+1]+g[i+ww-1]+g[i+ww+1])/16;}
  for(let y=15;y<hh-15;y++)for(let x=15;x<ww-15;x++){
   let xx=0,yy=0,xy=0;for(let j=-2;j<=2;j++)for(let k=-2;k<=2;k++){const i=(y+j)*ww+x+k,dx=blur[i+1]-blur[i-1],dy=blur[i+ww]-blur[i-ww];xx+=dx*dx;yy+=dy*dy;xy+=dx*dy;}
   const trace=xx+yy;scores[y*ww+x]=(trace-Math.sqrt(Math.max(0,(xx-yy)**2+4*xy*xy)))/2;
  }
  const candidates=[];for(let y=15;y<hh-15;y++)for(let x=15;x<ww-15;x++){const i=y*ww+x,v=scores[i];if(v<90||v<scores[i-1]||v<scores[i+1]||v<scores[i-ww]||v<scores[i+ww])continue;candidates.push({x,y,v});}
  candidates.sort((a,b)=>b.v-a.v);const taken=[];
  const sample=(x,y)=>{const ix=Math.floor(x),iy=Math.floor(y),fx=x-ix,fy=y-iy,i=iy*ww+ix;return (1-fy)*((1-fx)*blur[i]+fx*blur[i+1])+fy*((1-fx)*blur[i+ww]+fx*blur[i+ww+1]);};
  for(const p of candidates){if(taken.length>=58)break;const {x,y}=p;if(taken.some(q=>(q.x-x)**2+(q.y-y)**2<45))continue;taken.push(p);
   let mx=0,my=0;for(let j=-8;j<=8;j++)for(let k=-8;k<=8;k++)if(j*j+k*k<=64){const value=blur[(y+j)*ww+x+k];mx+=k*value;my+=j*value;}
   const angle=Math.atan2(my,mx),c=Math.cos(angle),s=Math.sin(angle),bits=new Uint32Array(4);
   for(let b=0;b<pattern.length;b++){const [x1,y1,x2,y2]=pattern[b];if(sample(x+x1*c-y1*s,y+x1*s+y1*c)>sample(x+x2*c-y2*s,y+x2*s+y2*c))bits[b>>>5]|=1<<(b&31);}
   out.push({x:x/scale/Math.max(w,h),y:y/scale/Math.max(w,h),bits});
  }
 }
 return out;
}
function pop(x){x=x-((x>>>1)&0x55555555);x=(x&0x33333333)+((x>>>2)&0x33333333);return Math.imul((x+(x>>>4))&0x0f0f0f0f,0x01010101)>>>24;}
function hamming(a,b){return pop(a[0]^b[0])+pop(a[1]^b[1])+pop(a[2]^b[2])+pop(a[3]^b[3]);}
function localEvidence(a,b){
 if(a.length<4||b.length<4)return {inliers:0,strength:0};
 const matches=[],reverse=new Int16Array(b.length).fill(-1),revDist=new Uint8Array(b.length).fill(255);
 for(let i=0;i<a.length;i++){let best=129,second=129,idx=-1;for(let j=0;j<b.length;j++){let d=hamming(a[i].bits,b[j].bits);if(d<revDist[j]){revDist[j]=d;reverse[j]=i;}if(d<best){second=best;best=d;idx=j;}else if(d<second)second=d;}
  if(best<=39&&best<second*.82)matches.push({i,j:idx,d:best});
 }
 const pairs=[];for(const m of matches.filter(m=>reverse[m.j]===m.i).sort((a,b)=>a.d-b.d)){const q={a:a[m.i],b:b[m.j]};if(pairs.some(p=>Math.hypot(p.a.x-q.a.x,p.a.y-q.a.y)<.022||Math.hypot(p.b.x-q.b.x,p.b.y-q.b.y)<.022))continue;pairs.push(q);if(pairs.length===38)break;}
 let best=0;for(let i=0;i<pairs.length;i++)for(let j=i+1;j<pairs.length;j++){
  const p=pairs[i],q=pairs[j],ax=q.a.x-p.a.x,ay=q.a.y-p.a.y,bx=q.b.x-p.b.x,by=q.b.y-p.b.y,den=ax*ax+ay*ay;if(den<.002)continue;
  const u=(ax*bx+ay*by)/den,v=(ax*by-ay*bx)/den,scale=Math.hypot(u,v);if(scale<.2||scale>5)continue;
  const tx=p.b.x-u*p.a.x+v*p.a.y,ty=p.b.y-v*p.a.x-u*p.a.y;let support=0;
  for(const r of pairs)if(Math.hypot(r.b.x-(u*r.a.x-v*r.a.y+tx),r.b.y-(v*r.a.x+u*r.a.y+ty))<.035) support++;
  if(support>best)best=support;
 }
 return {inliers:best,strength:best>=4?clamp((best-2)/12,0,1):0};
}
function objectRegions(im,w,h){
 // Connected regions at several luminance levels find the printed object INSIDE a pack.
 // Ignore the outer photograph/background and keep both light and dark objects.
 const factor=180/Math.max(w,h),ww=Math.max(2,Math.round(w*factor)),hh=Math.max(2,Math.round(h*factor)),n=ww*hh;
 const bytes=pixels(im,ww,hh,{x:0,y:0,w,h}),lum=new Uint8Array(n),found=[];
 for(let i=0;i<n;i++)lum[i]=.299*bytes[4*i]+.587*bytes[4*i+1]+.114*bytes[4*i+2];
 const queue=new Int32Array(n);
 for(const [threshold,dark] of [[45,true],[72,true],[98,true],[122,true],[150,true],[178,true],[188,false],[215,false],[235,false]]){
  const seen=new Uint8Array(n);
  for(let i=0;i<n;i++){
   if(seen[i]||(dark?lum[i]>threshold:lum[i]<threshold))continue;
   seen[i]=1;let head=0,tail=1;queue[0]=i;let x0=ww,x1=0,y0=hh,y1=0;
   while(head<tail){
    const j=queue[head++],x=j%ww,y=(j/ww)|0;x0=Math.min(x,x0);x1=Math.max(x,x1);y0=Math.min(y,y0);y1=Math.max(y,y1);
    for(let dy=-1;dy<=1;dy++)for(let dx=-1;dx<=1;dx++){
     if(!dx&&!dy||x+dx<0||x+dx>=ww||y+dy<0||y+dy>=hh)continue;
     const k=j+dy*ww+dx;if(seen[k]||(dark?lum[k]>threshold:lum[k]<threshold))continue;seen[k]=1;queue[tail++]=k;
    }
   }
   const rw=x1-x0+1,rh=y1-y0+1,area=rw*rh/n,fill=tail/(rw*rh);
   if(x0<2||y0<2||x1>=ww-2||y1>=hh-2||area<.018||area>.80||rw<10||rh<10||fill<.20||rw/rh<.18||rw/rh>5.5)continue;
   const r={x:x0*w/ww,y:y0*h/hh,w:rw*w/ww,h:rh*h/hh,area,fill,dark};
   found.push(r);
  }
 }
 const iou=(a,b)=>{const i=Math.max(0,Math.min(a.x+a.w,b.x+b.w)-Math.max(a.x,b.x))*Math.max(0,Math.min(a.y+a.h,b.y+b.h)-Math.max(a.y,b.y));return i/(a.w*a.h+b.w*b.h-i);};
 // Prefer substantial, well-filled interior regions (not individual text glyphs).
 found.sort((a,b)=>(b.fill*Math.min(.25,b.area))-(a.fill*Math.min(.25,a.area)));
 const unique=[];for(const r of found){if(unique.some(q=>iou(r,q)>.75))continue;unique.push(r);if(unique.length>=9)break;}
 const out=[];
 for(const r of unique)for(const margin of [.07,.22]){
  const x=Math.max(0,r.x-r.w*margin),y=Math.max(0,r.y-r.h*margin),right=Math.min(w,r.x+r.w*(1+margin)),bottom=Math.min(h,r.y+r.h*(1+margin));
  out.push({x,y,w:right-x,h:bottom-y,object:true});
 }
 return out;
}
function signatures(im,query=false){
 const w=im.naturalWidth||im.videoWidth||im.width,h=im.naturalHeight||im.videoHeight||im.height;if(!(w>0&&h>0))throw Error('empty image');
 const rects=[{x:0,y:0,w,h}];const fg=foreground(im,w,h);if(fg)rects.push(fg);
 for(const factor of query?[.83,.65]:[.83])rects.push({x:w*(1-factor)/2,y:h*(1-factor)/2,w:w*factor,h:h*factor});
 if(query)rects.push(...objectRegions(im,w,h));
 const global=[];for(let i=0;i<rects.length;i++)for(const r of query?[0,1,2,3]:[0]){const rect=rects[i];global.push({v:vector(pixels(im,SIZE,SIZE,rect,r)),crop:i,object:!!rect.object,rect,rot:r,aspect:(r%2?rect.h/rect.w:rect.w/rect.h)});}
 return {global,local:features(im,w,h)};
}
function compare(a,b){
 let best=1,exact=1,bestPair=null,shapeEvidence=0;
 for(const x of a.global)for(const y of b.global){const d=distance(x.v,y.v);if(!x.crop&&!y.crop&&!x.rot)exact=Math.min(exact,d);const shape=Math.min(.09,.035*Math.abs(Math.log(x.aspect/y.aspect)));const silhouette=shapeCompare(x.v.shape,y.v.shape);let adjusted=d+shape+((x.crop||y.crop)? .015:0);
  if(silhouette!==null){
   const aspectDelta=Math.abs(Math.log(x.v.shape.aspect/y.v.shape.aspect*x.aspect/y.aspect));
   const silPenalty=Math.min(.18,.12*aspectDelta);
   // Geometry is supportive evidence, not proof: dark rectangular shapes are common.
   const combined=.40*d+.60*(1-silhouette)+shape+silPenalty+(x.object?.028:.018);
   if(combined<adjusted&&silhouette>.68){adjusted=combined;}
  }
  if(adjusted<best){best=adjusted;shapeEvidence=silhouette||0;bestPair={q:x.rect,catalog:y.rect,object:x.object,rot:x.rot};}}
 const visual=clamp(1-best,0,1),local=localEvidence(a.local,b.local),score=clamp(.84*visual+.16*local.strength,0,1);
 // Strong geometry or near-identical full-frame pixels; everything else stays an approximate visual candidate.
 const identical=exact<.014&&a.global[0].v.sd>.055&&b.global[0].v.sd>.055;
 return {score:identical?1:score,visual,inliers:local.inliers,strong:identical||(local.inliers>=7&&visual>=.50),identical,bestPair,shapeEvidence};
}
const brandAliases={
 baseus:['baseus','باسئوس','باسوس','بیسوس','باسئوز','باسئوس'],anker:['anker','انکر','انکار','آنکر'],ugreen:['ugreen','یوگرین','یوگرین'],samsung:['samsung','سامسونگ'],xiaomi:['xiaomi','شیائومی','شیاومی'],apple:['apple','اپل'],huawei:['huawei','هواوی','هوآوی'],lenovo:['lenovo','لنوو'],logitech:['logitech','لاجیتک','لوجیتک'],asus:['asus','ایسوس','اسوس'],tplink:['tplink','تیپی لینک','تی پی لینک','تی پیلینک'],dlink:['dlink','دی لینک','دیلینک'],netrouter:['netrouter','نت روتر','نترودر'],netorbit:['netorbit','نتربیت','نت اوربیت','نتوربیت'],hoco:['hoco','هوکو'],haylou:['haylou','هایلو'],jbl:['jbl','جی بی ال','جیبیال'],sony:['sony','سونی'],remax:['remax','ریمکس'],ravpower:['ravpower','راوپاور'],sandisk:['sandisk','سن دیسک'],kingston:['kingston','کینگستون'],transcend:['transcend','ترنسند'],energizer:['energizer','انرجایزر'],yesido:['yesido','یسیدو'],joyroom:['joyroom','جوی روم','جویروم']
};
const normText=s=>String(s||'').normalize('NFKC').toLowerCase().replace(/[يى]/g,'ی').replace(/ك/g,'ک').replace(/[\u064b-\u065f\u0670]/g,'').replace(/[۰-۹]/g,c=>String('۰۱۲۳۴۵۶۷۸۹'.indexOf(c))).replace(/[٠-٩]/g,c=>String('٠١٢٣٤٥٦٧٨٩'.indexOf(c))).replace(/[^a-z0-9\u0600-\u06ff]+/g,' ').replace(/\s+/g,' ').trim();
const compactText=s=>normText(s).replace(/\s/g,'');
const generic=new Set(['charger','fast','charging','power','adapter','usb','type','port','wall','made','series','model','version','pro','max','new','input','output','product','ケーブル','cable','china','wireless','mobile','for','the','with','gan','original','quality','technology','digital','official','number','design','shop','charge','شارژر','دیواری','مدل','کابل','محصول','کالا','اصلی','سریع','تعداد','فروش']);
function brandsIn(s){
 const spaced=' '+normText(s)+' ',flat=compactText(s),out=[];
 for(const [key,aliases] of Object.entries(brandAliases))if(aliases.some(a=>{const x=normText(a);return x&&((/^[a-z0-9]+$/.test(x)&&spaced.includes(' '+x+' '))||(!/^[a-z0-9]+$/.test(x)&&flat.includes(compactText(x)))||(x.includes(' ')&&spaced.includes(' '+x+' ')));}))out.push(key);
 return out;
}
function textEvidence(p,text){
 const q=normText(text);if(!q)return {score:0,exact:false,brand:false,model:false};
 const labels=[p.name,p.code,p.desc,p.description,p.category,p.barcode,p.ean,p.upc,p.model,p.sku].filter(Boolean).join(' '),hay=normText(labels),flat=compactText(hay);
 const direct=[p.code,p.barcode,p.ean,p.upc,p.sku,p.model].filter(v=>v!=null).map(compactText).filter(v=>v.length>=3);
 const qTokens=q.split(' '),joined=compactText(q),explicit=direct.some(v=>qTokens.some(t=>compactText(t)===v)||(joined===v));
 if(explicit)return {score:1,exact:true,brand:false,model:true};
 const qb=brandsIn(q),pb=brandsIn(labels),brand=qb.some(v=>pb.includes(v));
 const useful=qTokens.filter(t=>t.length>=3&&!generic.has(t)),distinct=[...new Set(useful)];
 let evidence=0,model=false;
 for(const t of distinct){
  const mixed=/[a-z]/.test(t)&&/\d/.test(t)&&t.length>=5;
  const longNum=/^\d{7,}$/.test(t);
  const knownBrand=qb.includes(t);
  if(knownBrand)continue;
  const found=hay.split(' ').includes(t)||(mixed&&flat.includes(t))||(longNum&&flat.includes(t));
  if(found){if(mixed||longNum){evidence+=.47;model=true;}else if(/^[a-z]+$/.test(t)&&t.length>=4||/[\u0600-\u06ff]/.test(t)&&t.length>=3)evidence+=.16;else if(/^\d{2,3}w$/.test(t))evidence+=.15;}
 }
 // model numbers split by OCR punctuation may need joining adjacent tokens.
 for(let i=0;i<qTokens.length-1;i++){const t=qTokens[i]+qTokens[i+1];if(t.length>=7&&/[a-z]/.test(t)&&/\d/.test(t)&&flat.includes(t)){model=true;evidence=Math.max(evidence,.49);}}
 const score=clamp((brand?.44:0)+evidence,0,.96);
 return {score,exact:false,brand,model};
}
const el=(tag,attrs={},text='')=>{
 const n=document.createElement(tag);for(const [k,v] of Object.entries(attrs)){if(k==='class')n.className=v;else n.setAttribute(k,String(v));}
 if(text)n.textContent=text;return n;
};
async function scanBarcodes(im){
 if(typeof window.BarcodeDetector!=='function')return [];
 try{const detector=new window.BarcodeDetector();const codes=await detector.detect(im);return [...new Set(codes.map(x=>String(x.rawValue||'').trim()).filter(Boolean))].slice(0,5);}catch{return [];}
}
const ocrRoot=new URL('et-ocr-v1/',location.href);
let ocrScript=null,ocrWorker=null;
function loadOCR(){
 if(window.Tesseract?.createWorker)return Promise.resolve();
 if(!ocrScript)ocrScript=new Promise((resolve,reject)=>{
  const script=el('script',{src:new URL('tesseract.min.js',ocrRoot).href,async:''});
  const timer=setTimeout(()=>{script.remove();ocrScript=null;reject(Error('OCR library timeout'));},25000);
  script.onload=()=>{clearTimeout(timer);if(window.Tesseract?.createWorker)resolve();else{ocrScript=null;reject(Error('OCR unavailable'));}};
  script.onerror=()=>{clearTimeout(timer);script.remove();ocrScript=null;reject(Error('OCR library unavailable'));};
  document.head.append(script);
 });
 return ocrScript;
}
function stopOCR(){const previous=ocrWorker;ocrWorker=null;if(previous)previous.terminate().catch(()=>{});}
function withTimeout(promise,ms){
 return new Promise((resolve,reject)=>{const timer=setTimeout(()=>reject(Error('timeout')),ms);promise.then(v=>{clearTimeout(timer);resolve(v);},e=>{clearTimeout(timer);reject(e);});});
}
async function readPackageText(im,id){
 await loadOCR();if(id!==token||!isOpen())return '';
 let expired=false;
 const workerPromise=window.Tesseract.createWorker('eng',1,{
   workerPath:new URL('worker.min.js',ocrRoot).href,corePath:new URL('tesseract-core-lstm.js',ocrRoot).href,langPath:ocrRoot.href.replace(/\/$/,''),
   workerBlobURL:false,gzip:true,cacheMethod:'none',errorHandler:()=>{}
 });
 workerPromise.then(w=>{if(expired||id!==token||!isOpen())w.terminate().catch(()=>{});}).catch(()=>{});
 let worker;
 try{
  worker=await withTimeout(workerPromise,45000);if(id!==token||!isOpen()){await worker.terminate();return '';}
  ocrWorker=worker;await worker.setParameters({tessedit_pageseg_mode:11});
  const w=im.naturalWidth||im.width,h=im.naturalHeight||im.height,scale=Math.min(2.5,1600/Math.max(w,h)),{canvas,ctx}=surface(Math.max(1,Math.round(w*scale)),Math.max(1,Math.round(h*scale)));
  ctx.fillStyle='#fff';ctx.fillRect(0,0,canvas.width,canvas.height);ctx.drawImage(im,0,0,canvas.width,canvas.height);
  const result=await withTimeout(worker.recognize(canvas),35000);
  return String(result.data?.text||'').replace(/\s+/g,' ').trim().slice(0,500);
 }finally{expired=true;if(worker){if(ocrWorker===worker)ocrWorker=null;await worker.terminate().catch(()=>{});}}
}
const $id=id=>document.getElementById(id);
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
#etImageSearchDialog [hidden]{display:none!important}
.et-img-count{font-size:12px;opacity:.85;margin:0}
.et-img-textbox{min-width:0;width:100%;box-sizing:border-box;padding:10px 12px;border:1px solid var(--ux-rim,var(--line,#cfbca1));border-radius:11px;color:inherit;background:var(--ux-panel,var(--panel,#fff));font:inherit}
.et-img-text-tools{display:grid;grid-template-columns:1fr auto;gap:7px;align-items:center}
#etImageOCRStatus{margin:0;line-height:1.55}
#etImageOCRBtn{width:100%;}
#etImageSearchDialog p[role=status]{margin:4px 0;}
#etImageSearchDialog .et-img-preview{max-height:160px}
.et-img-status-strong{font-weight:750;color:var(--ux-text,var(--text,#29231b))}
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
const intro=el('p',{class:'et-img-caption'},'از خود کالا یا جعبه آن عکس بگیرید. برای تشخیص مدل دقیق، از نوشته یا بارکد نیز استفاده کنید. عکس شما ارسال یا ذخیره نمی‌شود.');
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
const ocrButton=el('button',{type:'button',id:'etImageOCRBtn',class:'btn-soft',hidden:''},'خواندن نوشته و بارکد عکس');
const ocrStatus=el('p',{id:'etImageOCRStatus',class:'et-img-caption',role:'status',hidden:''});
const textTools=el('div',{class:'et-img-text-tools'});
const textInput=el('input',{id:'etImageTextInput',class:'et-img-textbox',type:'text',placeholder:'برند، مدل یا بارکد',autocomplete:'off',maxlength:500,dir:'auto','aria-label':'برند، مدل یا بارکد'});
const applyText=el('button',{type:'button',id:'etImageApplyText',class:'btn-soft'},'تطبیق');
textTools.append(textInput,applyText);
const status=el('p',{role:'status','aria-live':'polite'},'یک عکس واضح از کالا انتخاب کنید.');
const progress=el('progress',{id:'etImageProgress',max:100,value:0,hidden:''});
const results=el('div',{id:'etImageResults',hidden:''});
const counts=el('p',{class:'et-img-count',hidden:''});
const hint=el('p',{class:'et-img-caption',hidden:''},'نتایج تقریبی هستند؛ قبل از انتخاب، نام و تصویر را مقایسه کنید.');
const more=el('button',{type:'button',class:'btn-soft',hidden:''},'نمایش شباهت‌های ضعیف‌تر');
let extraRows=[];
more.addEventListener('click',()=>{for(const row of extraRows)results.append(resultCard(row));results.hidden=!results.children.length;hint.hidden=results.hidden;more.hidden=true;extraRows=[];});
dialog.append(head,intro,controls,upload,capture,camBox,preview,ocrButton,textTools,ocrStatus,status,progress,results,more,hint,counts);document.body.append(dialog);
let stream=null,token=0,previewURL=null,activeImage=null,visualRows=[],scanned=false,searching=false,reading=false;
function refreshControls(){ocrButton.hidden=!activeImage;ocrButton.disabled=searching||reading;applyText.disabled=searching||reading;}
function busy(isBusy){searching=isBusy;progress.hidden=!isBusy;dialog.setAttribute('aria-busy',String(isBusy||reading));refreshControls();}
function ocrMessage(message){ocrStatus.textContent=message;ocrStatus.hidden=!message;}
function statusText(s){status.textContent=s;}
function stopCamera(){if(stream)for(const track of stream.getTracks())track.stop();stream=null;video.srcObject=null;camBox.hidden=true;}
function clearPreview(){stopOCR();reading=false;activeImage=null;visualRows=[];scanned=false;textInput.value='';ocrMessage('');if(previewURL)URL.revokeObjectURL(previewURL);previewURL=null;preview.removeAttribute('src');preview.hidden=true;refreshControls();}
function clearResults(){results.replaceChildren();results.hidden=true;hint.hidden=true;more.hidden=true;counts.hidden=true;extraRows=[];}
function reset(){token++;stopCamera();clearPreview();clearResults();busy(false);statusText('یک عکس واضح از کالا انتخاب کنید.');}
function isOpen(){return dialog.open;}
function open(){
 if(dialog.open)return;
 reset();if(typeof dialog.showModal==='function')dialog.showModal();else dialog.setAttribute('open','');choose.focus();
}
function dismiss(){reset();if(typeof dialog.close==='function'&&dialog.open)dialog.close();else dialog.removeAttribute('open');}
close.addEventListener('click',dismiss);dialog.addEventListener('close',reset);
dialog.addEventListener('cancel',e=>{e.preventDefault();dismiss();});
dialog.addEventListener('click',e=>{if(e.target===dialog){const r=dialog.getBoundingClientRect();if(e.clientX<r.left||e.clientX>r.right||e.clientY<r.top||e.clientY>r.bottom)dismiss();}});
choose.addEventListener('click',()=>{stopCamera();upload.value='';upload.click();});
camera.addEventListener('click',async()=>{
 stopCamera();
 // Native capture is preferred on handsets; desktop gets a live camera if supported.
 if(matchMedia('(pointer:coarse)').matches){capture.value='';capture.click();return;}
 if(!navigator.mediaDevices?.getUserMedia){capture.value='';capture.click();return;}
 const id=++token;stopOCR();reading=false;busy(false);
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
function resultCard({p,match,textMatch}){
 const button=el('button',{type:'button',class:'et-img-result'});
 const img=typeof p.imageData==='string'&&allowed.test(p.imageData)?el('img',{src:p.imageData,alt:'',loading:'lazy',decoding:'async'}):el('span',{},'📦');
 const desc=el('span'),name=el('strong',{class:'et-img-product-name',dir:'auto','data-et-user':''},String(p.name||'—'));
 const meta=el('small',{dir:'auto','data-et-user':''},String(p.code||'—'));
 const stock=el('small');stock.append(el('span',{},'موجودی:'),document.createTextNode(' '+Number(p.qty||0).toLocaleString('en-US')));
 let price=0;try{price=salePrice(p);}catch{}
 const cost=el('small');cost.append(el('span',{},'فروش:'),document.createTextNode(' '+Number(price||0).toLocaleString('en-US')+' '),el('span',{},'تومان'));
 const similarity=el('small',{class:match.strong||textMatch?.exact?'et-img-status-strong':''},
 textMatch?.exact?'کد یا بارکد منطبق':textMatch?.model?'مدل یا مشخصات مشابه':textMatch?.brand?'برند منطبق — مدل را بررسی کنید':textMatch?.score>0?'نوشته مشابه':match.identical?'تصویر تقریباً یکسان':match.strong?'تطبیق تصویری قوی':match.visual>=.66&&match.bestPair?.object?'ظاهر کالا در بخشی از عکس مشابه است':match.visual>=.62?'ظاهر مشابه — بررسی کنید':'شباهت ضعیف — بررسی کنید');
 desc.append(name,meta,stock,cost,similarity);button.append(img,desc);
 button.addEventListener('click',()=>openProduct(p.id));return button;
}
function showCounts(checked,readable,all,skipped){
 counts.replaceChildren(el('span',{},'عکس‌های بررسی‌شده:'),document.createTextNode(' '+checked+' / '+all+'  •  '),el('span',{},'قابل خواندن:'),document.createTextNode(' '+readable));
 if(skipped)counts.append(document.createTextNode('  •  '),el('span',{},'بدون عکس قابل استفاده:'),document.createTextNode(' '+skipped));
 counts.hidden=false;
}
function renderRanked(){
 results.replaceChildren();results.hidden=true;hint.hidden=true;more.hidden=true;extraRows=[];
 const q=textInput.value.trim(),products=localProducts().slice(),visualMap=new Map(visualRows.map(r=>[String(r.p.id),r.match]));
 const rows=products.map(p=>{
  const match=visualMap.get(String(p.id))||{score:0,visual:0,strong:false,identical:false};
  const textMatch=textEvidence(p,q);
  return {p,match:{...match},textMatch,rank:match.score+textMatch.score*.85+(textMatch.exact?2:0)+(match.strong?.10:0)};
 }).filter(row=>visualMap.has(String(row.p.id))||row.textMatch.score>0);
 rows.sort((a,b)=>b.rank-a.rank||b.match.visual-a.match.visual);
 const winner=rows[0],runner=rows[1],strong=winner&&(winner.match.identical||winner.match.strong&&(!runner||winner.rank-runner.rank>=.055));
 const candidates=rows.filter(row=>row.match.strong||row.match.visual>=.66||row.textMatch.score>=.15).slice(0,8);
 for(const row of rows)if(row!==winner||!strong)row.match.strong=false;
 if(!products.length){statusText('هنوز کالایی در فهرست بارگذاری نشده است.');return;}
 const hasText=candidates.some(r=>r.textMatch.score>=.15),hasCode=candidates.some(r=>r.textMatch.exact);
 statusText(hasCode?'کد منطبق پیدا شد؛ نام کالا را بررسی کنید.':hasText?'نتایج بر اساس نوشته و تصویر؛ مدل کالا را بررسی کنید.':strong?'تطبیق نزدیک پیدا شد؛ نام و مدل کالا را بررسی کنید.':candidates.length?'فقط شباهت ظاهری پیدا شد؛ تطبیق قطعی نیست.':q?'نوشته یا کد منطبق پیدا نشد.':scanned?'نتیجه قابل اعتماد پیدا نشد؛ نوشته یا بارکد را امتحان کنید.':'یک عکس یا نام برند و مدل وارد کنید.');
 for(const row of candidates)results.append(resultCard(row));
 results.hidden=!candidates.length;hint.hidden=!candidates.length;
 extraRows=rows.filter(row=>!candidates.includes(row)&&visualMap.has(String(row.p.id))).slice(0,Math.max(3,8-candidates.length));more.hidden=!extraRows.length;
}
applyText.addEventListener('click',()=>{if(!searching&&!reading)renderRanked();});
textInput.addEventListener('keydown',e=>{if(e.key==='Enter'){e.preventDefault();if(!searching&&!reading)renderRanked();}});
ocrButton.addEventListener('click',async()=>{
 if(!activeImage||searching||reading)return;
 const id=token,im=activeImage;reading=true;refreshControls();dialog.setAttribute('aria-busy','true');ocrMessage('در حال خواندن بارکد و نوشته؛ بار اول ممکن است کمی طول بکشد.');
 try{
  const codes=await withTimeout(scanBarcodes(im),5000).catch(()=>[]);
  if(id!==token||!isOpen())return;
  const exact=codes.find(c=>localProducts().some(p=>textEvidence(p,c).exact));
  if(exact){textInput.value=exact;ocrMessage('بارکد یا کد منطبق خوانده شد.');renderRanked();return;}
  const recognized=await readPackageText(im,id);
  if(id!==token||!isOpen())return;
  const text=[...codes,recognized].filter(Boolean).join(' ').slice(0,500);
  if(text){textInput.value=text;ocrMessage('نوشته خوانده‌شده را در صورت نیاز اصلاح کنید و تطبیق را بزنید.');renderRanked();}
  else{ocrMessage('نوشته یا بارکد واضح نبود؛ برند یا مدل را دستی وارد کنید.');}
 }catch{if(id===token&&isOpen())ocrMessage('خواندن نوشته در دسترس نبود؛ برند یا مدل را دستی وارد کنید.');}
 finally{if(id===token){reading=false;refreshControls();dialog.setAttribute('aria-busy',String(searching));}}
});
async function searchImage(im,id,sourceURL){
 if(id!==token||!isOpen())return;
 clearResults();visualRows=[];scanned=false;activeImage=im;statusText('در حال بررسی عکس...');progress.value=0;busy(true);
 if(sourceURL){preview.src=sourceURL;preview.hidden=false;}
 await pause();if(id!==token||!isOpen())return;
 const barcodes=withTimeout(scanBarcodes(im),4000).catch(()=>[]);
 let query;
 try{query=signatures(im,true);}catch{if(id===token){statusText('عکس انتخاب‌شده قابل خواندن نیست.');busy(false);}return;}
 if(query.global[0].v.sd<.022&&query.global[0].v.energy<.018){busy(false);statusText('عکس جزئیات کافی ندارد؛ از نزدیک و با نور مناسب عکس بگیرید.');return;}
 const all=localProducts().slice(),withPhotos=all.filter(p=>typeof p.imageData==='string'&&allowed.test(p.imageData));
 if(!all.length){busy(false);statusText('هنوز کالایی در فهرست بارگذاری نشده است.');return;}
 if(!withPhotos.length){busy(false);scanned=true;statusText('عکس قابل استفاده‌ای برای کالاها ثبت نشده است؛ نوشته یا بارکد را امتحان کنید.');showCounts(0,0,0,all.length);return;}
 const liveIds=new Set(withPhotos.map(p=>String(p.id)));for(const k of cache.keys())if(!liveIds.has(k))cache.delete(k);
 const matches=[];let checked=0;
 for(let i=0;i<withPhotos.length;i++){
  if(id!==token||!isOpen())return;
  const p=withPhotos[i];
  try{
   const k=String(p.id);let entry=cache.get(k);
   if(!entry||entry.src!==p.imageData){entry={src:p.imageData,sig:signatures(await imageFrom(p.imageData))};if(id===token){cache.delete(k);cache.set(k,entry);while(cache.size>MAX_CACHE)cache.delete(cache.keys().next().value);}}
   if(id!==token||!isOpen())return;
   const match=compare(query,entry.sig);matches.push({p,match});
  }catch{}
  checked++;progress.value=100*checked/withPhotos.length;
  showCounts(checked,matches.length,withPhotos.length,all.length-withPhotos.length+checked-matches.length);
  await pause();
 }
 if(id!==token||!isOpen())return;
 visualRows=matches;scanned=true;
 const codes=await barcodes;if(id!==token||!isOpen())return;
 const exact=codes.find(c=>all.some(p=>textEvidence(p,c).exact));
 if(exact&&!textInput.value.trim()){textInput.value=exact;ocrMessage('بارکد یا کد منطبق خوانده شد.');}
 busy(false);renderRanked();
}
async function fileSearch(file){
 if(!file)return;
 stopCamera();const id=++token;clearPreview();clearResults();
 if(file.size>20*1024*1024){busy(false);statusText('تصویر بیشتر از ۲۰ مگابایت است.');return;}
 if(file.type&&!file.type.startsWith('image/')&&!/\.(heic|heif|avif|webp|jpe?g|png|gif|bmp)$/i.test(file.name||'')){busy(false);statusText('عکس انتخاب‌شده قابل خواندن نیست.');return;}
 const url=URL.createObjectURL(file);previewURL=url;busy(true);progress.value=0;statusText('در حال بررسی عکس...');
 try{const im=await imageFrom(url);if(id!==token)return;await searchImage(im,id,url);}
 catch{if(id===token){busy(false);statusText('عکس باز نشد؛ تصویر JPG، PNG یا WebP امتحان کنید.');clearPreview();}}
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
window.ETImageSearch={open,vector,distance,compare,signatures,textEvidence};
window.addEventListener('pagehide',()=>{token++;stopCamera();clearPreview();});
})();

