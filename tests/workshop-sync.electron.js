'use strict';
// Offline integration with the real main/preload/renderer. No account or clipboard IO.
const {app,session,BrowserWindow,ipcMain,clipboard,nativeImage}=require('electron');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),assert=require('node:assert/strict');
const {setTimeout:delay}=require('node:timers/promises');
const root=process.env.MUSE_TEST_ASAR||path.resolve(__dirname,'..');
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'workshop-sync-'));
Object.assign(process.env,{MUSE_SWITCHER_DATA_DIR:dir,MUSE_SWITCHER_SKIP_LOCK:'1',MUSE_CLI_DISABLED:'1',MUSE_HOST_RULES:'MAP * ~NOTFOUND',MUSE_SWITCHER_DISABLE_GPU:'1'});
BrowserWindow.prototype.show=()=>{};
const account={id:'fixture',email:'test@example.invalid',passwordCipher:'dummy'};
fs.writeFileSync(path.join(dir,'accounts.json'),JSON.stringify({version:1,activeId:account.id,accounts:[account],
  settings:{view:'studio',autoLogin:false,guideMutedOn:new Date().toLocaleDateString('sv-SE')}}));
ipcMain.handle('agent:list',()=>({agents:[]}));
const handle=ipcMain.handle.bind(ipcMain);
ipcMain.handle=(name,fn)=>handle(name,name==='accounts:list'?async(...args)=>{
  const list=await fn(...args);list.accounts.forEach(a=>a.hasSession=true);return list;
}:fn);
let copy;
clipboard.writeImage=img=>{copy=img.getSize();};
const now=Date.now();
const ff=process.env.MUSE_FFMPEG||require(path.join(root,'src/lib/edit-media')).compiler();
const movie=path.join(dir,'test.mp4');
require('node:child_process').execFileSync(ff,['-loglevel','error','-f','lavfi','-i','testsrc2=size=640x360:rate=12','-t','2','-c:v','libx264',movie],{windowsHide:true});
function job(seq,base,kind,width,height){
  const id='j'+String(seq).padStart(4,'0'),groupId='j'+String(base).padStart(4,'0');
  const file=kind==='image'?'image-1.png':'video-1.mp4';
  const bytes=kind==='image'?nativeImage.createFromBitmap(Buffer.alloc(width*height*4,255),{width,height}).toPNG():fs.readFileSync(movie);
  const out=path.join(dir,'generations',id);
  fs.mkdirSync(out,{recursive:true});fs.writeFileSync(path.join(out,file),bytes);
  return {id,seq,groupId,groupIndex:seq-base+1,groupSize:base===7?1:2,status:'succeeded',stage:'done',
    params:{kind,ratio:'16:9',count:1,duration:kind==='video'?2:0},createdAt:now+base,finishedAt:now+base,trace:[],assets:[],
    accountId:account.id,accountEmail:account.email,attempts:1,promptOriginal:'example',promptFinal:'example',
    outputs:[{index:1,file,size:bytes.length,width,height,duration:kind==='video'?2:0,url:'muse-media://output/'+id+'/'+file,
    sha256:require('node:crypto').createHash('sha256').update(bytes).digest('hex')}]};
}
fs.writeFileSync(path.join(dir,'jobs.json'),JSON.stringify({version:1,nextSeq:8,jobs:[
  job(7,7,'image',830,680),job(5,4,'video',640,360),job(4,4,'video',640,360),
  job(2,1,'image',640,960),job(1,1,'image',960,540)]}));
