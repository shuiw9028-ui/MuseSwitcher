'use strict';
// Full renderer and guest preload, two isolated fake Muse pages; no real jobs.
const {app,session,BrowserWindow,ipcMain}=require('electron');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),assert=require('node:assert/strict');
const {setTimeout:delay}=require('node:timers/promises');
const root=process.env.MUSE_TEST_ASAR||path.resolve(__dirname,'..');
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'anchor-rooms-'));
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


const {randomUUID}=require('node:crypto'),sent=[];
const groups=accounts.map(({id,email},i)=>{
  const turn={id:randomUUID(),text:'1',files:[],answers:[],done:false};
  return {id:randomUUID(),accountId:id,email,seq:i+6,turns:[turn],createdAt:Date.now(),
    closeRequest:i?null:{id:randomUUID(),parent:turn.id,createdAt:Date.now(),text:'结束本组创作对话'}};
});
app.on('ready',()=>{
  for(const g of groups)session.fromPartition('persist:acct-'+g.accountId).protocol.handle('https',async req=>{
    if(req.url.endsWith('/received')){sent.push(await req.text());return new Response('ok');}
    const orig='【创作对话·'+g.id+'】1【对话正文结束·'+g.turns[0].id+'】';
    const bubble=(role,text)=>`<div data-message-item data-message-role="${role}"><div class="hatch-chat-groupable-bubble"><p>${text}</p></div></div>`;
    return new Response(`<!doctype html><body><div class="group/sidebar-wrapper">
      <div class="history-sidebar">${bubble('user',orig)}${bubble('assistant','不是本轮')}</div>
      <section>${g.seq===7?bubble('user',orig)+bubble('assistant','1')+bubble('user','手动端的其他任务')+bubble('assistant','别组消息'):
         bubble('user','旧图片【最高指令结束·m-8f7e2599】')+bubble('assistant','已完成｜图片已生成')}</section>
      <div data-hatch-composer-chrome><textarea placeholder="消息"></textarea><button aria-label="发送">发送</button></div></div>
      <script>document.querySelector('button').onclick=()=>{
        const box=document.querySelector('textarea'),p=box.value;box.value='';
        fetch('/received',{method:'POST',body:p});
        const add=(role,s)=>{const d=document.createElement('div');d.dataset.messageRole=role;d.textContent=s;document.querySelector('section').append(d);};
        add('user',p);add('assistant','已结束');
        const ack=p.match(/【对话结束确认·[^】]+】/)?.[0];if(ack)setTimeout(()=>add('assistant',ack),1300);
      };</script>`,{headers:{'Content-Type':'text/html;charset=utf-8'}});
  });
});
async function test(wc){
  const js=code=>wc.executeJavaScript(`(async()=>{const $=s=>document.querySelector(s);${code}})()`);
  const click=s=>js(`$('${s}').click()`);
  const wait=async q=>{
    for(let i=0;i<130;i++){if(await js('return !!('+q+')'))return;await delay(105);}
    throw Error(q+' timeout '+await js("return [$('#roomStatus').textContent,$('#roomList').innerText,$('#roomConfirm').open,$('#roomEndHere').hidden].join(' / ')"));
  };
  await wait("$('.account-card')");
  await js(`await new Promise((ok,fail)=>{const req=indexedDB.open('muse-creation-rooms');req.onsuccess=()=>{
    const tx=req.result.transaction('rooms','readwrite');for(const g of ${JSON.stringify(groups)})tx.objectStore('rooms').put(g);tx.oncomplete=ok;tx.onabort=fail;}})`);
  const loaded=new Promise(r=>wc.once('did-finish-load',r));wc.reload();await loaded;
  await wait("$('.in-room .room-jump')");
  await click('#modeTrigger');await click('#modeMenu [data-value=agent]');
  const a='#group-'+groups[0].id,b='#group-'+groups[1].id;
  await wait(`$('${b} .room-last')?.textContent.endsWith('· 1')`);
  await click(b+' .room-open');
  assert.equal(await js("return $('.room-theirs').textContent"),'1');
  assert.equal(await js("return document.querySelectorAll('.room-theirs').length"),1);
  await click('#roomClose');
  console.log('PASS actual sidebar wrapper, genuine sidebar duplicates rejected, untagged 1 restored once');
  await wait(`$('${a} .room-badge')?.textContent==='未定位原消息'`);
  await click(a+' .room-open');
  assert.ok(await js("return !$('.room-theirs')&&$('#roomStatus').textContent.includes('未找到本组原消息')"));
  assert.equal(sent.length,0);
  console.log('PASS orphan close request not presented as delivered; no retry or unrelated result');
  await click('#roomEnd');
  await wait("!$('#roomEndHere').hidden&&$('.room-native')");
  await click('#roomEndHere');await wait("$('#roomConfirm').open");
  await click('#roomKeep');assert.equal(sent.length,0);
  await click('#roomEndHere');await wait("$('#roomConfirm').open");await click('#roomRelease');
  await wait("$('#roomEndHere').hidden");
  await delay(1100);
  assert.equal(await js("return document.querySelectorAll('.in-room').length"),2);
  await wait("document.querySelectorAll('.in-room').length===1&&$('#webHost webview')");
  assert.equal(sent.length,1);
  assert.ok(sent[0].includes('【创作对话·'+groups[0].id+'】')&&sent[0].includes('【对话结束确认·')&&!sent[0].includes('本轮用户消息'));
  console.log('PASS explicitly selected current page: only one scoped close sent; release only on exact ACK');
}
setTimeout(()=>{console.error('timeout');app.exit(1);},85000);
app.on('web-contents-created',(_,wc)=>{
  wc.on('console-message',e=>{if(e.level==='error')console.error(e.message.slice(0,170),e.lineNumber);});
  if(wc.getType()==='window')wc.once('did-finish-load',()=>test(wc).then(()=>app.exit(0)).catch(e=>{console.error(e.stack);app.exit(1);}));
});
require(path.join(root,'src/main.js'));
