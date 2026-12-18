'use strict';

// One poster per local video, regardless of whether it is an upload, an
// output, or a saved copy in the library. Never fetch a remote preview.
window.videoCovers = (() => {
  const memory = new Map(), pending = new Map(), work = new Map();
  let active = 0, dbPromise;
  const seed = (() => {
    try {
      const key = 'muse-cover-seed-v1';
      const value = localStorage.getItem(key) || String(crypto.getRandomValues(new Uint32Array(1))[0]);
      localStorage.setItem(key, value);
      return value;
    } catch { return 'local'; }
  })();
  // Stable pseudo-random sample, excluding opening/closing slates. A cache
  // eviction must not choose a different frame on the next visit.
  function sample(key) {
    let x = 2166136261;
    for (const c of seed + ':' + key) x = Math.imul(x ^ c.charCodeAt(0), 16777619);
    x = Math.imul(x ^ (x >>> 16), 0x45d9f3b);
    return 0.12 + ((x ^ (x >>> 16)) >>> 0) / 4294967296 * 0.76;
  }
  function database() {
    if (!dbPromise) dbPromise = new Promise(resolve => {
      const req = indexedDB.open('muse-video-covers', 1);
      req.onupgradeneeded = () => req.result.createObjectStore('frames').createIndex('byDate','created');
      req.onerror = req.onblocked = () => resolve(null);
      req.onsuccess = () => resolve(req.result);
    }).catch(() => null);
    return dbPromise;
  }
  async function cached(key) {
    const db = await database();
    if (!db) return;
    return new Promise(resolve => {
      const request = db.transaction('frames').objectStore('frames').get(key);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => resolve(null);
    });
  }
  async function save(key, frame) {
    const db = await database();
    if (!db) return;
    const store = db.transaction('frames','readwrite').objectStore('frames');
    store.put(frame,key);
    const count = store.count();
    count.onsuccess = () => {
      let n = count.result - 384;
      if (n <= 0) return;
      const cursor = store.index('byDate').openCursor();
      cursor.onsuccess = () => {
        if (!cursor.result) return;
        cursor.result.delete();
        if (--n > 0) cursor.result.continue();
      };
    };
  }
  function extract(key,url) {
    return new Promise(resolve => {
      const video = document.createElement('video');
      const controller = new AbortController();
      const timer = setTimeout(() => finish(null), 15000);
      let blobUrl, done = false, sampleKey = key;
      function finish(frame) {
        if (done) return;
        done = true;
        clearTimeout(timer);
        controller.abort();
        video.onloadedmetadata = video.onseeked = video.onerror = null;
        video.removeAttribute('src');
        video.load();
        if (blobUrl) URL.revokeObjectURL(blobUrl);
        resolve(frame);
      }
      video.muted = true;
      video.preload = 'auto';
      video.onerror = () => finish(null);
      video.onloadedmetadata = () => {
        if (!Number.isFinite(video.duration) || video.duration <= 0) return finish(null);
        try { video.currentTime = sample(sampleKey) * video.duration; } catch { finish(null); }
      };
      video.onseeked = () => {
        if (!video.videoWidth || !video.videoHeight || video.readyState < 2) return finish(null);
        try {
          const canvas = document.createElement('canvas');
          const scale = Math.min(1, 352/video.videoWidth, 280/video.videoHeight);
          canvas.width = Math.max(1, Math.round(video.videoWidth * scale));
          canvas.height = Math.max(1, Math.round(video.videoHeight * scale));
          canvas.getContext('2d').drawImage(video, 0, 0, canvas.width, canvas.height);
          const src = canvas.toDataURL('image/jpeg',0.83);
          finish({src, seconds:video.currentTime, created:Date.now()});
        } catch { finish(null); }
      };
      // The local scheme need not support byte ranges. A short-lived blob
      // permits accurate seeking without playing or modifying the original.
      fetch(url, {signal:controller.signal,cache:'no-store'})
        .then(r => { if (!r.ok) throw Error(); return r.blob(); })
        .then(async blob => {
          // Older records lack a digest. Use the file's actual contents to
          // match the frame of the same video subsequently saved to a library.
          if (!done && key.startsWith('muse-media:') && crypto.subtle) {
            const bytes = await crypto.subtle.digest('SHA-256',await blob.arrayBuffer());
            sampleKey = Array.from(new Uint8Array(bytes),b=>b.toString(16).padStart(2,'0')).join('');
          }
          if (done) return;
          blobUrl = URL.createObjectURL(blob);
          video.src = blobUrl;
        }).catch(() => finish(null));
    });
  }
  function paint(el,frame) {
    if (!frame?.src) return;
    const img = document.createElement('img');
    img.className = 'video-cover';
    img.alt = '';
    img.draggable = false;
    img.dataset.seconds = String(frame.seconds);
    img.onerror = () => img.remove();
    img.src = frame.src;
    el.prepend(img);
  }
  async function load(key,url) {
    const saved = await cached(key).catch(() => null);
    const frame = saved || await extract(key,url);
    if (!saved && frame) save(key,frame).catch(() => {});
    if (memory.size >= 160) memory.delete(memory.keys().next().value);
    memory.set(key, frame || {failedUntil:Date.now()+30000});
    return frame;
  }
  // Only near-visible tiles need decoding. Coalesce concurrent users of
  // the same file; detach old rows on list refresh instead of painting them.
  function pump() {
    for (const [el, item] of pending) {
      if (!el.isConnected) { observer.unobserve(el); pending.delete(el); continue; }
      if (!item.visible) continue;
      const {key,url} = item;
      const hit = memory.get(key);
      if (!hit && !work.has(key) && active >= 2) continue;
      observer.unobserve(el);
      pending.delete(el);
      if (hit) { paint(el,hit); continue; }
      if (!work.has(key)) {
        active++;
        work.set(key, load(key,url).catch(() => null).finally(() => {
          active--; work.delete(key); pump();
        }));
      }
      work.get(key).then(frame => { if (el.isConnected) paint(el,frame); });
    }
  }
  const observer = new IntersectionObserver(entries => {
    for (const e of entries) {
      const item = pending.get(e.target);
      if (item) item.visible = e.isIntersecting;
    }
    pump();
  }, {rootMargin:'160px'});
  const removed = new MutationObserver(records => {
    if (pending.size && records.some(r=>r.removedNodes.length)) pump();
  });
  removed.observe(document.body,{subtree:true,childList:true});
  function bind(el,media) {
    const url = media?.url;
    if (!/^muse-media:\/\/(?:asset|output)\/[a-z0-9_-]+\/[^/?#]+$/i.test(url)) return;
    const key = /^[a-f0-9]{64}$/i.test(media.sha256) ? media.sha256.toLowerCase() : url + ':' + (media.size || 0);
    const hit = memory.get(key);
    if (hit?.failedUntil <= Date.now()) memory.delete(key);
    else if (hit) return paint(el,hit);
    pending.set(el,{key,url,visible:false});
    observer.observe(el);
  }
  return {bind};
})();