const sent=[];let loads=0;
const page=html=>new Response('<!doctype html><body>'+html,{headers:{'Content-Type':'text/html;charset=utf-8'}});
app.on('ready',()=>session.fromPartition('persist:acct-fixture').protocol.handle('https',async req=>{
  const pathname=new URL(req.url).pathname;
  if(pathname==='/sent'){sent.push(await req.text());return new Response('ok');}
  if(pathname!=='/')return new Response('',{status:404});
  if(++loads===1)return page(''); // fully loaded, but never mounted
  const turn=sent[0],end=sent[1],ack=end?.match(/【对话结束确认·[^】]+】/)?.[0];
  const msg=(role,s)=>'<div data-message-role="'+role+'"><div class="hatch-chat-groupable-bubble">'+s+'</div><span>15:24</span></div>';
  let history='';
  if(turn)history=msg('user',turn.replace('创作对话·','创作对话·\u200b'))+msg('assistant','1');
  if(ack)history+=msg('user',end)+msg('assistant','【对话结束确认：'+ack.split('·')[1].slice(0,-1)+'】。');
  return page(`<main>${history}</main><div data-hatch-composer-chrome><textarea placeholder="消息"></textarea><button aria-label="发送">发送</button></div>
    <script>
      document.querySelector('button').onclick=()=>{
        const box=document.querySelector('textarea'),val=box.value;
        box.value='';fetch('/sent',{method:'POST',body:val});
        function add(role,s){const p=document.createElement('p');p.dataset.messageRole=role;p.textContent=s;document.querySelector('main').append(p);}
        add('user',val);
        if(val.includes('【对话结束确认·'))add('assistant','已结束');
        // Simulate a stale primary. New replies are available only after a fresh read.
      };
    </script>`);
}));
async function test(wc){
  const js=code=>wc.executeJavaScript('(async()=>{const $=s=>document.querySelector(s);'+code+'})()');
  const click=s=>js("$('"+s+"').click()");
  async function wait(q,n=110){
    for(let i=0;i<n;i++){if(await js('return !!('+q+')'))return;await delay(110);}
    throw Error(q+' timed out; '+[loads,sent.length,await js("return [$('#roomStatus').textContent,$('#roomList').innerText,$('#jobList').innerText].join(' / ').slice(0,280)")]);
  }
  async function mode(value){
    await click('#modeTrigger');await click('#modeMenu [data-value='+value+']');
    await wait("!$('#modeTrigger').disabled&&$('#modeSelect').value==='"+value+"'");
  }
  const play=id=>'.job-output-play[data-job-id="'+id+'"]';
  await wait("$('.job-output-play')");
  await click(play('j0004'));await wait("$('#videoPlayer').readyState>=2");
  assert.equal(await js("return $('#resultCount').textContent"),'1 / 2');
  await click('#resultNext');await wait("$('#videoPlayer').src.includes('j0005')&&$('#videoPlayer').readyState>=2");
  await click('#resultPrev');assert.ok(await js("return $('#videoPlayer').src.includes('j0004')"));
  await click('#videoModalClose');
  console.log('PASS sibling videos switch player source both ways');
  await mode('image');await wait("$('.job-output-play[data-job-id=\"j0001\"]')");
  await click(play('j0007'));assert.ok(await js("return $('#resultNav').hidden"));await click('#videoModalClose');
  await click(play('j0001'));
  await wait("$('#imageResult').naturalWidth===960");
  await js("document.body.dispatchEvent(new KeyboardEvent('keydown',{bubbles:true,key:'ArrowLeft'}))");
  await wait("$('#imageResult').naturalWidth===640");
  assert.equal(await js("return $('#resultCount').textContent"),'2 / 2');
  assert.equal(await js("return document.querySelectorAll('#resultStrip .ref-thumb').length"),2);
  await js(`const img=$('#imageResult');await img.decode();const r=img.getBoundingClientRect();
    img.dispatchEvent(new WheelEvent('wheel',{bubbles:true,cancelable:true,deltaY:-100,clientX:r.x+r.width/2,clientY:r.y+r.height/2}));
    img.dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,cancelable:true,clientX:r.x+r.width/2,clientY:r.y+r.height/2}));`);
  await click('#assetOptions .copy');
  await wait("!$('.video-stage .wm-feedback').hidden");
  assert.deepEqual(copy,{width:640,height:960});
  await click('#resultStrip .ref-thumb');await wait("$('#imageResult').naturalWidth===960");
  await click('#videoModalClose');
  console.log('PASS group-only thumbnails, keyboard wrap, single hidden and zoom-independent image clipboard (mocked)');
  await mode('agent');await mode('video');await mode('image');await mode('agent');
  await delay(530);
  assert.ok(await js("return !$('#composerPanel').classList.contains('mode-resize')&&$('#roomPrompt').clientHeight>0&&$('#roomSection').offsetHeight>0&&!$('#jobsSection').offsetHeight"));
  console.log('PASS rapid mode switches settle on correct editor and history');
  const key=(id,options)=>js(`const el=$('#${id}');el.focus();el.value='1';
    return el.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',cancelable:true,bubbles:true,...${JSON.stringify(options)}}))`);
  assert.ok(await key('roomPrompt',{}));assert.ok(await key('roomPrompt',{ctrlKey:true,isComposing:true}));
  await delay(300);assert.ok(await js("return !$('#roomDialog').open&&!$('.room-host')"));
  assert.ok(await key('roomPrompt',{ctrlKey:true}));
  assert.ok(await key('roomPrompt',{metaKey:true}));
  assert.ok(await key('roomPrompt',{shiftKey:true}));
  await delay(300);assert.ok(await js("return !$('#roomDialog').open&&!$('.room-host')"));
  await click('#submitVideoBtn');
  await wait("$('.room-theirs')?.textContent==='1'&&!$('#roomSend').disabled",360);
  assert.equal(sent.length,1);assert.equal(loads,3);
  console.log('PASS background blank startup recovers + stale reply reread, one send, no foreground');
  assert.ok(await key('roomFollowup',{}));assert.ok(await key('roomFollowup',{ctrlKey:true}));
  await js("$('#roomForm').requestSubmit()");await delay(400);assert.equal(sent.length,1);
  await js("$('#roomFollowup').value=''");
  console.log('PASS click only: Enter/Ctrl/Meta/Shift/IME/implicit submit send nothing');
  const before=await js("return $('.room-host').getWebContentsId()");
  await click('#roomEnd');await click('#roomRelease');
  await wait("$('#roomStatus').textContent.includes('等待 Muse 确认结束')");
  await delay(1800);assert.equal(sent.length,2);
  assert.ok(await js(`return $('.in-room')&&$('.room-host').getWebContentsId()===${before}&&!$('#roomReconnect').disabled`));
  await click('#roomReconnect');await click('#roomReconnect');
  await wait("!$('.in-room')&&!$('.room-host')&&!$('#roomDialog').open");
  assert.equal(sent.length,2);assert.equal(loads,4);
  console.log('PASS fresh ACK with rendered punctuation/timestamp releases once, no resend or duplicate reader');
}
setTimeout(()=>{console.error('workshop sync timeout');app.exit(1);},75000);
app.on('web-contents-created',(_,wc)=>{
  wc.on('console-message',e=>{if(e.level==='error')console.error(e.message.slice(0,170),e.lineNumber);});
  if(wc.getType()==='window')wc.once('did-finish-load',()=>test(wc).then(()=>app.exit(0)).catch(e=>{console.error(e.stack);app.exit(1);}));
});
require(path.join(root,'src/main.js'));
