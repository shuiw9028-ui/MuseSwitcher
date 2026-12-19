'use strict';
// Offline only. A temporary destination substitutes for the native file picker.
// No automation or configuration of the desktop user's session.
const {app,BrowserWindow}=require('electron');
const path=require('node:path');
const fs=require('node:fs');
const os=require('node:os');
const assert=require('node:assert/strict');
const root=process.env.MUSE_TEST_ASAR || path.resolve(__dirname,'..');
const {createDownloads,mediaPopup,safeSource}=require(path.join(root,'src/lib/manual-download'));
const dir=fs.mkdtempSync(path.join(process.env.MUSE_TEST_DIR||os.tmpdir(),'manual-'));
app.setPath('userData',dir);
const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const clip=fs.readFileSync(path.join(__dirname,'fixture.mp4'));
async function test(){
  const base='https://muse.ai/';
  assert.equal(mediaPopup('https://muse.ai/workspace',base),false);
  assert.equal(mediaPopup('https://muse.ai/file.mp4?key=x',base),true);
  assert.equal(safeSource('blob:https://invalid.test/a',base),false);
  assert.equal(safeSource('file:///tmp/a',base),false);
  const win=new BrowserWindow({show:false,webPreferences:{partition:'manual',sandbox:true,contextIsolation:true}});
  const guest=win.webContents;
  const notes=[];
  let menuItem;
  const hooks=createDownloads({directory:()=>dir,notify:(message,type,fallback)=>notes.push({message,type,fallback}),
    host:()=>win,menu:{buildFromTemplate:([item])=>({popup:()=>{menuItem=item;}})}});
  hooks.attach(guest);
  hooks.attach(guest);
  const ses=guest.session;
  ses.protocol.handle('https',req=>new Response('<!doctype html><body>Offline</body>',{headers:{'Content-Type':'text/html'}}));
  let cancel=false;
  const saves=[];
  ses.on('will-download',(_e,item)=>{
    const opts=item.getSaveDialogOptions();
    assert.equal(opts.title,'保存 Muse 文件');
    const filename=path.join(dir,'manual-'+saves.length+'.mp4');
    saves.push(filename);
    item.setSavePath(filename);
    if(cancel)item.cancel();
  });
  await guest.loadURL(base);
  const url=await guest.executeJavaScript("URL.createObjectURL(new Blob([Uint8Array.from(atob('"+clip.toString('base64')+"'), c=>c.charCodeAt(0))], {type:'video/mp4'}))");
  const wait=async fn=>{
    for (let i=0;i<100;i++){if(fn())return;await delay(60);}
    throw Error('timeout, saves='+saves.length+' feedback='+JSON.stringify(notes));
  };
  const done=async n=>{
    await wait(()=>notes.filter(r=>r.type==='success').length===n);
    assert.equal(saves.length,n);
    assert.ok(fs.readFileSync(saves[n-1]).equals(clip));
  };
  hooks.arm(guest,url);
  await guest.executeJavaScript("const link=document.createElement('a');link.href="+JSON.stringify(url)+";link.download='clip.mp4';document.body.append(link);link.click();");
  await done(1);
  console.log('PASS blob anchor and picker options, byte exact');
  hooks.arm(guest,url);
  await wait(()=>notes.some(r=>r.fallback));
  const id=notes.find(r=>r.fallback).fallback;
  assert.equal(saves.length,1);
  hooks.confirm(id);
  await done(2);
  console.log('PASS unresponsive save -> explicit fallback, byte exact');
  guest.emit('context-menu',{preventDefault(){}},{mediaType:'video',srcURL:url});
  assert.equal(menuItem.label,'视频另存为…');
  menuItem.click();
  await done(3);
  console.log('PASS menu callback, byte exact');
  await guest.executeJavaScript('void window.open('+JSON.stringify(url)+',"_blank")');
  await done(4);
  assert.equal(guest.getURL(),base);
  console.log('PASS popup blob saved, original page retained');
  cancel=true;
  await guest.executeJavaScript('link.click()');
  await wait(()=>notes.some(r=>r.message==='已取消保存'));
  assert.equal(saves.length,5);
  console.log('PASS cancellation feedback');
  win.destroy();
}
app.whenReady().then(test).then(()=>app.exit(0),e=>{console.error(e.stack);app.exit(1);});
