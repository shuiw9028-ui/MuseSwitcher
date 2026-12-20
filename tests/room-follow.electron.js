'use strict';
// Full renderer and guest preload, two isolated fake Muse pages; no real jobs.
const {app,session,BrowserWindow,ipcMain}=require('electron');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),assert=require('node:assert/strict');
const {setTimeout:delay}=require('node:timers/promises');
const root=process.env.MUSE_TEST_ASAR||path.resolve(__dirname,'..');
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'follow-rooms-'));
Object.assign(process.env,{MUSE_SWITCHER_DATA_DIR:dir,MUSE_SWITCHER_SKIP_LOCK:'1',MUSE_CLI_DISABLED:'1',MUSE_HOST_RULES:'MAP * ~NOTFOUND',MUSE_SWITCHER_DISABLE_GPU:'1'});
BrowserWindow.prototype.show=()=>{};
const accounts=[0,1].map(i=>({id:'fixture'+i,email:'test'+i+'@example.invalid',passwordCipher:'dummy'}));
fs.writeFileSync(path.join(dir,'accounts.json'),JSON.stringify({version:1,activeId:accounts[0].id,accounts,
  settings:{view:'studio',autoLogin:false,guideMutedOn:new Date().toLocaleDateString('sv-SE')}}));
ipcMain.handle('agent:list',()=>({agents:[]}));
const handle=ipcMain.handle.bind(ipcMain);
ipcMain.handle=(name,fn)=>handle(name,name==='accounts:list'?async(...args)=>{
  const list=await fn(...args);list.accounts.forEach(a=>a.hasSession=true);return list;
}:fn);

const {randomUUID,createHash}=require('node:crypto');
const {dialog}=require('electron');
const room=randomUUID(),turn=randomUUID(),size=110*1024*1024;
const dest=path.join(dir,'saved.mp4'),clip=path.join(dir,'clip.mp4');
dialog.showSaveDialog=async()=>({canceled:false,filePath:dest});
require('node:child_process').execFileSync(process.env.MUSE_FFMPEG||'ffmpeg',
  ['-loglevel','error','-f','lavfi','-i','color=c=blue:s=160x90:d=1','-c:v','libx264','-movflags','faststart',clip],{windowsHide:true});
const box=Buffer.alloc(8);
box.writeUInt32BE(size-fs.statSync(clip).size,0);box.write('free',4);
fs.appendFileSync(clip,box);fs.truncateSync(clip,size);
const digest=file=>createHash('sha256').update(fs.readFileSync(file)).digest('hex');
let gets=0,sends=0,shows=0;
const first='已开始处理：正在放大，完成后发给你。',final='超分完成：2560×1440。成片在这里。';
const group={id:room,seq:4,accountId:'fixture0',email:accounts[0].email,createdAt:Date.now(),
  turns:[{id:turn,text:'超分该视频',answers:[first+'\n\n\n\n\n'],done:true,files:[]}]};
