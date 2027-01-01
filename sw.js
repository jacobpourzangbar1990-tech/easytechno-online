/* EasyTechno offline app shell. Only public, explicitly listed same-origin static files.
   No API, authenticated requests, business records, or user documents enter CacheStorage. */
const CACHE='easytechno-shell-offline-v77-fix1';
const scope=new URL(self.registration.scope);
const core=['index.html','dashboard.html','cloud.js','config.js','et-language.js','et-image-search.js','et-qr.js','et-payment-core.js','et-payment-admin.js','et-accept-admin.js'];
const optional=['easytechno.webmanifest','easytechno-vazir-regular.woff2','easytechno-vazir-bold.woff2','easytechno-icons-atlas.webp','easytechno-leather-grain-lite-v1.webp','easytechno-leather-gold-lite-v1.webp','easytechno-leather-chrome-lite-v1.webp','easytechno-calendar-banner.jpg','easytechno-06-192.png','easytechno-06-512.png','easytechno-06-maskable.png','easytechno-06-apple.png','easytechno-06.ico'];
// OCR is intentionally NOT pre-cached on install, so mobile login never waits for it.
const lazyOCR=new Set(['et-ocr-v1/tesseract.min.js','et-ocr-v1/worker.min.js','et-ocr-v1/tesseract-core-lstm.js','et-ocr-v1/tesseract-core-lstm.wasm','et-ocr-v1/eng.traineddata.gz','et-ocr-v1/fas.traineddata.gz']);
const allowed=new Set([...core,...optional,...lazyOCR]);
// Versioned artwork is immutable: no network request on repeat launch once cached.
const release='stable-v47-fix1';
const releaseShell=new Set(['dashboard.html','cloud.js','et-language.js','et-image-search.js','et-qr.js','et-payment-core.js','et-payment-admin.js','et-accept-admin.js']);
const immutableArt=new Set(['easytechno-leather-grain-lite-v1.webp','easytechno-leather-gold-lite-v1.webp','easytechno-leather-chrome-lite-v1.webp']);
const canonical=name=>new URL(name,scope).href;
self.addEventListener('install',event=>event.waitUntil((async()=>{
 const cache=await caches.open(CACHE);
 await Promise.all(core.map(async name=>{
   const request=new Request(canonical(name),{cache:'reload',credentials:'same-origin'}),r=await fetch(request);
   if(!r.ok||r.type==='opaque'||new URL(r.url).origin!==scope.origin)throw Error('Missing app shell: '+name);
   if(releaseShell.has(name))await cache.put(canonical(name+'?v='+release),r.clone());
   await cache.put(canonical(name),r);
 }));
 await Promise.allSettled(optional.map(async name=>{const r=await fetch(new Request(canonical(name),{cache:'reload',credentials:'same-origin'}));if(r.ok&&r.type!=='opaque'&&new URL(r.url).origin===scope.origin)await cache.put(canonical(name),r);}));
})()));
self.addEventListener('activate',event=>event.waitUntil((async()=>{
 for(const key of await caches.keys())if(key.startsWith('easytechno-shell-offline-')&&key!==CACHE)await caches.delete(key);
 await self.clients.claim();
})()));
self.addEventListener('message',event=>{
 if(event.data?.type==='ET_SHELL_READY')event.waitUntil((async()=>{const cache=await caches.open(CACHE),ok=(await Promise.all(core.map(name=>cache.match(canonical(name))))).every(Boolean);event.ports?.[0]?.postMessage({ok,cache:CACHE});})());
});
self.addEventListener('fetch',event=>{
 const req=event.request,u=new URL(req.url);
 if(req.method!=='GET'||u.origin!==scope.origin||!u.pathname.startsWith(scope.pathname)||req.headers.has('authorization'))return;
 const relative=u.pathname.slice(scope.pathname.length)||'index.html';
 if(!allowed.has(relative))return;
 const versioned=releaseShell.has(relative)&&u.searchParams.get('v')===release;
 const key=canonical(versioned?relative+'?v='+release:relative);
 // Network first keeps later GitHub uploads visible. If unavailable, return the last complete cached file.
 const task=(async()=>{
   const cache=await caches.open(CACHE),saved=await cache.match(key);
   if(saved&&(immutableArt.has(relative)||versioned||lazyOCR.has(relative)))return saved;
   const controller=new AbortController();
   const timeout=setTimeout(()=>controller.abort(),lazyOCR.has(relative)?45000:saved?4500:20000);
   try{
     const response=await fetch(new Request(req,{cache:immutableArt.has(relative)||versioned||lazyOCR.has(relative)?'default':'no-cache',signal:controller.signal}));
     if(response.ok&&response.type!=='opaque'&&new URL(response.url).origin===scope.origin){
       try{await cache.put(key,response.clone());}catch{}
       return response;
     }
     if(saved)return saved;return response;
   }catch(e){if(saved)return saved;return new Response('EasyTechno is not cached yet. Open once while online.',{status:503,headers:{'Content-Type':'text/plain; charset=utf-8'}});}
   finally{clearTimeout(timeout);}
 })();
 event.respondWith(task);
});
