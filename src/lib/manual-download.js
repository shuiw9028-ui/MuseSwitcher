'use strict';
const path = require('node:path');

function safeSource(value, page) {
  try {
    const url = new URL(value);
    return (url.protocol==='https:' && !url.username && !url.password) ||
      (url.protocol==='blob:' && url.origin===new URL(page).origin && url.origin!=='null');
  } catch { return false; }
}

function mediaPopup(value, page) {
  if (!safeSource(value,page)) return false;
  const u = new URL(value);
  return u.protocol==='blob:' || /\.(mp4|webm|mov|m4v)$/i.test(u.pathname) ||
    /\/download(?:\/|$)/i.test(u.pathname) || u.searchParams.has('download') ||
    /attachment/i.test(u.searchParams.get('response-content-disposition')||'');
}

function suggestedName(item) {
  const raw = path.basename(item.getFilename()||'').replace(/[\\/:*?"<>|\x00-\x1f]/g,'_').replace(/^[ .]+|[ .]+$/g,'');
  const type = item.getMimeType().split(';')[0].toLowerCase();
  const ext = {'video/mp4':'.mp4','video/webm':'.webm','video/quicktime':'.mov'}[type];
  if (ext && !/\.(mp4|webm|mov|m4v)$/i.test(raw)) return (path.parse(raw).name||'Muse-video')+ext;
  return raw || 'Muse-download';
}

function createDownloads({directory,notify,menu,host}) {
  const attached = new WeakSet();
  const guests = new WeakSet();
  const pending = new WeakMap();
  const fallbacks = new Map();
  let serial = 0;
  function clear(guest) {
    for (const [id,entry] of fallbacks) if (entry.guest===guest) {
      clearTimeout(entry.timer);
      clearTimeout(entry.expiry);
      fallbacks.delete(id);
    }
  }
  function arm(guest,url) {
    if (!guests.has(guest) || guest.isDestroyed() || !safeSource(url,guest.getURL())) return;
    clear(guest);
    const id=++serial, page=guest.getURL();
    const timer=setTimeout(()=>{
      if (guest.isDestroyed() || guest.getURL()!==page) return clear(guest);
      notify('页面尚未发起下载，可直接保存预览中的视频。','warning',id);
    },2400);
    const expiry=setTimeout(()=>fallbacks.delete(id),22000);
    fallbacks.set(id,{guest,url,page,timer,expiry});
  }
  function confirm(id) {
    const entry=fallbacks.get(id);
    if (!entry || entry.guest.isDestroyed() || entry.page!==entry.guest.getURL())
      return notify('下载已开始或预览已过期，请查看原页面。','info');
    clear(entry.guest);
    save(entry.guest,entry.url);
  }
  const failure=()=>notify('未能开始下载，请打开视频预览后右键选择「视频另存为…」','error');

  function save(guest,url) {
    if (guest.isDestroyed() || !safeSource(url,guest.getURL())) return failure();
    try {
      clearTimeout(pending.get(guest));
      pending.set(guest,setTimeout(failure,15000));
      guest.downloadURL(url);
    } catch { clearTimeout(pending.get(guest)); failure(); }
  }

  function onDownload(event,item,guest) {
    if (!guests.has(guest)) return;
    clear(guest);
    clearTimeout(pending.get(guest));
    const suggested = suggestedName(item);
    // Keep the native picker. No silent save and no writes to JobStore.
    item.setSaveDialogOptions({title:'保存 Muse 文件',defaultPath:path.join(directory(),suggested)});
    let started = false;
    item.on('updated',(_e,status)=>{
      if (!started && status==='progressing' && item.getReceivedBytes()>0) {
        started = true;
        notify('正在下载：'+suggested,'info');
      }
    });
    item.once('done',(_e,status)=>{
      if (status==='completed' && item.getReceivedBytes()>0) notify('已保存：'+item.getSavePath(),'success');
      else if (status==='cancelled') notify('已取消保存','info');
      else notify('未能保存文件，请检查保存位置或重新打开原视频。','error');
    });
  }

  function attach(guest) {
    if (guests.has(guest)) return;
    guests.add(guest);
    guest.once('destroyed',()=>{clear(guest);clearTimeout(pending.get(guest));});
    if (!attached.has(guest.session)) {
      attached.add(guest.session);
      guest.session.on('will-download',onDownload);
    }
    guest.on('context-menu',(event,params)=>{
      const video=params.mediaType==='video';
      const source=video?params.srcURL:params.linkURL;
      if (!video && !mediaPopup(source,guest.getURL())) return;
      event.preventDefault();
      if (!safeSource(source,guest.getURL())) return notify('视频尚无可保存的地址，请先播放后重试。','warning');
      menu.buildFromTemplate([{label:'视频另存为…',click:()=>save(guest,source)}]).popup({window:host()});
    });
    guest.setWindowOpenHandler(({url})=>{
      if (mediaPopup(url,guest.getURL())) setImmediate(()=>save(guest,url));
      else if (/^https?:\/\//i.test(url)) guest.loadURL(url).catch(()=>{});
      return {action:'deny'};
    });
  }
  return {attach,arm,confirm};
}
module.exports={createDownloads,safeSource,mediaPopup,suggestedName};