app.on('ready',()=>{
  session.fromPartition('persist:acct-fixture0').protocol.handle('https',async req=>{
    if(req.url.endsWith('/test.mp4')){
      gets++;
      return new Response(require('node:stream').Readable.toWeb(fs.createReadStream(clip)),
        {headers:{'Content-Type':'video/mp4','Content-Length':String(size)}});
    }
    if(req.url.endsWith('/result.pdf'))return new Response('%PDF-1.6\nTest',{headers:{'Content-Type':'application/pdf'}});
    if(req.url.endsWith('/send')||req.url.endsWith('/other.mp4')){sends++;return new Response('wrong');}
    shows++;
    return new Response(`<!doctype html><style>.hatch-chat-groupable-bubble{width:360px;background:#222;color:white;margin:6px}
      .mine{margin-left:auto;background:#48f} [data-hatch-video-wrapper]{width:230px;height:130px;background:#eee}</style>
      <main><div class="hatch-chat-groupable-bubble mine">【创作对话·${room}】超分该视频【对话正文结束·${turn}】</div>
      <div class="hatch-chat-groupable-bubble"><div><div><p>${first}<br><br><br><br><br></p><span></span></div><span></span></div></div></main>
      <div data-hatch-composer-chrome><textarea></textarea><button onclick="fetch('/send')">发送</button></div>
      <script>setTimeout(()=>{
        const main=document.querySelector('main');
        main.insertAdjacentHTML('beforeend','<div class="hatch-chat-groupable-bubble">${final}</div><div data-hatch-video-wrapper data-message-id="video-card-1"><button type="button" aria-label="播放">播放</button></div>');
        main.querySelector('button').onclick=()=>{
          const d=document.createElement('dialog');document.body.append(d);d.showModal();
          d.innerHTML='<button aria-label="关闭">关闭</button><a download href="/test.mp4">下载</a>';
          d.querySelector('button').onclick=()=>d.remove();
        };
        main.insertAdjacentHTML('beforeend','<div data-message-author-role="assistant"><a href="/result.pdf" download>附件</a></div>'+
          '<div class="hatch-chat-groupable-bubble mine">其他用户操作</div><div data-message-author-role="assistant">别组回复<video src="/other.mp4" preload="none"></video></div>');
      },4200);</script>`,{headers:{'Content-Type':'text/html;charset=utf-8'}});
  });
});
async function test(wc){
  const js=code=>wc.executeJavaScript(`(async()=>{const $=s=>document.querySelector(s);${code}})()`);
  async function wait(q){
    for(let i=0;i<240;i++){if(await js('return !!('+q+')'))return;await delay(105);}
    throw Error('timeout '+q+' '+await js("return [$('#roomMessages').textContent,$('#roomStatus').textContent].join('/')")+' / '+JSON.stringify({gets,sends,shows}));
  }
  const reload=async()=>{const ready=new Promise(r=>wc.once('did-finish-load',r));wc.reload();await ready;};
  const open=async()=>{
    await wait("$('.in-room .room-jump')");
    await js("$('.in-room .room-jump').click()");
    await wait("$('#roomDialog').open&&$('.room-theirs')");
  };
  await wait("$('.account-card')");
  await js(`await new Promise((ok,fail)=>{const req=indexedDB.open('muse-creation-rooms');req.onsuccess=()=>{
    const tx=req.result.transaction('rooms','readwrite');tx.objectStore('rooms').put(${JSON.stringify(group)});tx.oncomplete=ok;tx.onabort=fail;}})`);
  await reload();await open();
  assert.equal(await js("return $('.room-theirs').textContent"),first);
  assert.ok(await js("return $('.room-theirs').offsetHeight<110"));
  console.log('PASS old stable turn restored without blank lines');
  await wait("$('#roomMessages video')&&document.querySelectorAll('.room-file-save').length===2");
  assert.equal(await js("return document.querySelectorAll('.room-theirs').length"),4);
  assert.ok(await js(`return $('#roomMessages').textContent.includes('${final}')&&!$('#roomMessages').textContent.includes('别组回复')`));
  assert.equal(gets,1);assert.equal(sends,0);
  console.log('PASS delayed completion + independent lazy player + PDF, no cross-turn capture');
  await wait("$('#roomMessages video').videoWidth===160");
  await js("$('.room-file-save').click()");
  for(let i=0;i<60&&(!fs.existsSync(dest)||fs.statSync(dest).size!==size);i++)await delay(100);
  assert.equal(digest(clip),digest(dest));
  assert.ok(!fs.readdirSync(path.join(dir,'room-files')).some(n=>n.endsWith('.part')));
  console.log('PASS 110 MiB saved, playable and SHA-256 equal');
  await reload();await open();await wait("$('#roomMessages video')?.videoWidth===160");
  await delay(8300);assert.equal(sends,0);assert.equal(gets,1);
  assert.equal(await js("return document.querySelectorAll('.room-file-save').length"),2);
  console.log('PASS attachment playback after restart, no duplicate download or submission');
}
setTimeout(()=>{console.error('timeout');app.exit(1);},85000);
app.on('web-contents-created',(_,wc)=>{
  wc.on('console-message',e=>{if(e.level==='error')console.error(e.message.slice(0,170),e.lineNumber);});
  if(wc.getType()==='window')wc.once('did-finish-load',()=>test(wc).then(()=>app.exit(0)).catch(e=>{console.error(e.stack);app.exit(1);}));
});
require(path.join(root,'src/main.js'));
